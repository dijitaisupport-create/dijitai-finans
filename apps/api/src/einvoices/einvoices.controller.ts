import { findDocumentsForInvoice } from '../documents/doc-store';
import { Body, Controller, Get, NotFoundException, Param, Post, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { assertApprovalLimit } from '../common/approval-limit';
import JSZip from 'jszip';
import * as core from '@dijitai-finans/core';
import { analyzeInvoice, InvoiceAnalysis, InvoiceForAnalysis, parseUblInvoice, PriceChange, PriceSettings, UblError, UblInvoice, UblLine } from '@dijitai-finans/core/ubl';
import { controlSettings } from '../settings/control-settings.controller';
import { fileDigest, normalizeName } from '@dijitai-finans/core/import';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

const MAX_FILES = 50;
const MAX_XML_PER_UPLOAD = 500;
const MAX_XML_BYTES = 5 * 1024 * 1024;
const MAX_ZIP_TOTAL = 60 * 1024 * 1024;

/** İade/istisna gibi türler ayrı muhasebe değerlendirmesi ister; otomatik kayda alınmaz */
const POSTABLE_TYPES = new Set(['SATIS', 'TEVKIFAT', 'ISTISNA', 'IHRACKAYITLI', 'OZELMATRAH', 'KONAKLAMAVERGISI', 'SGK']);

const UploadDto = z.object({
  businessId: uuid,
  direction: z.enum(['IN', 'OUT']),
  source: z.enum(['NetteFatura', 'Diğer entegratör', 'GİB portalı']).default('NetteFatura'),
});

const ApproveDto = z
  .object({
    idempotencyKey: z.string().min(8).max(80),
    categoryId: uuid.optional(),
    counterpartyId: uuid.optional(),
    createCounterparty: z.boolean().optional(),
    branchId: uuid.nullable().optional(),
    allocation: z.enum(['CENTER', 'UNALLOCATED']).optional(),
    activityId: uuid.nullable().optional(),
    recurringExpenseId: uuid.optional(),
    dueDate: isoDate.nullable().optional(),
    /** Giden faturada: bu satış başka kaynaktan (POS, kasa, Luca) gelir olarak kaydedilmedi */
    confirmNoOtherSale: z.boolean().optional(),
    /** Malzeme alımında irsaliye (faturada yoksa elle) */
    waybillNo: z.string().trim().min(1).max(60).nullable().optional(),
    waybillDate: isoDate.nullable().optional(),
  })
  .refine((d) => !(d.counterpartyId && d.createCounterparty), { message: 'Ya mevcut cariyi seçin ya da yeni cari açın', path: ['counterpartyId'] });

const ReasonDto = z.object({ reason: z.string().trim().min(5, 'Gerekçe en az 5 karakter olmalı').max(300) });

interface Extracted {
  name: string;
  xml: string;
  sha: string;
}

async function extractXml(files: Express.Multer.File[]): Promise<{ items: Extracted[]; errors: { file: string; message: string }[] }> {
  const items: Extracted[] = [];
  const errors: { file: string; message: string }[] = [];
  const push = (name: string, buf: Buffer) => {
    if (items.length >= MAX_XML_PER_UPLOAD) {
      errors.push({ file: name, message: `Tek yüklemede en fazla ${MAX_XML_PER_UPLOAD} fatura işlenir` });
      return;
    }
    if (buf.length > MAX_XML_BYTES) {
      errors.push({ file: name, message: 'XML dosyası 5 MB sınırını aşıyor' });
      return;
    }
    items.push({ name: name.slice(0, 200), xml: buf.toString('utf8').replace(/^﻿/, ''), sha: fileDigest(buf) });
  };
  for (const f of files) {
    const name = f.originalname;
    const lower = name.toLowerCase();
    if (lower.endsWith('.xml')) push(name, f.buffer);
    else if (lower.endsWith('.zip')) {
      let zip: JSZip;
      try {
        zip = await JSZip.loadAsync(f.buffer);
      } catch {
        errors.push({ file: name, message: 'ZIP dosyası açılamadı; bozuk veya parola korumalı olabilir' });
        continue;
      }
      let total = 0;
      const entries = Object.values(zip.files).filter((e) => !e.dir && e.name.toLowerCase().endsWith('.xml') && !e.name.startsWith('__MACOSX/'));
      if (!entries.length) errors.push({ file: name, message: 'ZIP içinde XML fatura bulunamadı (PDF/HTML görüntüler aktarılmaz)' });
      for (const e of entries) {
        // Sıkıştırma bombasına karşı açılmış boyut sınırı (JSZip başlıktaki boyutu verir)
        const declared = (e as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
        if (declared > MAX_XML_BYTES) {
          errors.push({ file: `${name} › ${e.name}`, message: 'XML dosyası 5 MB sınırını aşıyor' });
          continue;
        }
        const buf = await e.async('nodebuffer');
        total += buf.length;
        if (total > MAX_ZIP_TOTAL) {
          errors.push({ file: name, message: 'ZIP içeriği 60 MB sınırını aşıyor; daha küçük parçalar halinde yükleyin' });
          break;
        }
        push(`${name} › ${e.name.split('/').pop()}`, buf);
      }
    } else errors.push({ file: name, message: 'Yalnız e-Fatura XML dosyası veya bunları içeren ZIP yüklenebilir' });
  }
  return { items, errors };
}

const dec = (v: { toString(): string } | null | undefined) => (v == null ? null : core.money(v.toString()).toFixed(2));
const monthOf = (d: string) => d.slice(0, 7);

const supplierKey = (r: { partyTaxId: string | null; partyName: string }) => (r.partyTaxId ? `v:${r.partyTaxId}` : `n:${normalizeName(r.partyName)}`);

export interface PriceInfo {
  previous: { id: string; number: string; issueDate: string; taxExclusive: string } | null;
  /** KDV hariç toplamın son (en çok üç) faturanın medyanına göre değişimi (%) */
  totalChangePct: string | null;
  /** Eşiği aşan ve parasal etkisi anlamlı kalemler */
  changes: PriceChange[];
  alert: boolean;
  /** Ayrıntılı analiz: medyan, miktar/fiyat etkisi, geçen yıl, diğer tedarikçiler */
  analysis: InvoiceAnalysis | null;
  thresholds: { unitPricePct: number; totalPct: number; minEffect: number };
}

type PriceRow = { id: string; direction: string; partyTaxId: string | null; partyName: string; issueDate: Date; number: string; taxExclusive: { toString(): string }; lines: unknown; businessId?: string; currency?: string };
const toAnalysis = (r: Required<Pick<PriceRow, 'businessId' | 'currency'>> & PriceRow): InvoiceForAnalysis => ({
  id: r.id,
  number: r.number,
  date: fmtDate(r.issueDate)!,
  currency: r.currency,
  businessId: r.businessId,
  supplierKey: supplierKey(r),
  supplierName: r.partyName,
  total: core.money(r.taxExclusive.toString()).toFixed(2),
  lines: ((r.lines as UblLine[]) ?? []).map((l) => ({ name: l.name, quantity: l.quantity, unit: l.unit, amount: l.amount, unitPrice: l.unitPrice })),
});

/**
 * Gelen faturayı aynı tedarikçinin son üç uygun faturasının medyanıyla karşılaştırır (aynı para birimi, önce aynı işletme).
 * Eşikler müşteri ayarından gelir (varsayılan birim fiyat %15, toplam %30). Miktar artışı fiyat uyarısı sayılmaz;
 * karşılaştırılabilir geçmiş yoksa uyarı üretilmez. Yok sayılan faturalar karşılaştırmaya girmez.
 */
export async function priceInfoFor(tx: Tx, rows: PriceRow[], settings?: PriceSettings): Promise<Map<string, PriceInfo>> {
  const out = new Map<string, PriceInfo>();
  const ins = rows.filter((r) => r.direction === 'IN');
  if (!ins.length) return out;
  const s = settings ?? (await controlSettings(tx));
  const minDate = new Date(Math.min(...ins.map((r) => r.issueDate.getTime())) - 400 * 86400000);
  const maxDate = new Date(Math.max(...ins.map((r) => r.issueDate.getTime())));
  // Aynı tedarikçi + diğer tedarikçiler (aynı ürün fiyatı için) + geçen yıl aynı dönem
  const pool = await tx.eInvoice.findMany({
    where: { direction: 'IN', status: { not: 'IGNORED' }, issueDate: { gte: minDate, lte: maxDate } },
    select: { id: true, direction: true, businessId: true, currency: true, partyTaxId: true, partyName: true, issueDate: true, number: true, taxExclusive: true, lines: true },
    orderBy: [{ issueDate: 'asc' }, { createdAt: 'asc' }],
  });
  const poolA = pool.map(toAnalysis);
  const byId = new Map(pool.map((p) => [p.id, p]));
  for (const r of ins) {
    const full = byId.get(r.id) ?? (r.businessId && r.currency ? (r as Required<Pick<PriceRow, 'businessId' | 'currency'>> & PriceRow) : null);
    const key = supplierKey(r);
    const prev = pool.filter((p) => p.id !== r.id && supplierKey(p) === key && (p.issueDate < r.issueDate || (p.issueDate.getTime() === r.issueDate.getTime() && p.number < r.number))).pop();
    const thresholds = { unitPricePct: s.unitPricePct, totalPct: s.totalPct, minEffect: s.minEffect };
    if (!full) {
      out.set(r.id, { previous: null, totalChangePct: null, changes: [], alert: false, analysis: null, thresholds });
      continue;
    }
    const a = analyzeInvoice(toAnalysis(full), poolA, s);
    const changes: PriceChange[] = a.lines
      .filter((l) => l.status === 'ALERT')
      .map((l) => ({ name: l.name, unit: l.unit || null, previousPrice: core.money(l.baseline!.price).toFixed(2), currentPrice: core.money(l.unitPrice!).toFixed(2), changePct: l.changePct! }));
    out.set(r.id, {
      previous: prev ? { id: prev.id, number: prev.number, issueDate: fmtDate(prev.issueDate)!, taxExclusive: core.money(prev.taxExclusive.toString()).toFixed(2) } : null,
      totalChangePct: a.total.changePct,
      changes,
      alert: a.alert,
      analysis: a,
      thresholds,
    });
  }
  return out;
}

/**
 * e-Fatura dosya aktarımı (UBL-TR XML/ZIP). Entegratörden (NetteFatura vb.) indirilen resmî
 * XML okunur, ETTN ile mükerrer engellenir, merkez ekibi inceleyip onaylayınca borç/alacak
 * kaydı oluşur. Onaysız fatura hiçbir rapora girmez. Patron bu uçlara erişemez.
 */
@Controller('e-fatura')
export class EInvoicesController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @RequirePermission('import')
  @Post('yukle')
  @UseInterceptors(FilesInterceptor('files', MAX_FILES, { limits: { fileSize: 25 * 1024 * 1024 } }))
  async upload(@Auth() ctx: AuthContext, @UploadedFiles() files: Express.Multer.File[] | undefined, @Body() body: Record<string, string>) {
    if (!files?.length) throw new DomainError('En az bir XML veya ZIP dosyası seçin', 'FILE_REQUIRED', 400);
    const dto = UploadDto.parse(body);
    if (!inScope(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
    const { items, errors } = await extractXml(files);
    const parsed: { item: Extracted; inv: UblInvoice }[] = [];
    for (const item of items) {
      try {
        const inv = parseUblInvoice(item.xml);
        if (inv.currency !== 'TRY') {
          errors.push({ file: item.name, message: `${inv.number}: ${inv.currency} para birimli fatura doğrulanmış kur olmadan aktarılmaz` });
          continue;
        }
        parsed.push({ item, inv });
      } catch (e) {
        errors.push({ file: item.name, message: e instanceof UblError ? e.message : 'XML okunamadı' });
      }
    }
    return this.db.tx(
      ctx,
      async (tx) => {
        const biz = await tx.business.findUnique({ where: { id: dto.businessId } });
        if (!biz) throw new DomainError('İşletme bulunamadı', 'INVALID_REFERENCE');
        const existing = new Set((await tx.eInvoice.findMany({ where: { ettn: { in: parsed.map((p) => p.inv.ettn) } }, select: { ettn: true } })).map((x) => x.ettn));
        const cps = await tx.counterparty.findMany({ select: { id: true, name: true, taxId: true, active: true } });
        const created: { id: string; number: string; partyName: string; payable: string; counterpartyMatched: boolean }[] = [];
        const duplicates: { file: string; number: string }[] = [];
        for (const { item, inv } of parsed) {
          if (existing.has(inv.ettn)) {
            duplicates.push({ file: item.name, number: inv.number });
            continue;
          }
          existing.add(inv.ettn);
          const party = dto.direction === 'IN' ? inv.supplier : inv.customer;
          const own = dto.direction === 'IN' ? inv.customer : inv.supplier;
          const cp = (party.taxId && cps.find((c) => c.active && c.taxId === party.taxId)) || cps.find((c) => c.active && normalizeName(c.name) === normalizeName(party.name));
          const row = await tx.eInvoice.create({
            data: {
              tenantId: ctx.tenantId,
              businessId: dto.businessId,
              direction: dto.direction,
              ettn: inv.ettn,
              number: inv.number.slice(0, 40),
              issueDate: dateOf(inv.issueDate),
              dueDate: inv.dueDate ? dateOf(inv.dueDate) : null,
              profile: inv.profile,
              typeCode: inv.typeCode,
              currency: inv.currency,
              partyName: party.name.slice(0, 200),
              partyTaxId: party.taxId,
              partyIsPerson: party.isPerson,
              ownTaxId: own.taxId,
              counterpartyId: cp?.id ?? null,
              taxExclusive: inv.taxExclusive,
              taxAmount: inv.taxAmount,
              withholding: inv.withholding,
              payable: inv.payable,
              lines: JSON.parse(JSON.stringify(inv.lines.slice(0, 200))),
              notes: inv.notes.slice(0, 10).map((n) => n.slice(0, 500)),
              source: dto.source,
              fileName: item.name,
              fileSha256: item.sha,
              waybillNo: inv.waybill?.number ?? null,
              waybillDate: inv.waybill?.date ? dateOf(inv.waybill.date) : null,
              createdById: ctx.userId,
            },
          });
          created.push({ id: row.id, number: row.number, partyName: row.partyName, payable: core.money(inv.payable).toFixed(2), counterpartyMatched: !!cp });
          // Paket 09.4: aynı fatura daha önce fotoğraf/PDF olarak yüklendiyse inceleme kuyruğunda işaretlenir (birleştirme yok)
          for (const d of await findDocumentsForInvoice(tx, row.number)) {
            await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, kind: 'DUPLICATE_DOCUMENT', title: `e-Fatura ${row.number} daha önce fotoğraf/PDF olarak yüklenmiş`, amount: row.payable, refType: 'document', refId: d.id } });
          }
        }
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'einvoice.upload', entity: 'business', entityId: dto.businessId, data: { direction: dto.direction, created: created.length, duplicates: duplicates.length, errors: errors.length } } });
        return { created, duplicates, errors };
      },
      { timeoutMs: 60000 },
    );
  }

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z
      .object({ status: z.enum(['PENDING', 'POSTED', 'IGNORED']).default('PENDING'), direction: z.enum(['IN', 'OUT']).optional(), businessId: uuid.optional() })
      .parse(q);
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.eInvoice.findMany({
        where: { status: f.status, ...(f.direction ? { direction: f.direction } : {}), ...(f.businessId ? { businessId: f.businessId } : {}) },
        orderBy: [{ issueDate: 'desc' }, { number: 'desc' }],
        take: 500,
      });
      const visible = rows.filter((r) => inScope(ctx.scope, r.businessId));
      const prices = await priceInfoFor(tx, visible);
      const counts = await tx.eInvoice.groupBy({ by: ['status', 'businessId'], _count: { _all: true } });
      const tally = { PENDING: 0, POSTED: 0, IGNORED: 0 } as Record<string, number>;
      for (const c of counts) if (inScope(ctx.scope, c.businessId)) tally[c.status] += c._count._all;
      return {
        counts: tally,
        items: visible.map((r) => ({
          id: r.id, businessId: r.businessId, direction: r.direction, number: r.number, issueDate: fmtDate(r.issueDate), dueDate: fmtDate(r.dueDate),
          typeCode: r.typeCode, profile: r.profile, partyName: r.partyName, partyTaxId: r.partyTaxId, counterpartyId: r.counterpartyId,
          taxExclusive: dec(r.taxExclusive), taxAmount: dec(r.taxAmount), withholding: dec(r.withholding), payable: dec(r.payable),
          status: r.status, journalId: r.journalId, ignoreReason: r.ignoreReason, source: r.source,
          waybillNo: r.waybillNo, waybillDate: fmtDate(r.waybillDate),
          priceAlert: prices.get(r.id)?.alert ?? false,
        })),
      };
    });
  }

  @CenterStaff()
  @Get(':id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const r = await this.load(tx, ctx, id);
      const warnings: string[] = [];
      const sum = core.money(r.taxExclusive.toString()).plus(r.taxAmount.toString()).minus(r.withholding.toString());
      if (!sum.eq(r.payable.toString())) warnings.push(`Ödenecek tutar (${dec(r.payable)}) KDV hariç + KDV − tevkifat toplamından (${sum.toFixed(2)}) farklı. Belgedeki ödenecek tutar esas alınır; faturayı kontrol edin.`);
      if (r.typeCode && !POSTABLE_TYPES.has(r.typeCode)) warnings.push(`${r.typeCode} türündeki fatura otomatik kaydedilmez; muhasebe ile değerlendirip gerekirse elle girin ve faturayı yok sayın.`);
      if (r.direction === 'OUT') warnings.push('Giden faturanın satışı POS, kasa veya başka bir aktarımla zaten gelir olarak kaydedildiyse bu faturayı kaydetmeyin; ikinci gelir oluşur. Bu durumda "Yok say" seçin.');
      // Bizim taraf VKN: doğrulanmış hukuki eşleme varsa tam numara, eski kayıtta yalnız son dört hane karşılaştırılır
      const legal = await tx.legalEntityMapping.findFirst({ where: { businessId: r.businessId, validFrom: { lte: r.issueDate }, OR: [{ validTo: null }, { validTo: { gte: r.issueDate } }] }, orderBy: { validFrom: 'desc' } });
      let ownCheck: 'MATCH' | 'MISMATCH' | 'UNVERIFIED' = 'UNVERIFIED';
      const ownRef = legal?.taxId ?? legal?.taxIdLast4;
      if (ownRef && r.ownTaxId) {
        ownCheck = r.ownTaxId.endsWith(ownRef) ? 'MATCH' : 'MISMATCH';
        if (ownCheck === 'MISMATCH') warnings.push('Faturadaki bizim taraf VKN, işletmenin hukuki kişi eşlemesiyle uyuşmuyor. Yanlış işletmeye yüklenmiş olabilir.');
      }
      const cps = await tx.counterparty.findMany({ where: { active: true }, select: { id: true, name: true, kind: true, taxId: true }, orderBy: { name: 'asc' } });
      // Yüklemeden sonra açılan cari de bulunur: önce kayıtlı bağ, sonra VKN, sonra birebir ad
      const matched =
        (r.counterpartyId ? cps.find((c) => c.id === r.counterpartyId) : undefined) ??
        (r.partyTaxId ? cps.find((c) => c.taxId === r.partyTaxId) : undefined) ??
        cps.find((c) => normalizeName(c.name) === normalizeName(r.partyName)) ??
        null;
      const cpId = matched?.id ?? null;
      // Öneri: aynı carinin son kaydedilmiş faturasındaki kalem
      let suggestedCategoryId: string | null = r.categoryId;
      let suggestionReason: string | null = null;
      if (!suggestedCategoryId && cpId && r.direction === 'IN') {
        const last = await tx.eInvoice.findFirst({ where: { counterpartyId: cpId, status: 'POSTED', categoryId: { not: null } }, orderBy: { issueDate: 'desc' } });
        if (last) {
          suggestedCategoryId = last.categoryId;
          suggestionReason = `Bu carinin ${last.number} numaralı son faturası bu kalemle kaydedildi`;
        }
      }
      const issue = fmtDate(r.issueDate)!;
      const period = monthOf(issue);
      const cards =
        r.direction === 'IN' && cpId
          ? (await tx.recurringExpense.findMany({ where: { counterpartyId: cpId, businessId: r.businessId, active: true } })).filter((c) => core.isDueInMonth(c, period))
          : [];
      const recorded = cards.length ? await tx.journal.findMany({ where: { recurringExpenseId: { in: cards.map((c) => c.id) }, recurringPeriod: period, reversedById: null, reversalOfId: null }, select: { recurringExpenseId: true } }) : [];
      if (!suggestedCategoryId && cards.length === 1) {
        suggestedCategoryId = cards[0].categoryId;
        suggestionReason = `"${cards[0].name}" masraf kartının kalemi`;
      }
      const journal = r.journalId ? await tx.journal.findUnique({ where: { id: r.journalId }, select: { id: true, date: true, reversedById: true } }) : null;
      const price = (await priceInfoFor(tx, [r])).get(r.id) ?? null;
      if (price?.changes.length) warnings.push(`${price.changes.length} kalemin birim fiyatı aynı tedarikçinin son faturalarının medyanına göre %${price.thresholds.unitPricePct} veya daha fazla değişti (fiyat farkının bu faturadaki etkisi ${core.money(price.analysis!.total.priceEffect).toFixed(2)} TL). Fiyat farkını tedarikçiyle kontrol edin.`);
      else if (price?.alert && price.totalChangePct) warnings.push(`Fatura toplamı aynı tedarikçinin son faturalarının medyanına göre %${price.totalChangePct} değişti. Fiyat farkını tedarikçiyle kontrol edin.`);
      else if (price?.alert && price.totalChangePct) warnings.push(`Fatura toplamı aynı tedarikçinin önceki faturasına (${price.previous!.number}) göre %${Math.abs(Number(price.totalChangePct)).toLocaleString('tr-TR')} ${Number(price.totalChangePct) > 0 ? 'yüksek' : 'düşük'}.`);
      return {
        id: r.id, businessId: r.businessId, direction: r.direction, ettn: r.ettn, number: r.number, issueDate: issue, dueDate: fmtDate(r.dueDate),
        profile: r.profile, typeCode: r.typeCode, currency: r.currency, partyName: r.partyName, partyTaxId: r.partyTaxId, partyIsPerson: r.partyIsPerson,
        ownCheck, taxExclusive: dec(r.taxExclusive), taxAmount: dec(r.taxAmount), withholding: dec(r.withholding), payable: dec(r.payable),
        vatEffect: core.money(r.payable.toString()).minus(r.taxExclusive.toString()).toFixed(2),
        lines: r.lines, notes: r.notes, source: r.source, fileName: r.fileName, status: r.status, ignoreReason: r.ignoreReason,
        waybillNo: r.waybillNo, waybillDate: fmtDate(r.waybillDate), price,
        journal: journal ? { id: journal.id, date: fmtDate(journal.date) } : null,
        postable: !r.typeCode || POSTABLE_TYPES.has(r.typeCode),
        warnings,
        counterparty: matched ? { id: matched.id, name: matched.name, kind: matched.kind } : null,
        counterpartyCandidates: cps.filter((c) => (r.direction === 'IN' ? c.kind !== 'CUSTOMER' : c.kind !== 'SUPPLIER')).map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
        suggestion: { categoryId: suggestedCategoryId, reason: suggestionReason },
        recurringCards: cards.map((c) => ({ id: c.id, name: c.name, categoryId: c.categoryId, branchId: c.branchId, period, recorded: recorded.some((x) => x.recurringExpenseId === c.id) })),
      };
    });
  }

  /** Onay: gelen fatura → gider/maliyet (KDV hariç) + yönetimsel KDV + cariye borç; giden fatura → alacak + gelir (KDV hariç) */
  @CenterStaff()
  @RequirePermission('import')
  @Post(':id/onayla')
  approve(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = ApproveDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const r = await this.load(tx, ctx, id);
      const key = `einvoice:${id}:${dto.idempotencyKey}`;
      if (r.status === 'POSTED') {
        const j = r.journalId ? await tx.journal.findUnique({ where: { id: r.journalId }, select: { idempotencyKey: true } }) : null;
        if (j?.idempotencyKey === key) return { id: r.journalId, created: false };
        throw new DomainError('Bu fatura zaten kaydedildi', 'ALREADY_POSTED', 409);
      }
      if (r.status !== 'PENDING') throw new DomainError('Yok sayılan fatura kaydedilemez; önce geri alın', 'IGNORED', 409);
      if (r.typeCode && !POSTABLE_TYPES.has(r.typeCode)) throw new DomainError(`${r.typeCode} türündeki fatura otomatik kaydedilmez`, 'TYPE_NOT_SUPPORTED');
      const net = core.money(r.taxExclusive.toString());
      const gross = core.money(r.payable.toString());
      if (gross.lt(net)) throw new DomainError('Ödenecek tutar KDV hariç tutardan küçük; faturayı muhasebe ile kontrol edin', 'AMOUNT_MISMATCH');
      if (net.lte(0)) throw new DomainError('Faturada KDV hariç tutar yok', 'AMOUNT_MISMATCH');
      if (r.direction === 'IN') await assertApprovalLimit(tx, ctx, gross, 'Bu fatura');
      if (r.direction === 'OUT' && !dto.confirmNoOtherSale) throw new DomainError('Bu satışın başka kaynaktan gelir olarak kaydedilmediğini onaylayın', 'CONFIRM_REQUIRED');

      // Cari: seçilen, yeni açılan ya da yüklemede eşleşen
      let counterpartyId = dto.counterpartyId ?? r.counterpartyId;
      if (dto.createCounterparty) {
        const same = await tx.counterparty.findFirst({ where: r.partyTaxId ? { taxId: r.partyTaxId } : { name: { equals: r.partyName.trim(), mode: 'insensitive' } } });
        if (same) counterpartyId = same.id;
        else {
          const c = await tx.counterparty.create({ data: { tenantId: ctx.tenantId, name: r.partyName.trim().slice(0, 120), kind: r.direction === 'IN' ? 'SUPPLIER' : 'CUSTOMER', taxId: r.partyTaxId, note: 'e-Fatura aktarımından açıldı' } });
          await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'counterparty.create', entity: 'counterparty', entityId: c.id, data: { from: 'einvoice', invoiceId: id } } });
          counterpartyId = c.id;
        }
      }
      if (!counterpartyId) throw new DomainError('Faturanın carisini seçin veya yeni cari açın', 'COUNTERPARTY_REQUIRED');

      const date = fmtDate(r.issueDate)!;
      const dueDate = dto.dueDate === undefined ? fmtDate(r.dueDate) : dto.dueDate;
      if (dueDate && dueDate < date) throw new DomainError('Vade tarihi fatura tarihinden önce olamaz', 'DUE_DATE');
      let branchId = dto.branchId ?? null;
      let activityId = dto.activityId ?? null;
      let allocation = dto.allocation;
      let categoryId = dto.categoryId ?? null;
      let recurring: { id: string; period: string } | null = null;

      if (dto.recurringExpenseId) {
        if (r.direction !== 'IN') throw new DomainError('Masraf kartı yalnız gelen faturaya bağlanır', 'CARD_DIRECTION');
        const card = await tx.recurringExpense.findUnique({ where: { id: dto.recurringExpenseId } });
        if (!card || card.businessId !== r.businessId || !inScope(ctx.scope, card.businessId, card.branchId)) throw new DomainError('Masraf kartı bu işletmeye ait değil', 'INVALID_REFERENCE');
        if (!card.active) throw new DomainError('Pasif masraf kartına kayıt girilemez', 'CARD_INACTIVE');
        const period = monthOf(date);
        if (!core.isDueInMonth(card, period)) throw new DomainError('Bu kartın fatura ayında ödemesi yok', 'NOT_DUE');
        const done = await tx.journal.findFirst({ where: { recurringExpenseId: card.id, recurringPeriod: period, reversedById: null, reversalOfId: null } });
        if (done) throw new DomainError(`${card.name} için ${period} dönemi zaten kaydedilmiş. Mükerrer gider oluşmaması için faturayı yok sayın veya önceki kaydı ters çevirin.`, 'ALREADY_RECORDED', 409);
        branchId = card.branchId;
        activityId = card.activityId;
        allocation = (card.allocation as 'CENTER' | 'UNALLOCATED' | null) ?? allocation;
        categoryId = card.categoryId;
        recurring = { id: card.id, period };
      }

      if (branchId) {
        if (!inScope(ctx.scope, r.businessId, branchId)) throw new DomainError('Kapsam dışı şube', 'OUT_OF_SCOPE', 403);
        const a = await tx.$queryRaw<{ businessId: string }[]>`
          SELECT "businessId" FROM branch_assignment WHERE "branchId" = ${branchId}::uuid
            AND "validFrom" <= ${date}::date AND ("validTo" IS NULL OR "validTo" >= ${date}::date)`;
        if (a[0]?.businessId !== r.businessId) throw new DomainError('Şube fatura tarihinde bu işletmeye bağlı değil', 'BRANCH_BUSINESS');
      }

      const dim = { businessId: r.businessId, branchId, activityId, date };
      let draft: core.JournalDraft;
      if (r.direction === 'IN') {
        if (!categoryId) throw new DomainError('Gider kalemini seçin', 'CATEGORY_REQUIRED');
        const cat = await tx.expenseCategory.findUnique({ where: { id: categoryId } });
        if (!cat || !cat.active) throw new DomainError('Gider kalemi listede yok veya pasif', 'UNKNOWN_CATEGORY');
        if (cat.name === 'Personel maaşı') throw new DomainError('Maaş faturayla değil bordro akışıyla kaydedilir', 'PAYROLL_CATEGORY');
        draft = core.purchaseInvoice({ ...dim, kind: cat.kind, category: cat.name, net, payable: gross });
      } else {
        categoryId = null;
        draft = core.salesInvoice({ ...dim, net, receivable: gross });
      }
      const j = await this.ledger.post(tx, ctx, draft, {
        idempotencyKey: key,
        memo: `e-Fatura ${r.number} · ${r.partyName}`.slice(0, 300),
        documentNo: r.number.slice(0, 40),
        allocation: allocation ?? 'UNALLOCATED',
        counterpartyId,
        dueDate,
        recurringExpenseId: recurring?.id ?? null,
        recurringPeriod: recurring?.period ?? null,
      });
      if (dto.waybillDate && dto.waybillDate > core.todayInTz()) throw new DomainError('İrsaliye tarihi ileri bir tarih olamaz', 'WAYBILL_DATE');
      const waybill = dto.waybillNo === undefined ? {} : { waybillNo: dto.waybillNo, waybillDate: dto.waybillNo && dto.waybillDate ? dateOf(dto.waybillDate) : null };
      const upd = await tx.eInvoice.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'POSTED', journalId: j.id, counterpartyId, categoryId, decidedById: ctx.userId, decidedAt: new Date(), ...waybill } });
      if (upd.count !== 1) throw new DomainError('Fatura başka bir işlemle değiştirildi; sayfayı yenileyin', 'CONFLICT', 409);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'einvoice.post', entity: 'e_invoice', entityId: id, data: { journalId: j.id, recurringExpenseId: recurring?.id ?? null } } });
      return j;
    });
  }

  @CenterStaff()
  @RequirePermission('import')
  @Post(':id/yoksay')
  ignore(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const { reason } = ReasonDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const r = await this.load(tx, ctx, id);
      if (r.status !== 'PENDING') throw new DomainError('Yalnız bekleyen fatura yok sayılabilir', 'LOCKED', 409);
      await tx.eInvoice.update({ where: { id }, data: { status: 'IGNORED', ignoreReason: reason, decidedById: ctx.userId, decidedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'einvoice.ignore', entity: 'e_invoice', entityId: id, data: { reason } } });
      return { ok: true };
    });
  }

  /** Geri al: yok sayılan bekleyene döner; kaydedilen fatura gerekçeli ters kayıtla bekleyene döner (kayıt silinmez) */
  @CenterStaff()
  @RequirePermission('import')
  @Post(':id/geri-al')
  undo(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const { reason } = ReasonDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const r = await this.load(tx, ctx, id);
      if (r.status === 'PENDING') throw new DomainError('Fatura zaten bekliyor', 'LOCKED', 409);
      let reversalId: string | null = null;
      if (r.status === 'POSTED' && r.journalId) reversalId = (await this.ledger.reverse(tx, ctx, r.journalId, `e-Fatura ${r.number} geri alındı: ${reason}`)).id;
      await tx.eInvoice.update({ where: { id }, data: { status: 'PENDING', journalId: null, ignoreReason: null, decidedById: ctx.userId, decidedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'einvoice.undo', entity: 'e_invoice', entityId: id, data: { reason, from: r.status, reversalId } } });
      return { ok: true, reversalId };
    });
  }

  private async load(tx: Tx, ctx: AuthContext, id: string) {
    const r = await tx.eInvoice.findUnique({ where: { id } });
    if (!r || !inScope(ctx.scope, r.businessId)) throw new NotFoundException({ message: 'Fatura bulunamadı', code: 'NOT_FOUND' });
    return r;
  }
}
