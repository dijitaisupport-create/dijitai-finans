import { Body, Controller, Get, NotFoundException, Param, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import ExcelJS from 'exceljs';
import * as core from '@dijitai-finans/core';
import { fileDigest, IMPORT_FIELDS, parseCsv, parseRows, suggestMapping } from '@dijitai-finans/core/import';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

const MappingDto = z.object(Object.fromEntries(IMPORT_FIELDS.map((f) => [f, z.string().max(100).optional()])) as Record<(typeof IMPORT_FIELDS)[number], z.ZodOptional<z.ZodString>>);
const CommitDto = z.object({
  inflowAs: z.enum(['COLLECTION', 'SALE']).default('COLLECTION'),
  outflowAs: z.enum(['PAYABLE_PAYMENT', 'EXPENSE']).default('PAYABLE_PAYMENT'),
  defaultExpenseCategory: z.string().trim().min(2).max(60).default('Diğer gider'),
  activityId: uuid.optional(),
});
const SOURCES = ['Banka ekstresi', 'Kasa defteri', 'Luca dışa aktarımı', 'Genresman dışa aktarımı', 'e-Fatura listesi', 'Diğer'] as const;

async function readTable(file: Express.Multer.File): Promise<{ headers: string[]; records: Record<string, unknown>[]; kind: string }> {
  const name = file.originalname.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt') || file.mimetype === 'text/csv') {
    let text = file.buffer.toString('utf8');
    if (text.includes('�')) text = file.buffer.toString('latin1'); // Windows-1254 benzeri dosyalar için kaba geri dönüş
    return { ...parseCsv(text), kind: 'csv' };
  }
  if (name.endsWith('.xlsx')) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) throw new DomainError('Excel dosyasında sayfa bulunamadı', 'EMPTY_FILE');
    const cellValue = (v: ExcelJS.CellValue): unknown => {
      if (v === null || v === undefined) return '';
      if (v instanceof Date) return v;
      if (typeof v === 'object') {
        if ('richText' in v) return v.richText.map((r) => r.text).join('');
        if ('result' in v) return cellValue(v.result as ExcelJS.CellValue);
        if ('text' in v) return (v as { text: string }).text;
      }
      return v;
    };
    const headers: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (c, col) => (headers[col - 1] = String(cellValue(c.value) ?? '').trim()));
    const records: Record<string, unknown>[] = [];
    for (let i = 2; i <= ws.rowCount; i++) {
      const row = ws.getRow(i);
      const rec: Record<string, unknown> = {};
      let any = false;
      headers.forEach((h, idx) => {
        const v = cellValue(row.getCell(idx + 1).value);
        if (v !== '' && v !== null) any = true;
        rec[h] = v;
      });
      if (any) records.push(rec);
    }
    return { headers, records, kind: 'xlsx' };
  }
  throw new DomainError('Yalnız CSV veya XLSX dosyası yüklenebilir', 'FILE_TYPE');
}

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

  @CenterStaff()
  @RequirePermission('import')
  @Post('onizleme')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async preview(@Auth() ctx: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    if (!file) throw new DomainError('Dosya seçin', 'FILE_REQUIRED', 400);
    const dto = z.object({ accountId: uuid, sourceLabel: z.enum(SOURCES).default('Banka ekstresi') }).parse(body);
    const table = await readTable(file);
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
        const mapping = suggestMapping(table.headers);
        const batch = await tx.importBatch.create({
          data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, businessId: acc.businessId, fileName: file.originalname.slice(0, 200), fileSha256: sha, fileKind: table.kind, sourceLabel: dto.sourceLabel, mapping, headers: table.headers, createdById: ctx.userId },
        });
        await tx.importRow.createMany({
          data: table.records.map((r, i) => ({ tenantId: ctx.tenantId, batchId: batch.id, rowNumber: i + 2, raw: JSON.parse(JSON.stringify(r)), fingerprint: '', status: 'ERROR' })),
        });
        await this.reparse(tx, batch.id);
        return { id: batch.id, previouslyImported: prior ? { batchId: prior.id, committedAt: prior.committedAt } : null };
      },
      { timeoutMs: 60000 },
    );
  }

  /** Eşleme değişince satırlar yeniden doğrulanır; eşleme geçmişi denetim kaydında tutulur */
  private async reparse(tx: Tx, batchId: string) {
    const batch = await tx.importBatch.findUniqueOrThrow({ where: { id: batchId }, include: { rows: { orderBy: { rowNumber: 'asc' } } } });
    const mapping = batch.mapping as Record<string, string>;
    const parsed = parseRows(batch.rows.map((r) => r.raw as Record<string, unknown>), mapping, batch.moneyAccountId);
    const missing = (['date', 'amount'] as const).filter((f) => !mapping[f]);
    const existing = new Set((await tx.importedFingerprint.findMany({ where: { moneyAccountId: batch.moneyAccountId, fingerprint: { in: parsed.map((p) => p.fingerprint) } }, select: { fingerprint: true } })).map((x) => x.fingerprint));
    let valid = 0, errors = 0, dup = 0;
    for (let i = 0; i < batch.rows.length; i++) {
      const p = parsed[i];
      const errs = missing.length ? [`Eşlenmemiş zorunlu sütun: ${missing.map((m) => (m === 'date' ? 'Tarih' : 'Tutar')).join(', ')}`, ...p.errors] : p.errors;
      const status = errs.length ? 'ERROR' : existing.has(p.fingerprint) ? 'DUPLICATE' : 'VALID';
      if (status === 'VALID') valid++;
      else if (status === 'ERROR') errors++;
      else dup++;
      await tx.importRow.update({
        where: { id: batch.rows[i].id },
        data: { date: p.date ? dateOf(p.date) : null, amount: p.amount, description: p.description?.slice(0, 300) ?? null, reference: p.reference?.slice(0, 100) ?? null, category: p.category?.slice(0, 60) ?? null, fingerprint: p.fingerprint, errors: errs, status },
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
      const dates = rows.filter((r) => r.date).map((r) => fmtDate(r.date)!).sort();
      const audit = await tx.auditLog.findMany({ where: { entity: 'import_batch', entityId: id }, orderBy: { createdAt: 'asc' } });
      return {
        id: b.id, fileName: b.fileName, fileSha256: b.fileSha256, sourceLabel: b.sourceLabel, status: b.status, moneyAccountId: b.moneyAccountId,
        headers: b.headers, mapping: b.mapping, fields: IMPORT_FIELDS,
        counts: { rows: b.rowCount, valid: b.validCount, errors: b.errorCount, duplicates: b.duplicateCount, posted: b.postedCount },
        range: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
        rows: rows.map((r) => ({ id: r.id, rowNumber: r.rowNumber, date: fmtDate(r.date), amount: r.amount?.toFixed(2) ?? null, description: r.description, reference: r.reference, category: r.category, status: r.status, errors: r.errors, journalId: r.journalId })),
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
        let posted = 0, dup = 0;
        let maxDate: string | null = null;
        for (const r of rows) {
          const seen = await tx.importedFingerprint.findUnique({ where: { tenantId_moneyAccountId_fingerprint: { tenantId: ctx.tenantId, moneyAccountId: acc.id, fingerprint: r.fingerprint } } });
          if (seen) {
            await tx.importRow.update({ where: { id: r.id }, data: { status: 'DUPLICATE' } });
            dup++;
            continue;
          }
          const date = fmtDate(r.date)!;
          const amt = core.money(r.amount!.toString());
          const dim = { businessId: acc.businessId, branchId: acc.branchId, date };
          const draft = amt.gt(0)
            ? opts.inflowAs === 'SALE'
              ? core.cashSale({ ...dim, activityId: opts.activityId, moneyAccount: m, amount: amt, category: 'Aktarılan satış' })
              : core.collection({ ...dim, moneyAccount: m, amount: amt })
            : opts.outflowAs === 'EXPENSE'
              ? core.expensePaid({ ...dim, moneyAccount: m, amount: amt.abs(), category: r.category ?? opts.defaultExpenseCategory })
              : core.payablePayment({ ...dim, moneyAccount: m, amount: amt.abs() });
          const j = await this.ledger.post(tx, ctx, draft, { idempotencyKey: `import:${acc.id}:${r.fingerprint}`, memo: [r.reference, r.description].filter(Boolean).join(' · ').slice(0, 300), importRowId: r.id, allocation: 'UNALLOCATED' });
          await tx.importedFingerprint.create({ data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, fingerprint: r.fingerprint, journalId: j.id } });
          await tx.importRow.update({ where: { id: r.id }, data: { status: 'POSTED', journalId: j.id } });
          posted++;
          if (!maxDate || date > maxDate) maxDate = date;
        }
        await tx.importBatch.update({ where: { id }, data: { status: 'COMMITTED', committedAt: new Date(), postedCount: posted, duplicateCount: b.duplicateCount + dup, validCount: b.validCount - dup } });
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
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'import.commit', entity: 'import_batch', entityId: id, data: { posted, duplicates: dup, ...opts } } });
        return { posted, duplicates: b.duplicateCount + dup, errors: b.errorCount };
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
