import { Body, Controller, Delete, Get, NotFoundException, Param, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import ExcelJS from 'exceljs';
import * as core from '@dijitai-finans/core';
import { detectHeaderRow, fileDigest, IMPORT_FIELDS, normalizeName, parseCsvRows, parseRows, suggestMapping, suggestRowClass, tableFromRows } from '@dijitai-finans/core/import';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { accountBalance, posOpenDays } from '../accounts/accounts.controller';
import { controlSettings } from '../settings/control-settings.controller';

const MappingDto = z.object(Object.fromEntries(IMPORT_FIELDS.map((f) => [f, z.string().max(100).optional()])) as Record<(typeof IMPORT_FIELDS)[number], z.ZodOptional<z.ZodString>>);
const CommitDto = z.object({
  inflowAs: z.enum(['COLLECTION', 'SALE']).default('COLLECTION'),
  outflowAs: z.enum(['PAYABLE_PAYMENT', 'EXPENSE']).default('PAYABLE_PAYMENT'),
  defaultExpenseCategory: z.string().trim().min(2).max(60).default('Diğer gider'),
  activityId: uuid.optional(),
});
/** SKIP: satır aktarılmaz (ödeme masraf kartı, kira veya personel ekranından zaten girildi) */
/** POS_SETTLEMENT: banka girişi bekleyen POS'un bankaya geçişi (brüt kapanır, komisyon bir kez gider yazılır) */
const POST_AS = ['COLLECTION', 'SALE', 'PAYABLE_PAYMENT', 'EXPENSE', 'TRANSFER', 'POS_SETTLEMENT', 'SKIP'] as const;
const RowClassDto = z.object({
  rowIds: z.array(uuid).min(1).max(500),
  /** null: aktarımın genel ayarına dön */
  postAs: z.enum(POST_AS).nullable(),
  category: z.string().trim().min(2).max(60).optional(),
  /** TRANSFER için karşı kasa/banka hesabı; POS_SETTLEMENT için bekleyen POS hesabı */
  accountId: uuid.optional(),
  /** POS_SETTLEMENT: kapanan brüt POS tutarı (banka girişinden küçük olamaz) */
  gross: z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Brüt tutar geçersiz').optional(),
});
const SOURCES = ['Banka ekstresi', 'Kasa defteri', 'Luca dışa aktarımı', 'Genresman dışa aktarımı', 'e-Fatura listesi', 'Diğer'] as const;

interface ReadOpts {
  sheet?: string;
  headerRow?: number;
}
interface ReadResult {
  headers: string[];
  records: Record<string, unknown>[];
  rowNumbers: number[];
  headerRow: number;
  kind: string;
  sheets: string[];
  sheetName: string | null;
}

async function readTable(file: Express.Multer.File, opts: ReadOpts = {}): Promise<ReadResult> {
  const name = file.originalname.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt') || file.mimetype === 'text/csv') {
    let text = file.buffer.toString('utf8');
    if (text.includes('\uFFFD')) text = file.buffer.toString('latin1'); // Windows-1254 benzeri dosyalar için kaba geri dönüş
    const rows = parseCsvRows(text);
    return { ...tableFromRows(rows, opts.headerRow ? opts.headerRow - 1 : detectHeaderRow(rows)), kind: 'csv', sheets: [], sheetName: null };
  }
  if (name.endsWith('.xls')) throw new DomainError('Eski Excel (.xls) biçimi desteklenmiyor; dosyayı Excel\'de "Farklı kaydet → .xlsx" ile kaydedip yükleyin', 'FILE_TYPE');
  if (name.endsWith('.xlsx')) {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
    } catch {
      throw new DomainError('Excel dosyası okunamadı; dosya bozuk veya parola korumalı olabilir', 'FILE_UNREADABLE');
    }
    const cellValue = (v: ExcelJS.CellValue): unknown => {
      if (v === null || v === undefined) return '';
      if (v instanceof Date) return v;
      if (typeof v === 'object') {
        if ('richText' in v) return v.richText.map((r) => r.text).join('');
        if ('result' in v) return cellValue(v.result as ExcelJS.CellValue);
        if ('text' in v) return (v as { text: string }).text;
        if ('error' in v) return '';
      }
      return v;
    };
    const sheetRows = (ws: ExcelJS.Worksheet): unknown[][] => {
      const rows: unknown[][] = [];
      for (let i = 1; i <= ws.rowCount; i++) {
        const row = ws.getRow(i);
        const vals: unknown[] = [];
        for (let c = 1; c <= Math.min(ws.columnCount, 60); c++) vals.push(cellValue(row.getCell(c).value));
        rows.push(vals);
      }
      return rows;
    };
    const sheets = wb.worksheets.filter((w) => w.state !== 'hidden' && w.state !== 'veryHidden');
    if (!sheets.length) throw new DomainError('Excel dosyasında sayfa bulunamadı', 'EMPTY_FILE');
    let ws = opts.sheet ? sheets.find((w) => w.name === opts.sheet) : sheets.find((w) => w.actualRowCount > 1);
    if (opts.sheet && !ws) throw new DomainError(`Dosyada "${opts.sheet}" sayfası yok`, 'UNKNOWN_SHEET');
    ws ??= sheets[0];
    const rows = sheetRows(ws);
    return { ...tableFromRows(rows, opts.headerRow ? opts.headerRow - 1 : detectHeaderRow(rows)), kind: 'xlsx', sheets: sheets.map((w) => w.name), sheetName: ws.name };
  }
  throw new DomainError('Yalnız CSV veya XLSX dosyası yüklenebilir', 'FILE_TYPE');
}

const sameHeaders = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\u0001') === [...b].sort().join('\u0001');

/** CSV/XLSX aktarımı: yükle → sütun önerisi → ön izleme → onaylı aktarım. Salt okunur kaynak sözleşmesi. */
@Controller('aktarim')
export class ImportsController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const list = await tx.importBatch.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
      return list.filter((b) => inScope(ctx.scope, b.businessId)).map((b) => ({ id: b.id, fileName: b.fileName, sourceLabel: b.sourceLabel, status: b.status, rowCount: b.rowCount, validCount: b.validCount, errorCount: b.errorCount, duplicateCount: b.duplicateCount, postedCount: b.postedCount, createdAt: b.createdAt, committedAt: b.committedAt, moneyAccountId: b.moneyAccountId }));
    });
  }

  /** Kayıtlı aktarım şablonları */
  @CenterStaff()
  @Get('sablonlar')
  templates(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const list = await tx.importTemplate.findMany({ orderBy: { name: 'asc' } });
      const users = await tx.user.findMany({ where: { id: { in: list.map((t) => t.createdById).filter(Boolean) as string[] } }, select: { id: true, name: true } });
      return list.map((t) => ({ id: t.id, name: t.name, sourceLabel: t.sourceLabel, mapping: t.mapping, headers: t.headers, headerRow: t.headerRow, createdAt: t.createdAt, createdBy: users.find((u) => u.id === t.createdById)?.name ?? null }));
    });
  }

  @CenterStaff()
  @RequirePermission('import')
  @Delete('sablonlar/:id')
  deleteTemplate(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const t = await tx.importTemplate.findUnique({ where: { id } });
      if (!t) throw new NotFoundException({ message: 'Şablon bulunamadı', code: 'NOT_FOUND' });
      await tx.importTemplate.delete({ where: { id } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'import_template.delete', entity: 'import_template', entityId: id, data: { name: t.name } } });
      return { ok: true };
    });
  }

  @CenterStaff()
  @RequirePermission('import')
  @Post('onizleme')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async preview(@Auth() ctx: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    if (!file) throw new DomainError('Dosya seçin', 'FILE_REQUIRED', 400);
    const dto = z
      .object({
        accountId: uuid,
        sourceLabel: z.enum(SOURCES).default('Banka ekstresi'),
        templateId: z.union([uuid, z.literal('')]).optional(),
        sheet: z.string().max(100).optional(),
        headerRow: z.union([z.coerce.number().int().min(1).max(50), z.literal('')]).optional(),
      })
      .parse(body);
    const tpl = dto.templateId ? await this.db.tx(ctx, (tx) => tx.importTemplate.findUnique({ where: { id: dto.templateId as string } })) : null;
    if (dto.templateId && !tpl) throw new DomainError('Şablon bulunamadı', 'INVALID_REFERENCE');
    const headerRow = typeof dto.headerRow === 'number' ? dto.headerRow : tpl?.headerRow;
    const table = await readTable(file, { sheet: dto.sheet || undefined, headerRow: dto.templateId || typeof dto.headerRow === 'number' ? headerRow : undefined });
    if (!table.headers.length || !table.records.length) throw new DomainError('Dosyada başlık satırı veya veri yok', 'EMPTY_FILE');
    if (table.records.length > 20000) throw new DomainError('Tek dosyada en fazla 20.000 satır aktarılabilir', 'TOO_MANY_ROWS');
    const sha = fileDigest(file.buffer);
    return this.db.tx(
      ctx,
      async (tx) => {
        const acc = await tx.moneyAccount.findUnique({ where: { id: dto.accountId } });
        if (!acc || (acc.kind !== 'BANK' && acc.kind !== 'CASH')) throw new DomainError('Banka veya kasa hesabı seçin', 'ACCOUNT_KIND');
        if (!inScope(ctx.scope, acc.businessId, acc.branchId)) throw new DomainError('Kapsam dışı hesap', 'OUT_OF_SCOPE', 403);
        const prior = await tx.importBatch.findFirst({ where: { moneyAccountId: acc.id, fileSha256: sha, status: 'COMMITTED' }, select: { id: true, committedAt: true } });
        // Şablon: açıkça seçilen ya da başlıkları birebir aynı olan kayıtlı şablon
        let template = tpl;
        if (!template && !dto.templateId) {
          const all = await tx.importTemplate.findMany({ orderBy: { createdAt: 'desc' } });
          template = all.find((t) => sameHeaders(t.headers as string[], table.headers)) ?? null;
        }
        const tplMapping = template ? Object.fromEntries(Object.entries(template.mapping as Record<string, string>).filter(([, v]) => v && table.headers.includes(v))) : null;
        const mapping = tplMapping ?? suggestMapping(table.headers);
        const batch = await tx.importBatch.create({
          data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, businessId: acc.businessId, fileName: file.originalname.slice(0, 200), fileSha256: sha, fileKind: table.kind, sheetName: table.sheetName, headerRow: table.headerRow, templateId: template?.id ?? null, sourceLabel: template && !body.sourceLabel ? template.sourceLabel : dto.sourceLabel, mapping, headers: table.headers, createdById: ctx.userId },
        });
        await tx.importRow.createMany({
          data: table.records.map((r, i) => ({ tenantId: ctx.tenantId, batchId: batch.id, rowNumber: table.rowNumbers[i], raw: JSON.parse(JSON.stringify(r)), fingerprint: '', status: 'ERROR' })),
        });
        await this.reparse(tx, batch.id);
        return {
          id: batch.id,
          previouslyImported: prior ? { batchId: prior.id, committedAt: prior.committedAt } : null,
          template: template ? { id: template.id, name: template.name, automatic: !dto.templateId } : null,
          sheets: table.sheets,
          sheetName: table.sheetName,
          headerRow: table.headerRow,
        };
      },
      { timeoutMs: 60000 },
    );
  }

  /** Ön izlemedeki aktarımın eşlemesini adlı şablon olarak kaydeder (aynı ad varsa günceller) */
  @CenterStaff()
  @RequirePermission('import')
  @Post(':id/sablon')
  saveTemplate(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ name: z.string().trim().min(2, 'Şablon adı en az 2 karakter').max(80) }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await tx.importBatch.findUnique({ where: { id } });
      if (!b || !inScope(ctx.scope, b.businessId)) throw new NotFoundException({ message: 'Aktarım bulunamadı', code: 'NOT_FOUND' });
      const mapping = b.mapping as Record<string, string>;
      if (!mapping.date || !mapping.amount) throw new DomainError('Şablon kaydetmek için Tarih ve Tutar sütunlarını eşleyin', 'MAPPING_INCOMPLETE');
      const data = { sourceLabel: b.sourceLabel, mapping, headers: b.headers as string[], headerRow: b.headerRow };
      const existing = await tx.importTemplate.findUnique({ where: { tenantId_name: { tenantId: ctx.tenantId, name: dto.name } } });
      const t = existing
        ? await tx.importTemplate.update({ where: { id: existing.id }, data })
        : await tx.importTemplate.create({ data: { tenantId: ctx.tenantId, name: dto.name, createdById: ctx.userId, ...data } });
      await tx.importBatch.update({ where: { id }, data: { templateId: t.id } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: existing ? 'import_template.update' : 'import_template.create', entity: 'import_template', entityId: t.id, data: { name: t.name, fromBatch: id } } });
      return { id: t.id, name: t.name, updated: !!existing };
    });
  }

  /** Eşleme değişince satırlar yeniden doğrulanır; eşleme geçmişi denetim kaydında tutulur */
  private async reparse(tx: Tx, batchId: string) {
    const batch = await tx.importBatch.findUniqueOrThrow({ where: { id: batchId }, include: { rows: { orderBy: { rowNumber: 'asc' } } } });
    const mapping = batch.mapping as Record<string, string>;
    const parsed = parseRows(batch.rows.map((r) => r.raw as Record<string, unknown>), mapping, batch.moneyAccountId);
    const missing = (['date', 'amount'] as const).filter((f) => !mapping[f]);
    const existing = new Set((await tx.importedFingerprint.findMany({ where: { moneyAccountId: batch.moneyAccountId, fingerprint: { in: parsed.map((p) => p.fingerprint) } }, select: { fingerprint: true } })).map((x) => x.fingerprint));
    const cps = mapping.counterparty ? await tx.counterparty.findMany({ where: { active: true }, select: { id: true, name: true } }) : [];
    const cpByName = new Map(cps.map((c) => [normalizeName(c.name), c.id]));
    const categories = (await tx.expenseCategory.findMany({ where: { active: true, kind: 'OPEX' }, select: { name: true } })).map((c) => c.name);
    const accNames = new Map((await tx.moneyAccount.findMany({ select: { id: true, name: true } })).map((x) => [x.id, x.name]));
    const transfers = (await tx.transfer.findMany({ where: { OR: [{ fromAccountId: batch.moneyAccountId }, { toAccountId: batch.moneyAccountId }] }, select: { fromAccountId: true, toAccountId: true, amount: true, date: true } }))
      .map((t) => ({ ...t, date: fmtDate(t.date)!, amount: t.amount.toFixed(2), otherName: accNames.get(t.fromAccountId === batch.moneyAccountId ? t.toAccountId : t.fromAccountId) ?? 'diğer hesap' }));
    const cardCatIds = (await tx.recurringExpense.findMany({ where: { active: true, businessId: batch.businessId }, select: { categoryId: true } })).map((c) => c.categoryId);
    const cardCategories = cardCatIds.length ? (await tx.expenseCategory.findMany({ where: { id: { in: cardCatIds } }, select: { name: true } })).map((c) => c.name) : [];
    // POS geçişi eşleştirmesi: yalnız banka ekstresinde, aynı işletmenin bekleyen POS hesaplarıyla; satırlar sırayla açık günleri tüketir
    const bankAcc = await tx.moneyAccount.findUniqueOrThrow({ where: { id: batch.moneyAccountId } });
    const posAccs = bankAcc.kind === 'BANK' ? await tx.moneyAccount.findMany({ where: { kind: 'POS_PENDING', active: true, businessId: batch.businessId } }) : [];
    const rowDates = parsed.map((p) => p.date).filter(Boolean).sort() as string[];
    const posOpen = posAccs.length && rowDates.length ? await posOpenDays(tx, posAccs.map((a) => a.id), rowDates[rowDates.length - 1]) : new Map<string, core.PosOpenDay[]>();
    const settings = posAccs.length ? await controlSettings(tx) : null;
    // Gün sonu ekranından elle girilmiş POS geçişleri: aynı banka hesabına, aynı net, 0–3 gün içinde → ikinci kez yazılmasın
    const manualPos = posAccs.length && rowDates.length
      ? (await tx.$queryRaw<{ date: Date; amount: string }[]>`
          SELECT l.date, l.amount::text amount FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE l."moneyAccountId" = ${batch.moneyAccountId}::uuid AND j.type = 'POS_SETTLEMENT' AND j."importRowId" IS NULL AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
            AND l.date BETWEEN (${rowDates[0]}::date - 3) AND ${rowDates[rowDates.length - 1]}::date`).map((x) => ({ date: fmtDate(x.date)!, amount: core.money(x.amount).toFixed(2), used: false }))
      : [];
    const posName = new Map(posAccs.map((a) => [a.id, a.name]));
    const tl = (v: string) => `${Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} TL`;
    const consume = (accountId: string, days: string[], gross: string) => {
      let left = core.money(gross);
      const list = posOpen.get(accountId) ?? [];
      for (const d of list.filter((x) => days.includes(x.date))) {
        const take = core.Decimal.min(left, d.open);
        d.open = core.money(d.open).minus(take).toFixed(2);
        left = left.minus(take);
      }
      posOpen.set(accountId, list.filter((d) => core.money(d.open).gt(0)));
    };
    let valid = 0, errors = 0, dup = 0;
    for (let i = 0; i < batch.rows.length; i++) {
      const p = parsed[i];
      const errs = missing.length ? [`Eşlenmemiş zorunlu sütun: ${missing.map((m) => (m === 'date' ? 'Tarih' : 'Tutar')).join(', ')}`, ...p.errors] : p.errors;
      const status = errs.length ? 'ERROR' : existing.has(p.fingerprint) ? 'DUPLICATE' : 'VALID';
      if (status === 'VALID') valid++;
      else if (status === 'ERROR') errors++;
      else dup++;
      const counterpartyId = p.counterparty ? (cpByName.get(normalizeName(p.counterparty)) ?? null) : null;
      await tx.importRow.update({
        where: { id: batch.rows[i].id },
        data: {
          date: p.date ? dateOf(p.date) : null, amount: p.amount, description: p.description?.slice(0, 300) ?? null, reference: p.reference?.slice(0, 100) ?? null, category: p.category?.slice(0, 60) ?? null, counterpartyName: p.counterparty?.slice(0, 120) ?? null, counterpartyId, fingerprint: p.fingerprint, errors: errs, status,
          // Kullanıcının seçimi korunur; diğer satırlarda öneri yeniden hesaplanır
          ...(batch.rows[i].postSource === 'USER' ? {} : (() => {
            let sg = status === 'VALID' ? suggestRowClass({ amount: p.amount, description: p.description, reference: p.reference, counterpartyMatched: !!counterpartyId, categories, cardCategories }) : null;
            // Bu hesaba aynı gün aynı tutarda kayıtlı transfer (ör. karşı hesabın ekstresinden) varsa ikinci kez yazmamak için "aktarma" önerilir
            const tr = status === 'VALID' && p.amount && p.date ? transfers.find((t) => t.date === p.date && t.amount === core.money(p.amount!).abs().toFixed(2) && (core.money(p.amount!).gt(0) ? t.toAccountId === batch.moneyAccountId : t.fromAccountId === batch.moneyAccountId)) : undefined;
            if (tr) sg = { postAs: 'SKIP', category: null, reason: `Bu tarihte bu hesapla ${tr.otherName} arasında aynı tutarda transfer zaten kayıtlı. Aynı işlemse aktarmayın; farklı bir işlemse türünü değiştirin.` };
            let posAccountId: string | null = null;
            let postGross: string | null = null;
            const inflow = status === 'VALID' && p.amount && p.date && core.money(p.amount).gt(0);
            if (!tr && inflow && posAccs.length && !counterpartyId) {
              const amt = core.money(p.amount!).toFixed(2);
              const man = manualPos.find((x) => !x.used && x.amount === amt && x.date <= p.date! && core.daysBetween(x.date, p.date!) <= 3);
              if (man) {
                man.used = true;
                sg = { postAs: 'SKIP', category: null, reason: `${man.date.split('-').reverse().join('.')} tarihinde bu hesaba ${tl(amt)} POS geçişi elle kaydedilmiş. Aynı girişse aktarmayın; ikinci kez yazılırsa POS bakiyesi eksiye düşer.` };
              } else {
                const m = core.matchPosSettlement({ net: amt, date: p.date!, accounts: posAccs.map((a) => ({ id: a.id, name: a.name, rate: a.posCommissionRate?.toString() ?? null, channel: a.collectionChannel as core.CollectionChannel, settlementDays: a.settlementDays })), open: posOpen, tolerance: settings!.posTolerance, unknownMaxPct: settings!.posUnknownMaxPct });
                if (m) {
                  consume(m.accountId, m.days, m.gross);
                  posAccountId = m.accountId;
                  postGross = m.gross;
                  const days = m.days.map((d) => d.split('-').reverse().slice(0, 2).join('.')).join(', ');
                  const chLabel = posAccs.find((a) => a.id === m.accountId)?.collectionChannel === 'CARD' ? 'kart' : core.COLLECTION_CHANNEL_LABEL[posAccs.find((a) => a.id === m.accountId)!.collectionChannel as core.CollectionChannel].toLocaleLowerCase('tr-TR');
                  const head = `${posName.get(m.accountId)}: ${days} ${chLabel} satışı brüt ${tl(m.gross)}, banka girişi ${tl(m.net)}, komisyon ${tl(m.commission)} (%${Number(m.actualRate).toLocaleString('tr-TR')}).`;
                  const tail = m.status === 'MATCH' ? ` Sözleşme oranıyla (%${Number(m.expectedRate).toLocaleString('tr-TR')}) uyumlu.`
                    : m.status === 'COMMISSION_DIFF' ? ` Beklenen net ${tl(m.expectedNet!)}; fark ${tl(m.difference!)}. Bankayla kontrol edin.`
                    : ' Komisyon oranı tanımlı değil; Banka ve kasa ekranından oran girilirse fark kontrol edilir.';
                  sg = { postAs: 'POS_SETTLEMENT', category: null, reason: `POS geçişi olarak eşleşti. ${head}${tail}` };
                }
              }
            }
            return { postAs: sg?.postAs ?? null, postCategory: sg?.category ?? null, postAccountId: posAccountId, postGross, postReason: sg?.reason ?? null, postSource: sg ? 'SUGGESTED' : null };
          })()),
        },
      });
    }
    await tx.importBatch.update({ where: { id: batchId }, data: { rowCount: batch.rows.length, validCount: valid, errorCount: errors, duplicateCount: dup } });
  }

  @CenterStaff()
  @Get(':id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string, @Query('status') status?: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await tx.importBatch.findUnique({ where: { id } });
      if (!b || !inScope(ctx.scope, b.businessId)) throw new NotFoundException({ message: 'Aktarım bulunamadı', code: 'NOT_FOUND' });
      const rows = await tx.importRow.findMany({ where: { batchId: id, ...(status ? { status } : {}) }, orderBy: { rowNumber: 'asc' }, take: 500 });
      // Transfer seçilen satırda aynı gün, aynı iki hesap ve tutarda kayıtlı transfer varsa uyarılır (birleştirme yapılmaz)
      const transferExists = new Set<string>();
      if (b.status === 'PREVIEW') {
        for (const r of rows.filter((x) => x.status === 'VALID' && x.postAs === 'TRANSFER' && x.postAccountId && x.amount && x.date)) {
          const out = core.money(r.amount!.toString()).lt(0);
          const hit = await tx.transfer.findFirst({ where: { fromAccountId: out ? b.moneyAccountId : r.postAccountId!, toAccountId: out ? r.postAccountId! : b.moneyAccountId, amount: core.money(r.amount!.toString()).abs().toFixed(2), date: r.date! } });
          if (hit) transferExists.add(r.id);
        }
      }
      const dates = rows.filter((r) => r.date).map((r) => fmtDate(r.date)!).sort();
      const audit = await tx.auditLog.findMany({ where: { entity: 'import_batch', entityId: id }, orderBy: { createdAt: 'asc' } });
      return {
        id: b.id, fileName: b.fileName, fileSha256: b.fileSha256, sourceLabel: b.sourceLabel, status: b.status, moneyAccountId: b.moneyAccountId,
        headers: b.headers, mapping: b.mapping, fields: IMPORT_FIELDS,
        counts: { rows: b.rowCount, valid: b.validCount, errors: b.errorCount, duplicates: b.duplicateCount, posted: b.postedCount, skipped: b.status === 'PREVIEW' ? await tx.importRow.count({ where: { batchId: id, status: 'VALID', postAs: 'SKIP' } }) : await tx.importRow.count({ where: { batchId: id, status: 'SKIPPED' } }) },
        range: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
        sheetName: b.sheetName, headerRow: b.headerRow, templateId: b.templateId,
        counterparty: await (async () => {
          const named = await tx.importRow.count({ where: { batchId: id, counterpartyName: { not: null } } });
          const matched = await tx.importRow.count({ where: { batchId: id, counterpartyId: { not: null } } });
          return { named, matched, unmatched: named - matched };
        })(),
        rows: rows.map((r) => ({ id: r.id, rowNumber: r.rowNumber, date: fmtDate(r.date), amount: r.amount?.toFixed(2) ?? null, description: r.description, reference: r.reference, category: r.category, counterpartyName: r.counterpartyName, counterpartyMatched: !!r.counterpartyId, status: r.status, errors: r.errors, journalId: r.journalId, postAs: r.postAs, postCategory: r.postCategory, postAccountId: r.postAccountId, postGross: r.postGross?.toFixed(2) ?? null, postReason: r.postReason, postSource: r.postSource, transferExists: transferExists.has(r.id) })),
        categories: (await tx.expenseCategory.findMany({ where: { active: true, kind: 'OPEX' }, orderBy: { name: 'asc' }, select: { name: true } })).map((c) => c.name),
        mappingHistory: audit.filter((a) => a.action === 'import.mapping').map((a) => ({ at: a.createdAt, mapping: a.data })),
      };
    });
  }

  @CenterStaff()
  @RequirePermission('import')
  @Put(':id/eslestirme')
  remap(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const mapping = MappingDto.parse(body);
    return this.db.tx(
      ctx,
      async (tx) => {
        const b = await tx.importBatch.findUnique({ where: { id } });
        if (!b || !inScope(ctx.scope, b.businessId)) throw new NotFoundException({ message: 'Aktarım bulunamadı', code: 'NOT_FOUND' });
        if (b.status !== 'PREVIEW') throw new DomainError('Onaylanmış aktarımın eşlemesi değiştirilemez', 'LOCKED');
        const headers = b.headers as string[];
        for (const v of Object.values(mapping)) if (v && !headers.includes(v)) throw new DomainError(`Dosyada "${v}" sütunu yok`, 'UNKNOWN_COLUMN');
        await tx.importBatch.update({ where: { id }, data: { mapping } });
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'import.mapping', entity: 'import_batch', entityId: id, data: mapping } });
        await this.reparse(tx, id);
        return { ok: true };
      },
      { timeoutMs: 60000 },
    );
  }

  /**
   * Satır bazında tür: seçilen satırlar tahsilat/satış (giriş) veya borç ödemesi/gider (çıkış) olarak işaretlenir.
   * Gider için kalem yönetilen listeden seçilir. null ile satır genel ayara döner. Yalnız ön izlemedeki aktarımda.
   */
  @CenterStaff()
  @RequirePermission('import')
  @Put(':id/satirlar')
  classify(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = RowClassDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await tx.importBatch.findUnique({ where: { id } });
      if (!b || !inScope(ctx.scope, b.businessId)) throw new NotFoundException({ message: 'Aktarım bulunamadı', code: 'NOT_FOUND' });
      if (b.status !== 'PREVIEW') throw new DomainError('Onaylanmış aktarımın satırları değiştirilemez', 'LOCKED');
      const rows = await tx.importRow.findMany({ where: { batchId: id, id: { in: dto.rowIds } } });
      if (rows.length !== new Set(dto.rowIds).size) throw new DomainError('Satırlardan bazıları bu aktarıma ait değil', 'INVALID_REFERENCE');
      let category: string | null = null;
      let accountId: string | null = null;
      if (dto.postAs === 'TRANSFER') {
        if (!dto.accountId) throw new DomainError('Transfer için karşı hesabı seçin', 'ACCOUNT_REQUIRED');
        const [own, other] = await Promise.all([tx.moneyAccount.findUnique({ where: { id: b.moneyAccountId } }), tx.moneyAccount.findUnique({ where: { id: dto.accountId } })]);
        if (!other || (other.kind !== 'CASH' && other.kind !== 'BANK')) throw new DomainError('Karşı hesap kasa veya banka hesabı olmalı', 'ACCOUNT_KIND');
        if (other.id === b.moneyAccountId) throw new DomainError('Karşı hesap ekstrenin hesabıyla aynı olamaz', 'SAME_ACCOUNT');
        if (!inScope(ctx.scope, other.businessId, other.branchId)) throw new DomainError(`${other.name} hesabı kapsamınız dışında`, 'OUT_OF_SCOPE', 403);
        if (own!.currency !== other.currency) throw new DomainError('Farklı para birimleri arasında doğrulanmış kur olmadan transfer yapılamaz', 'CURRENCY');
        accountId = other.id;
      }
      let gross: string | null = null;
      if (dto.postAs === 'POS_SETTLEMENT') {
        if (!dto.accountId || !dto.gross) throw new DomainError('POS geçişi için bekleyen POS hesabını ve kapanan brüt tutarı girin', 'POS_REQUIRED');
        const [own, posAcc] = await Promise.all([tx.moneyAccount.findUnique({ where: { id: b.moneyAccountId } }), tx.moneyAccount.findUnique({ where: { id: dto.accountId } })]);
        if (own?.kind !== 'BANK') throw new DomainError('POS geçişi yalnız banka ekstresinden aktarılır', 'ACCOUNT_KIND');
        if (!posAcc || posAcc.kind !== 'POS_PENDING') throw new DomainError('Bekleyen POS hesabı seçin', 'ACCOUNT_KIND');
        if (posAcc.businessId !== own.businessId) throw new DomainError('POS ve banka hesabı aynı işletmeye ait olmalı', 'ACCOUNT_BUSINESS');
        if (!inScope(ctx.scope, posAcc.businessId, posAcc.branchId)) throw new DomainError(`${posAcc.name} hesabı kapsamınız dışında`, 'OUT_OF_SCOPE', 403);
        for (const r of rows) if (core.money(dto.gross).lt(r.amount!.toString())) throw new DomainError(`${r.rowNumber}. satır: banka girişi brüt POS tutarından büyük olamaz`, 'POS_GROSS');
        if (rows.length !== 1) throw new DomainError('POS geçişi satır satır seçilir (her satırın brüt tutarı farklıdır)', 'POS_ONE_ROW');
        accountId = posAcc.id;
        gross = core.money(dto.gross).toFixed(2);
      }
      if (dto.postAs === 'EXPENSE') {
        if (!dto.category) throw new DomainError('Gider için kalem seçin', 'CATEGORY_REQUIRED');
        const c = await tx.expenseCategory.findFirst({ where: { active: true, kind: 'OPEX', name: dto.category } });
        if (!c) throw new DomainError(`"${dto.category}" gider kalemleri listesinde yok`, 'UNKNOWN_CATEGORY');
        category = c.name;
      }
      for (const r of rows) {
        if (r.status !== 'VALID') throw new DomainError(`${r.rowNumber}. satır aktarılabilir değil (hatalı veya mükerrer)`, 'ROW_STATUS');
        const inflow = core.money(r.amount!.toString()).gt(0);
        if (dto.postAs && dto.postAs !== 'SKIP' && dto.postAs !== 'TRANSFER' && inflow !== (dto.postAs === 'COLLECTION' || dto.postAs === 'SALE' || dto.postAs === 'POS_SETTLEMENT')) {
          throw new DomainError(`${r.rowNumber}. satır ${inflow ? 'giriş' : 'çıkış'}; ${inflow ? 'tahsilat veya satış' : 'borç ödemesi veya gider'} seçilebilir`, 'DIRECTION');
        }
      }
      await tx.importRow.updateMany({ where: { id: { in: dto.rowIds } }, data: { postAs: dto.postAs, postCategory: category, postAccountId: accountId, postGross: gross, postReason: null, postSource: 'USER' } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'import.classify', entity: 'import_batch', entityId: id, data: { rows: dto.rowIds.length, postAs: dto.postAs, category, accountId, gross } } });
      return { updated: rows.length };
    });
  }

  /**
   * Onaylı aktarım. Banka/kasa hareketi nakit tarafını kaydeder. Varsayılan olarak
   * girişler alacak tahsilatı, çıkışlar borç ödemesi sayılır; böylece satış/gider
   * kaynağından gelen gelir ikinci kez yaratılmaz. Mükerrer satır hiçbir koşulda tekrar işlenmez.
   */
  @CenterStaff()
  @RequirePermission('import')
  @Post(':id/onayla')
  commit(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const opts = CommitDto.parse(body ?? {});
    return this.db.tx(
      ctx,
      async (tx) => {
        const b = await tx.importBatch.findUnique({ where: { id } });
        if (!b || !inScope(ctx.scope, b.businessId)) throw new NotFoundException({ message: 'Aktarım bulunamadı', code: 'NOT_FOUND' });
        if (b.status === 'COMMITTED') return { posted: 0, alreadyCommitted: true };
        if (b.status !== 'PREVIEW') throw new DomainError('Bu aktarım iptal edilmiş', 'CANCELLED');
        const acc = await tx.moneyAccount.findUniqueOrThrow({ where: { id: b.moneyAccountId } });
        const rows = await tx.importRow.findMany({ where: { batchId: id, status: 'VALID' }, orderBy: { rowNumber: 'asc' } });
        const m = { key: acc.id, kind: acc.kind as 'CASH' | 'BANK' };
        // Eşleşen cari, türü uygun değilse (ör. tedarikçiden gelen iade) bağlanmaz; satır cari atanmamış kalır
        // Gider olarak aktarılan satırın kalemi yönetilen listeden alınır; listede yoksa varsayılan kaleme yazılır
        const cats = (await tx.expenseCategory.findMany({ where: { active: true, kind: 'OPEX' } }));
        const catOf = (raw: string | null) => (raw ? cats.find((c) => normalizeName(c.name) === normalizeName(raw))?.name : undefined) ?? defaultCat;
        const defaultCat = cats.find((c) => normalizeName(c.name) === normalizeName(opts.defaultExpenseCategory))?.name;
        const kindOf = (r: (typeof rows)[number]) => (r.postAs as (typeof POST_AS)[number] | null) ?? (core.money(r.amount!.toString()).gt(0) ? opts.inflowAs : opts.outflowAs);
        if (rows.some((r) => kindOf(r) === 'EXPENSE' && !r.postCategory) && !defaultCat) throw new DomainError(`Varsayılan gider kalemi "${opts.defaultExpenseCategory}" listede yok`, 'UNKNOWN_CATEGORY');
        const cpKinds = new Map((await tx.counterparty.findMany({ select: { id: true, kind: true } })).map((c) => [c.id, c.kind]));
        const cpFor = async (id: string | null, side: 'RECEIVABLE' | 'PAYABLE') => {
          if (!id) return null;
          const k = cpKinds.get(id);
          if (!k) return null;
          if (side === 'RECEIVABLE' && k === 'SUPPLIER') return null;
          if (side === 'PAYABLE' && k === 'CUSTOMER') return null;
          return id;
        };
        let posted = 0, dup = 0, skipped = 0;
        let maxDate: string | null = null;
        for (const r of rows) {
          const seen = await tx.importedFingerprint.findUnique({ where: { tenantId_moneyAccountId_fingerprint: { tenantId: ctx.tenantId, moneyAccountId: acc.id, fingerprint: r.fingerprint } } });
          if (seen) {
            await tx.importRow.update({ where: { id: r.id }, data: { status: 'DUPLICATE' } });
            dup++;
            continue;
          }
          const kind = kindOf(r);
          if (kind === 'TRANSFER') {
            const date = fmtDate(r.date)!;
            const amt = core.money(r.amount!.toString());
            const other = await tx.moneyAccount.findUniqueOrThrow({ where: { id: r.postAccountId! } });
            const [from, to] = amt.lt(0) ? [acc, other] : [other, acc];
            const interco = from.businessId !== to.businessId;
            const t = await tx.transfer.create({ data: { tenantId: ctx.tenantId, kind: interco ? 'INTERCO' : 'INTERNAL', fromAccountId: from.id, toAccountId: to.id, fromBusinessId: from.businessId, toBusinessId: to.businessId, amount: amt.abs().toFixed(2), date: dateOf(date), purpose: interco ? 'Fon transferi' : from.kind !== to.kind ? 'Kasa-banka aktarımı' : 'Fon transferi', verificationStatus: interco ? 'UNVERIFIED' : 'VERIFIED', createdById: ctx.userId } });
            const fromRef = { key: from.id, kind: from.kind as 'CASH' | 'BANK' };
            const toRef = { key: to.id, kind: to.kind as 'CASH' | 'BANK' };
            const draft = interco
              ? core.intercoTransfer({ date, fromBusinessId: from.businessId, toBusinessId: to.businessId, from: fromRef, to: toRef, amount: amt.abs() })
              : core.internalTransfer({ businessId: from.businessId, date, from: fromRef, to: toRef, amount: amt.abs(), branchId: from.branchId, toBranchId: to.branchId });
            const j = await this.ledger.post(tx, ctx, draft, { idempotencyKey: `import:${acc.id}:${r.fingerprint}`, memo: [r.reference, r.description].filter(Boolean).join(' · ').slice(0, 300), importRowId: r.id, transferId: t.id });
            if (interco) await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: from.businessId, kind: 'INTERCO_UNVERIFIED', title: 'İşletmeler arası transfer doğrulanmadı: ekstreden aktarıldı', amount: amt.abs().toFixed(2), refType: 'transfer', refId: t.id } });
            await tx.importedFingerprint.create({ data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, fingerprint: r.fingerprint, journalId: j.id } });
            await tx.importRow.update({ where: { id: r.id }, data: { status: 'POSTED', journalId: j.id } });
            posted++;
            if (!maxDate || date > maxDate) maxDate = date;
            continue;
          }
          if (kind === 'POS_SETTLEMENT') {
            const date = fmtDate(r.date)!;
            if (acc.kind !== 'BANK' || !r.postAccountId || !r.postGross) throw new DomainError(`${r.rowNumber}. satır: POS geçişi için POS hesabı ve brüt tutar eksik`, 'POS_REQUIRED');
            const posAcc = await tx.moneyAccount.findUniqueOrThrow({ where: { id: r.postAccountId } });
            const pending = await accountBalance(tx, posAcc.id, date);
            if (core.money(r.postGross.toString()).gt(pending)) throw new DomainError(`${r.rowNumber}. satır: kapanacak brüt ${r.postGross.toFixed(2)}, ${posAcc.name} hesabında ${date} itibarıyla bekleyen ${pending}. Önce kart satışlarını girin veya brüt tutarı düzeltin.`, 'POS_EXCEEDS_PENDING');
            const draft = core.posSettlement({ businessId: posAcc.businessId, branchId: posAcc.branchId, date, posKey: posAcc.id, bankKey: acc.id, gross: r.postGross.toString(), net: r.amount!.toString() });
            const j = await this.ledger.post(tx, ctx, draft, { idempotencyKey: `import:${acc.id}:${r.fingerprint}`, memo: [r.reference, r.description].filter(Boolean).join(' · ').slice(0, 300), importRowId: r.id });
            await tx.importedFingerprint.create({ data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, fingerprint: r.fingerprint, journalId: j.id } });
            await tx.importRow.update({ where: { id: r.id }, data: { status: 'POSTED', journalId: j.id } });
            posted++;
            if (!maxDate || date > maxDate) maxDate = date;
            continue;
          }
          if (kind === 'SKIP') {
            // Parmak izi kaydedilmez: dosya yeniden yüklenirse satır yine sorulur
            await tx.importRow.update({ where: { id: r.id }, data: { status: 'SKIPPED' } });
            skipped++;
            continue;
          }
          const date = fmtDate(r.date)!;
          const amt = core.money(r.amount!.toString());
          const dim = { businessId: acc.businessId, branchId: acc.branchId, date };
          const draft = amt.gt(0)
            ? kind === 'SALE'
              ? core.cashSale({ ...dim, activityId: opts.activityId, moneyAccount: m, amount: amt, category: 'Aktarılan satış' })
              : core.collection({ ...dim, moneyAccount: m, amount: amt })
            : kind === 'EXPENSE'
              ? core.expensePaid({ ...dim, moneyAccount: m, amount: amt.abs(), category: r.postCategory ?? catOf(r.category)! })
              : core.payablePayment({ ...dim, moneyAccount: m, amount: amt.abs() });
          const j = await this.ledger.post(tx, ctx, draft, { idempotencyKey: `import:${acc.id}:${r.fingerprint}`, memo: [r.reference, r.description].filter(Boolean).join(' · ').slice(0, 300), importRowId: r.id, allocation: 'UNALLOCATED', counterpartyId: await cpFor(r.counterpartyId, amt.gt(0) ? 'RECEIVABLE' : 'PAYABLE') });
          await tx.importedFingerprint.create({ data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, fingerprint: r.fingerprint, journalId: j.id } });
          await tx.importRow.update({ where: { id: r.id }, data: { status: 'POSTED', journalId: j.id } });
          posted++;
          if (!maxDate || date > maxDate) maxDate = date;
        }
        await tx.importBatch.update({ where: { id }, data: { status: 'COMMITTED', committedAt: new Date(), postedCount: posted, duplicateCount: b.duplicateCount + dup, validCount: b.validCount - dup - skipped } });
        if (maxDate) {
          const kind = acc.kind === 'CASH' ? 'CASH' : 'BANK';
          const src = await tx.dataSource.findUnique({ where: { tenantId_businessId_kind: { tenantId: ctx.tenantId, businessId: acc.businessId, kind } } });
          const through = src?.coveredThrough && fmtDate(src.coveredThrough)! > maxDate ? src.coveredThrough : dateOf(maxDate);
          await tx.dataSource.upsert({
            where: { tenantId_businessId_kind: { tenantId: ctx.tenantId, businessId: acc.businessId, kind } },
            create: { tenantId: ctx.tenantId, businessId: acc.businessId, kind, name: `${b.sourceLabel}`, lastSuccessAt: new Date(), coveredThrough: through },
            update: { lastSuccessAt: new Date(), coveredThrough: through },
          });
        }
        if (b.errorCount > 0) {
          await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: acc.businessId, kind: 'IMPORT_ERRORS', title: `${b.fileName}: ${b.errorCount} satır aktarılamadı`, refType: 'import_batch', refId: id } });
        }
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'import.commit', entity: 'import_batch', entityId: id, data: { posted, duplicates: dup, skipped, ...opts } } });
        return { posted, duplicates: b.duplicateCount + dup, errors: b.errorCount, skipped };
      },
      { timeoutMs: 120000 },
    );
  }

  @CenterStaff()
  @RequirePermission('import')
  @Post(':id/iptal')
  cancel(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await tx.importBatch.findUnique({ where: { id } });
      if (!b || !inScope(ctx.scope, b.businessId)) throw new NotFoundException({ message: 'Aktarım bulunamadı', code: 'NOT_FOUND' });
      if (b.status !== 'PREVIEW') throw new DomainError('Yalnız ön izlemedeki aktarım iptal edilebilir', 'LOCKED');
      await tx.importBatch.update({ where: { id }, data: { status: 'CANCELLED' } });
      return { ok: true };
    });
  }

  /** Hatalı satır raporu (CSV, Excel uyumlu) */
  @CenterStaff()
  @Get(':id/hata-raporu')
  async errorReport(@Auth() ctx: AuthContext, @Param('id') id: string, @Res() res: Response) {
    uuid.parse(id);
    const rows = await this.db.tx(ctx, async (tx) => {
      const b = await tx.importBatch.findUnique({ where: { id } });
      if (!b || !inScope(ctx.scope, b.businessId)) throw new NotFoundException({ message: 'Aktarım bulunamadı', code: 'NOT_FOUND' });
      return tx.importRow.findMany({ where: { batchId: id, status: 'ERROR' }, orderBy: { rowNumber: 'asc' } });
    });
    const esc = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const lines = ['Satır;Hatalar;Ham veri', ...rows.map((r) => [r.rowNumber, esc(r.errors.join(' | ')), esc(JSON.stringify(r.raw))].join(';'))];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hatali-satirlar-${id.slice(0, 8)}.csv"`);
    res.send('﻿' + lines.join('\r\n'));
  }
}
