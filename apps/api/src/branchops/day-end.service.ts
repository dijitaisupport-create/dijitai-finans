import { Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, uuid } from '../common/validate';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { TransactionsController } from '../transactions/transactions.controller';
import { expectedCash, recordPhysicalCount } from '../reconciliation/reconciliation.controller';
import { BranchCtx } from './common';
import { BranchCashService, REMITTANCE_STATUS_LABEL, SALES_STATUS_LABEL } from './branch-cash.service';

type Entry = Parameters<TransactionsController['createEntry']>[2];

/** Tutar alanı: boş bırakılabilir (null), 0 olabilir, virgül kabul edilir */
const amt = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim().replace(/\s/g, ''))
  .transform((v) => (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(v) ? v.replace(/\./g, '').replace(',', '.') : v.replace(',', '.')))
  .refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Tutarı 0 veya daha büyük, en çok 2 ondalıklı girin');
const optAmt = z.union([amt, z.null()]).optional();
const PosLine = z.object({ terminalId: uuid, closeRef: z.string().trim().max(40).optional(), amount: optAmt, noActivity: z.boolean().optional() }).strict();
const OtherLine = z.object({ channel: z.enum(['MEAL_CARD', 'TRANSFER', 'CREDIT', 'ONLINE']), amount: amt, includedInPos: z.boolean().optional() }).strict();
const MissingDoc = z.object({ key: z.string().max(60), reason: z.string().trim().min(3, 'Belgenin neden eklenmediğini yazın').max(300) }).strict();
const SalesPart = {
  cashSales: z.union([amt, z.null()]),
  pos: z.array(PosLine).max(40),
  other: z.array(OtherLine).max(4).default([]),
  returnsTotal: optAmt,
  compsTotal: optAmt,
  discountsTotal: optAmt,
  missingDocs: z.array(MissingDoc).max(40).default([]),
  note: z.string().trim().max(500).optional(),
};
export const SubmitDayEndDto = z.object({ idempotencyKey: z.string().min(8).max(100), counted: amt, ...SalesPart }).strict();
export const ResubmitDayEndDto = z.object({ idempotencyKey: z.string().min(8).max(100), reason: z.string().trim().max(300).optional(), ...SalesPart }).strict();
export const DecideDto = z
  .object({ action: z.enum(['post', 'verify', 'skip']), activityId: uuid.nullable().optional(), note: z.string().trim().max(500).optional() })
  .strict()
  .superRefine((v, c) => {
    if (v.action === 'skip' && (!v.note || v.note.length < 3)) c.addIssue({ code: 'custom', path: ['note'], message: 'Satışı yazmadan kapatmanın gerekçesini yazın' });
  });
export const CorrectionDto = z.object({ reason: z.string().trim().min(5, 'Düzeltme gerekçesini yazın').max(500) }).strict();
export const CloseMissingDto = z.object({ key: z.string().max(60), note: z.string().trim().min(3, 'Belgenin nasıl tamamlandığını veya neden gerekmediğini yazın').max(300) }).strict();

type SalesInput = { cashSales: string | null; pos: z.infer<typeof PosLine>[]; other: z.infer<typeof OtherLine>[]; returnsTotal?: string | null; compsTotal?: string | null; discountsTotal?: string | null; missingDocs: z.infer<typeof MissingDoc>[]; note?: string };
interface MissingDocRow { key: string; label: string; reason: string; followUp: 'OPEN' | 'DONE'; closedNote?: string; closedById?: string; closedAt?: string }

export const REPORT_STATUS_LABEL: Record<string, string> = { SUBMITTED: 'Merkez kontrolünde', CORRECTION: 'Düzeltme istendi', DONE: 'Sonuçlandı' };
const COUNT_LABEL: Record<string, string> = { WAITING: 'Satış kararı bekleniyor', NONE: 'Fark yok', PENDING: 'Fark onay bekliyor', APPROVED: 'Fark onaylandı', DISMISSED: 'Fark onaylanmadı', LEGACY: 'Kaydedildi' };

const last4 = (t: string | null) => (t ? t.slice(-4) : null);

/**
 * Paket 08 — şube gün sonu bildirimi. Personel tek gönderide nakit satış, cihaz bazında POS, diğer kanallar, belge
 * eksikleri ve kör kasa sayımını yollar. Satış merkez kararına kadar deftere yazılmaz; kasa sayımı satış kararı ve
 * sayımdan önceki teslimler sonuçlanınca, SAYIM ANINDAKİ beklenen bakiyeye göre kaydedilir.
 */
/** F3: şubenin (yoksa işletmenin) bu kanaldaki etkin bekleyen tahsilat hesabı; birden çoksa ada göre ilki */
async function channelAccount(tx: Tx, businessId: string, branchId: string, channel: 'MEAL_CARD' | 'ONLINE') {
  const list = await tx.moneyAccount.findMany({ where: { kind: 'POS_PENDING', active: true, businessId, collectionChannel: channel, OR: [{ branchId }, { branchId: null }] }, orderBy: { name: 'asc' } });
  return list.find((a) => a.branchId === branchId) ?? list[0] ?? null;
}

@Injectable()
export class DayEndService {
  private readonly entries: TransactionsController;

  constructor(
    private readonly db: PrismaService,
    ledger: LedgerService,
    private readonly cashOps: BranchCashService,
  ) {
    this.entries = new TransactionsController(db, ledger);
  }

  /** İş gününde aktif cihazlar (aktiflik dönemine göre; bugünkü atama geçmiş günlere uygulanmaz) */
  terminalsOn(tx: Tx, branchId: string, date: string) {
    return tx.posTerminal.findMany({ where: { branchId, activeFrom: { lte: dateOf(date) }, OR: [{ activeTo: null }, { activeTo: { gte: dateOf(date) } }] }, orderBy: { name: 'asc' } });
  }

  /** Belge eksikleri: satış varsa Z raporu; tutar girilen her cihaz için POS kapanış raporu; yemek kartı satışı varsa raporu */
  private async requiredDocs(tx: Tx, shiftId: string, input: SalesInput, terminals: { id: string; name: string }[]) {
    const docs = await tx.document.findMany({ where: { shiftId, removedAt: null }, select: { docType: true, posTerminalId: true, note: true } });
    const totals = core.dayEndTotals({ cashSales: input.cashSales, pos: input.pos.map((p) => ({ ...p, amount: p.amount ?? null })), other: input.other });
    const need: { key: string; label: string; present: boolean }[] = [];
    if (core.money(totals.total).gt(0)) need.push({ key: 'Z', label: 'Z raporu', present: docs.some((d) => d.docType === 'Z_RAPORU') });
    for (const t of totals.byTerminal) {
      if (t.noActivity || !core.money(t.amount).gt(0)) continue;
      const name = terminals.find((x) => x.id === t.terminalId)?.name ?? 'POS';
      need.push({ key: `POS:${t.terminalId}`, label: `${name} kapanış raporu`, present: docs.some((d) => d.docType === 'POS_SLIP' && d.posTerminalId === t.terminalId) });
    }
    if (input.other.some((o) => o.channel === 'MEAL_CARD')) need.push({ key: 'MEAL', label: 'Yemek kartı raporu', present: docs.some((d) => d.docType === 'POS_SLIP' && !d.posTerminalId && /yemek/i.test(d.note ?? '')) });
    return { need, totals };
  }

  private missingRows(need: { key: string; label: string; present: boolean }[], given: z.infer<typeof MissingDoc>[]): MissingDocRow[] {
    const missing = need.filter((n) => !n.present);
    const noReason = missing.filter((m) => !given.find((g) => g.key === m.key));
    if (noReason.length) throw new DomainError(`Eksik belge için gerekçe yazın: ${noReason.map((m) => m.label).join(', ')}`, 'DOC_REASON_REQUIRED', 422, { missing: noReason.map((m) => ({ key: m.key, label: m.label })) });
    return missing.map((m) => ({ key: m.key, label: m.label, reason: given.find((g) => g.key === m.key)!.reason, followUp: 'OPEN' as const }));
  }

  private validate(input: SalesInput, terminals: { id: string }[]) {
    const problems = core.validateDayEnd({ cashSales: input.cashSales, pos: input.pos.map((p) => ({ terminalId: p.terminalId, closeRef: p.closeRef ?? '', amount: p.amount ?? null, noActivity: !!p.noActivity })), other: input.other }, terminals.map((t) => t.id));
    if (problems.length) throw new DomainError(problems[0].message, 'DAY_END_INVALID', 422, { problems });
  }

  private async writeLines(tx: Tx, ctx: AuthContext, reportId: string, input: SalesInput) {
    for (const p of input.pos) {
      await tx.dayEndPosLine.create({ data: { tenantId: ctx.tenantId, reportId, terminalId: p.terminalId, closeRef: (p.closeRef ?? '').trim(), amount: p.noActivity ? null : core.money(p.amount!).toFixed(2), noActivity: !!p.noActivity } });
    }
  }

  private dec = (v: string | null | undefined) => (v === undefined || v === null ? null : core.money(v).toFixed(2));

  // ------------------------------------------------------------ şube personeli

  /** Gün sonu formu: iş günü, aktif cihazlar (ad, banka, terminalin son 4 hanesi), vardiya belgeleri. Beklenen bakiye YOK. */
  async form(tx: Tx, ctx: AuthContext, b: BranchCtx) {
    const s = b.cash ? await tx.shift.findFirst({ where: { moneyAccountId: b.cash.id, status: 'OPEN' } }) : null;
    const date = s ? fmtDate(s.businessDate)! : b.today;
    const terminals = await this.terminalsOn(tx, b.branchId, date);
    const report = await tx.dayEndReport.findFirst({ where: { branchId: b.branchId, businessDate: dateOf(date) } });
    const docs = s && s.openedById === ctx.userId ? await tx.document.findMany({ where: { shiftId: s.id, removedAt: null }, select: { id: true, docType: true, posTerminalId: true, fileName: true, note: true, extracted: true }, orderBy: { createdAt: 'asc' } }) : [];
    return {
      businessDate: date,
      canSubmit: !!s && s.openedById === ctx.userId && !report,
      hasOwnShift: !!s && s.openedById === ctx.userId,
      alreadyReported: report ? { id: report.id, status: report.status, statusLabel: REPORT_STATUS_LABEL[report.status] } : null,
      terminals: terminals.map((t) => ({ id: t.id, name: t.name, bank: t.bankName, last4: last4(t.terminalNo) })),
      channels: (Object.keys(core.OTHER_CHANNEL_LABEL) as core.OtherChannel[]).map((c) => ({ value: c, label: core.OTHER_CHANNEL_LABEL[c] })),
      documents: await withReading(tx, docs.map((d) => ({ id: d.id, docType: d.docType, posTerminalId: d.posTerminalId, fileName: d.fileName, mealCard: /yemek/i.test(d.note ?? ''), suggestion: zPosSuggestion(d.extracted) }))),
    };
  }

  /**
   * Gün sonu gönderimi (tek işlem). Bağlantı kesilip aynı istek anahtarıyla tekrar gelirse ilk sonuç döner; ikinci
   * satış veya sayım oluşmaz. Vardiya gün sonu olarak kapanır; satış merkez onayına, sayım satış kararına bekler.
   */
  async submit(tx: Tx, ctx: AuthContext, b: BranchCtx, shift: { id: string; businessDate: Date; moneyAccountId: string; openedById: string }, d: z.infer<typeof SubmitDayEndDto>) {
    const date = fmtDate(shift.businessDate)!;
    const dup = await tx.dayEndReport.findFirst({ where: { branchId: b.branchId, businessDate: shift.businessDate } });
    if (dup) throw new DomainError('Bu iş günü için gün sonu zaten gönderildi. Ek satış veya düzeltme için merkeze bildirin.', 'DAY_END_EXISTS', 409);
    const terminals = await this.terminalsOn(tx, b.branchId, date);
    this.validate(d, terminals);
    const { need, totals } = await this.requiredDocs(tx, shift.id, d, terminals);
    const missing = this.missingRows(need, d.missingDocs);
    // Kör sayım: sayıldığı anda değiştirilemez kayıt. Beklenen bakiye personele dönmez.
    const pc = await recordPhysicalCount(tx, ctx, { moneyAccountId: shift.moneyAccountId, businessId: b.businessId, branchId: b.branchId, businessDate: date, kind: 'CLOSE', counted: core.money(d.counted).toFixed(2), shiftId: shift.id });
    const timing = core.closeTiming(b.hours, date, b.local);
    await tx.shift.update({
      where: { id: shift.id },
      data: { status: 'CLOSED', closedById: ctx.userId, closedAt: pc.countedAt, closingCount: core.money(d.counted).toFixed(2), closingExpected: await expectedCash(tx, shift.moneyAccountId, date), closingKind: 'DAY_END', lateClose: timing.late, zReportTotal: totals.total, cardTotal: totals.pos, salesStatus: 'PENDING', countPending: true, note: d.note ?? undefined },
    });
    const r = await tx.dayEndReport.create({
      data: {
        tenantId: ctx.tenantId,
        businessId: b.businessId,
        branchId: b.branchId,
        shiftId: shift.id,
        moneyAccountId: shift.moneyAccountId,
        businessDate: shift.businessDate,
        idempotencyKey: d.idempotencyKey,
        cashSales: core.money(d.cashSales!).toFixed(2),
        otherLines: d.other as unknown as Prisma.InputJsonValue,
        returnsTotal: this.dec(d.returnsTotal),
        compsTotal: this.dec(d.compsTotal),
        discountsTotal: this.dec(d.discountsTotal),
        missingDocs: missing as unknown as Prisma.InputJsonValue,
        note: d.note ?? null,
        submittedById: ctx.userId,
      },
    });
    await this.writeLines(tx, ctx, r.id, d);
    await checkDayEndSources(tx, shift.id);
    if (timing.late) await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, kind: 'SHIFT_LATE_CLOSE', title: `${b.branchName}: gün sonu ${timing.minutes} dk geç kapatıldı`, refType: 'shift', refId: shift.id } });
    if (missing.length) await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, kind: 'DAY_END_MISSING_DOC', title: `${b.branchName} ${date}: eksik belge (${missing.map((m) => m.label).join(', ')})`, refType: 'day_end_report', refId: r.id } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'day_end.submit', entity: 'day_end_report', entityId: r.id, data: { terminals: d.pos.length, missingDocs: missing.length, late: timing.late } } });
    return { id: r.id, status: r.status, statusLabel: REPORT_STATUS_LABEL[r.status], totals: { cash: totals.cash, pos: totals.pos, other: totals.other, total: totals.total }, missingDocs: missing.map((m) => m.label), repeated: false };
  }

  /** Aynı istek anahtarıyla gelen tekrar: ilk gönderinin sonucu (vardiya artık kapalı olsa da) */
  async repeated(tx: Tx, ctx: AuthContext, key: string) {
    const r = await tx.dayEndReport.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: key } } });
    if (!r) return null;
    if (r.submittedById !== ctx.userId) throw new DomainError('İstek anahtarı çakıştı; sayfayı yenileyip tekrar deneyin', 'IDEMPOTENCY_CONFLICT', 409);
    const v = await this.salesView(tx, r.id);
    return { id: r.id, status: r.status, statusLabel: REPORT_STATUS_LABEL[r.status], totals: v.totals, missingDocs: (r.missingDocs as unknown as MissingDocRow[]).map((m) => m.label), repeated: true };
  }

  private async salesView(tx: Tx, reportId: string) {
    const r = await tx.dayEndReport.findUniqueOrThrow({ where: { id: reportId } });
    const lines = await tx.dayEndPosLine.findMany({ where: { reportId }, orderBy: [{ terminalId: 'asc' }, { closeRef: 'asc' }] });
    const other = r.otherLines as unknown as z.infer<typeof OtherLine>[];
    const totals = core.dayEndTotals({ cashSales: r.cashSales?.toFixed(2) ?? null, pos: lines.map((l) => ({ terminalId: l.terminalId, closeRef: l.closeRef, amount: l.amount?.toFixed(2) ?? null, noActivity: l.noActivity })), other });
    return { r, lines, other, totals };
  }

  /** Personelin kendi şubesindeki gün sonu gönderileri (son 14 gün): durum ve düzeltme gerekçesi. Sayım farkı gösterilmez. */
  async listForStaff(tx: Tx, branchId: string) {
    const rows = await tx.dayEndReport.findMany({ where: { branchId, submittedAt: { gte: new Date(Date.now() - 14 * 86400000) } }, orderBy: { businessDate: 'desc' }, take: 14 });
    const shifts = new Map((await tx.shift.findMany({ where: { id: { in: rows.map((r) => r.shiftId) } }, select: { id: true, salesStatus: true } })).map((s) => [s.id, s]));
    const out = [];
    for (const r of rows) {
      const v = await this.salesView(tx, r.id);
      const s = shifts.get(r.shiftId);
      out.push({ id: r.id, date: fmtDate(r.businessDate), status: r.status, statusLabel: r.status === 'DONE' ? SALES_STATUS_LABEL[s?.salesStatus ?? 'NONE'] : REPORT_STATUS_LABEL[r.status], correctionReason: r.status === 'CORRECTION' ? r.correctionReason : null, version: r.version, totals: { cash: v.totals.cash, pos: v.totals.pos, other: v.totals.other, total: v.totals.total } });
    }
    return out;
  }

  /** Düzeltme için mevcut bildirim (personel; yalnız kendi şubesi). Sayım tutarı ve beklenen bakiye dönmez. */
  async detailForStaff(tx: Tx, b: BranchCtx, id: string) {
    const r = await tx.dayEndReport.findUnique({ where: { id } });
    if (!r || r.branchId !== b.branchId) throw new NotFoundException({ message: 'Gün sonu bulunamadı', code: 'NOT_FOUND' });
    const v = await this.salesView(tx, id);
    const date = fmtDate(r.businessDate)!;
    const terminals = await this.terminalsOn(tx, b.branchId, date);
    const docs = await tx.document.findMany({ where: { shiftId: r.shiftId, removedAt: null }, select: { id: true, docType: true, posTerminalId: true, fileName: true, note: true, extracted: true } });
    return {
      id: r.id,
      date,
      status: r.status,
      statusLabel: REPORT_STATUS_LABEL[r.status],
      correctionReason: r.correctionReason,
      version: r.version,
      cashSales: r.cashSales?.toFixed(2) ?? null,
      pos: v.lines.map((l) => ({ terminalId: l.terminalId, closeRef: l.closeRef, amount: l.amount?.toFixed(2) ?? null, noActivity: l.noActivity })),
      other: v.other,
      returnsTotal: r.returnsTotal?.toFixed(2) ?? null,
      compsTotal: r.compsTotal?.toFixed(2) ?? null,
      discountsTotal: r.discountsTotal?.toFixed(2) ?? null,
      missingDocs: (r.missingDocs as unknown as MissingDocRow[]).map((m) => ({ key: m.key, label: m.label, reason: m.reason, followUp: m.followUp })),
      note: r.note,
      terminals: terminals.map((t) => ({ id: t.id, name: t.name, bank: t.bankName, last4: last4(t.terminalNo) })),
      documents: await withReading(tx, docs.map((d) => ({ id: d.id, docType: d.docType, posTerminalId: d.posTerminalId, fileName: d.fileName, mealCard: /yemek/i.test(d.note ?? ''), suggestion: zPosSuggestion(d.extracted) }))),
      totals: { cash: v.totals.cash, pos: v.totals.pos, other: v.totals.other, total: v.totals.total },
    };
  }

  /** Düzeltmeye dönen bildirimi yeniden gönderme: önceki sürüm ve gerekçe saklanır. Kasa sayımı değişmez. */
  async resubmit(tx: Tx, ctx: AuthContext, b: BranchCtx, id: string, d: z.infer<typeof ResubmitDayEndDto>) {
    await tx.$queryRaw`SELECT id FROM day_end_report WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.dayEndReport.findUnique({ where: { id } });
    if (!r || r.branchId !== b.branchId) throw new NotFoundException({ message: 'Gün sonu bulunamadı', code: 'NOT_FOUND' });
    if (r.idempotencyKey === d.idempotencyKey && r.status === 'SUBMITTED') {
      const v = await this.salesView(tx, id);
      return { id, status: r.status, statusLabel: REPORT_STATUS_LABEL[r.status], version: r.version, totals: { cash: v.totals.cash, pos: v.totals.pos, other: v.totals.other, total: v.totals.total }, repeated: true };
    }
    if (r.status !== 'CORRECTION') throw new DomainError('Bu gün sonu için düzeltme istenmedi', 'NOT_IN_CORRECTION', 409);
    const date = fmtDate(r.businessDate)!;
    const terminals = await this.terminalsOn(tx, b.branchId, date);
    this.validate(d, terminals);
    const { need, totals } = await this.requiredDocs(tx, r.shiftId, d, terminals);
    const missing = this.missingRows(need, d.missingDocs);
    // Önceki eksiklerden artık tamamlananlar geçmişte "belge eklendi" olarak kapanır (iz kaybolmaz)
    for (const p of r.missingDocs as unknown as MissingDocRow[]) {
      if (missing.find((m) => m.key === p.key)) continue;
      missing.push(p.followUp === 'DONE' ? p : { ...p, followUp: 'DONE', closedNote: 'Belge düzeltmede eklendi', closedById: ctx.userId, closedAt: new Date().toISOString() });
    }
    const before = await this.salesView(tx, id);
    await tx.dayEndRevision.create({
      data: {
        tenantId: ctx.tenantId,
        reportId: id,
        version: r.version,
        reason: d.reason ?? null,
        createdById: ctx.userId,
        snapshot: { cashSales: r.cashSales?.toFixed(2) ?? null, pos: before.lines.map((l) => ({ terminalId: l.terminalId, closeRef: l.closeRef, amount: l.amount?.toFixed(2) ?? null, noActivity: l.noActivity })), other: before.other, returnsTotal: r.returnsTotal?.toFixed(2) ?? null, compsTotal: r.compsTotal?.toFixed(2) ?? null, discountsTotal: r.discountsTotal?.toFixed(2) ?? null, missingDocs: r.missingDocs, note: r.note, correctionReason: r.correctionReason, totals: before.totals, submittedById: r.submittedById, submittedAt: r.submittedAt.toISOString() } as unknown as Prisma.InputJsonValue,
      },
    });
    await tx.dayEndPosLine.deleteMany({ where: { reportId: id } });
    await this.writeLines(tx, ctx, id, d);
    await checkDayEndSources(tx, r.shiftId);
    await tx.dayEndReport.update({
      where: { id },
      data: { idempotencyKey: d.idempotencyKey, status: 'SUBMITTED', version: r.version + 1, cashSales: core.money(d.cashSales!).toFixed(2), otherLines: d.other as unknown as Prisma.InputJsonValue, returnsTotal: this.dec(d.returnsTotal), compsTotal: this.dec(d.compsTotal), discountsTotal: this.dec(d.discountsTotal), missingDocs: missing as unknown as Prisma.InputJsonValue, note: d.note ?? r.note, submittedById: ctx.userId, submittedAt: new Date() },
    });
    await tx.shift.update({ where: { id: r.shiftId }, data: { zReportTotal: totals.total, cardTotal: totals.pos } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'day_end.resubmit', entity: 'day_end_report', entityId: id, data: { version: r.version + 1 } } });
    return { id, status: 'SUBMITTED', statusLabel: REPORT_STATUS_LABEL.SUBMITTED, version: r.version + 1, totals: { cash: totals.cash, pos: totals.pos, other: totals.other, total: totals.total }, repeated: false };
  }

  // ------------------------------------------------------------ merkez

  private async lockReport(tx: Tx, ctx: AuthContext, id: string) {
    await tx.$queryRaw`SELECT id FROM day_end_report WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.dayEndReport.findUnique({ where: { id } });
    if (!r || !inScope(ctx.scope, r.businessId, r.branchId)) throw new NotFoundException({ message: 'Gün sonu bulunamadı', code: 'NOT_FOUND' });
    return r;
  }

  /** Bu şube ve gün için bu bildirim dışında defterde olan satış (Genresman aktarımı, merkez girişi vb.) */
  private async otherSales(tx: Tx, branchId: string, date: string, reportId: string) {
    const r = await tx.$queryRaw<{ s: string | null }[]>`
      SELECT SUM(-l.amount)::text s FROM journal_line l JOIN journal j ON j.id = l."journalId"
      WHERE l.kind = 'REVENUE' AND l."branchId" = ${branchId}::uuid AND l.date = ${date}::date
        AND (j."idempotencyKey" IS NULL OR j."idempotencyKey" NOT LIKE ${`day-end:${reportId}:%`})`;
    return r[0].s && !core.money(r[0].s).isZero() ? core.money(r[0].s).toFixed(2) : null;
  }

  private async countState(tx: Tx, shiftId: string) {
    const s = await tx.shift.findUniqueOrThrow({ where: { id: shiftId } });
    if (s.countPending || !s.cashCountId) return { status: 'WAITING', label: COUNT_LABEL.WAITING, difference: null as string | null, cashCountId: null as string | null, expected: null as string | null };
    const c = await tx.cashCount.findUnique({ where: { id: s.cashCountId } });
    if (!c) return { status: 'WAITING', label: COUNT_LABEL.WAITING, difference: null, cashCountId: null, expected: null };
    return { status: c.diffStatus, label: COUNT_LABEL[c.diffStatus] ?? c.diffStatus, difference: c.difference.toFixed(2), cashCountId: c.id, expected: c.expected.toFixed(2) };
  }

  /** Tek satırlık merkez listesi: şube, iş günü, nakit, toplam POS, sayım farkı ve ayrı durumlar */
  async listForCenter(tx: Tx, ctx: AuthContext, f: { pending: boolean; branchId?: string }) {
    const since = new Date(Date.now() - 31 * 86400000);
    const rows = await tx.dayEndReport.findMany({ where: { ...(f.branchId ? { branchId: f.branchId } : {}), OR: [{ status: { in: ['SUBMITTED', 'CORRECTION'] } }, { submittedAt: { gte: since } }] }, orderBy: [{ businessDate: 'desc' }, { submittedAt: 'desc' }], take: 300 });
    const visible = rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId));
    const branches = new Map((await tx.branch.findMany({ where: { id: { in: visible.map((r) => r.branchId) } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    const out = [];
    for (const r of visible) {
      const v = await this.salesView(tx, r.id);
      const s = await tx.shift.findUniqueOrThrow({ where: { id: r.shiftId } });
      const count = await this.countState(tx, r.shiftId);
      const remits = await tx.cashRemittance.findMany({ where: { fromAccountId: r.moneyAccountId, declaredDate: r.businessDate, status: { not: 'CANCELLED' } }, select: { status: true } });
      const missing = (r.missingDocs as unknown as MissingDocRow[]).filter((m) => m.followUp === 'OPEN').length;
      const open = r.status !== 'DONE' || s.salesStatus === 'PENDING' || count.status === 'PENDING' || count.status === 'WAITING' || remits.some((x) => x.status === 'PENDING') || missing > 0;
      if (f.pending && !open) continue;
      out.push({
        id: r.id,
        branchId: r.branchId,
        branch: branches.get(r.branchId) ?? '—',
        date: fmtDate(r.businessDate),
        cash: v.totals.cash,
        pos: v.totals.pos,
        other: v.totals.other,
        total: v.totals.total,
        report: { status: r.status, label: REPORT_STATUS_LABEL[r.status], version: r.version },
        sales: { status: s.salesStatus, label: SALES_STATUS_LABEL[s.salesStatus] },
        count: { status: count.status, label: count.label, difference: count.difference },
        remittance: { total: remits.length, pending: remits.filter((x) => x.status === 'PENDING').length, disputed: remits.filter((x) => x.status === 'DISPUTED').length, label: !remits.length ? 'Teslim yok' : remits.some((x) => x.status === 'PENDING') ? 'Teslim teyidi bekliyor' : remits.some((x) => x.status === 'DISPUTED') ? 'Teslimde fark var' : 'Teslim alındı' },
        missingDocs: missing,
        needsAction: open,
      });
    }
    return out;
  }

  /** Ayrıntı: cihazlar, belgeler, masraf, teslim (sayımdan önce/sonra), eksikler, kaynak karşılaştırması, sürüm geçmişi */
  async detailForCenter(tx: Tx, ctx: AuthContext, id: string) {
    const r = await tx.dayEndReport.findUnique({ where: { id } });
    if (!r || !inScope(ctx.scope, r.businessId, r.branchId)) throw new NotFoundException({ message: 'Gün sonu bulunamadı', code: 'NOT_FOUND' });
    const date = fmtDate(r.businessDate)!;
    const v = await this.salesView(tx, id);
    const s = await tx.shift.findUniqueOrThrow({ where: { id: r.shiftId } });
    const pc = await tx.physicalCount.findFirst({ where: { shiftId: s.id, kind: 'CLOSE' }, orderBy: { countedAt: 'desc' } });
    const terms = await tx.posTerminal.findMany({ where: { id: { in: v.lines.map((l) => l.terminalId) } } });
    const accts = new Map((await tx.moneyAccount.findMany({ where: { id: { in: [...terms.map((t) => t.posAccountId), ...terms.map((t) => t.settlementAccountId).filter(Boolean) as string[]] } }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
    const docs = await tx.document.findMany({ where: { shiftId: s.id, removedAt: null }, select: { id: true, docType: true, posTerminalId: true, fileName: true, createdAt: true, note: true, extracted: true }, orderBy: { createdAt: 'asc' } });
    const expenses = await tx.branchExpense.findMany({ where: { branchId: r.branchId, date: r.businessDate, status: { in: ['PENDING', 'APPROVED'] } }, orderBy: { createdAt: 'asc' } });
    const remits = await tx.cashRemittance.findMany({ where: { fromAccountId: r.moneyAccountId, declaredDate: r.businessDate, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'asc' } });
    const userIds = [r.submittedById, s.openedById, ...remits.map((x) => x.createdById), ...expenses.map((e) => e.createdById)];
    const revisions = await tx.dayEndRevision.findMany({ where: { reportId: id }, orderBy: { version: 'asc' } });
    userIds.push(...revisions.map((x) => x.createdById));
    const users = new Map((await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const count = await this.countState(tx, s.id);
    const countedAt = pc?.countedAt ?? s.closedAt;
    const recorded = await this.otherSales(tx, r.branchId, date, id);
    const branch = await tx.branch.findUnique({ where: { id: r.branchId }, select: { name: true } });
    // Karar öncesi ön izleme: satış yazılırsa sayım anındaki beklenen kasa ve tahmini fark (kayıt değildir)
    let preview: null | { expectedAtCount: string; difference: string } = null;
    if (s.salesStatus === 'PENDING' && pc) {
      const exp = core.money(await this.cashOps.expectedAtCountFor(tx, s.id)).plus(v.totals.cash);
      preview = { expectedAtCount: exp.toFixed(2), difference: core.money(pc.counted.toFixed(2)).minus(exp).toFixed(2) };
    }
    return {
      id,
      branch: branch?.name ?? '—',
      branchId: r.branchId,
      businessId: r.businessId,
      date,
      report: { status: r.status, label: REPORT_STATUS_LABEL[r.status], version: r.version, submittedBy: users.get(r.submittedById) ?? '—', submittedAt: r.submittedAt.toISOString(), note: r.note, correctionReason: r.correctionReason },
      sales: { status: s.salesStatus, label: SALES_STATUS_LABEL[s.salesStatus], note: s.salesNote, verify: r.verifyResult },
      totals: { cash: v.totals.cash, pos: v.totals.pos, other: v.totals.other, total: v.totals.total, onlineInPos: v.totals.onlineInPos },
      tracked: { returns: r.returnsTotal?.toFixed(2) ?? null, comps: r.compsTotal?.toFixed(2) ?? null, discounts: r.discountsTotal?.toFixed(2) ?? null },
      terminals: [...v.lines].sort((a, b) => (terms.find((x) => x.id === a.terminalId)?.name ?? '').localeCompare(terms.find((x) => x.id === b.terminalId)?.name ?? '', 'tr') || a.closeRef.localeCompare(b.closeRef)).map((l) => {
        const t = terms.find((x) => x.id === l.terminalId);
        return { terminalId: l.terminalId, name: t?.name ?? '—', bank: t?.bankName ?? null, last4: last4(t?.terminalNo ?? null), closeRef: l.closeRef || null, amount: l.amount?.toFixed(2) ?? null, noActivity: l.noActivity, posAccount: t ? (accts.get(t.posAccountId) ?? '—') : '—', settlementAccount: t?.settlementAccountId ? (accts.get(t.settlementAccountId) ?? null) : null, commissionRate: t?.commissionRate?.toFixed(3) ?? null, document: docs.some((d) => d.docType === 'POS_SLIP' && d.posTerminalId === l.terminalId) };
      }),
      other: v.other.map((o) => ({ ...o, label: core.OTHER_CHANNEL_LABEL[o.channel] })),
      documents: docs.map((d) => ({ id: d.id, docType: d.docType, posTerminalId: d.posTerminalId, fileName: d.fileName, createdAt: d.createdAt.toISOString(), suggestion: zPosSuggestion(d.extracted) })),
      missingDocs: r.missingDocs,
      count: { counted: pc?.counted.toFixed(2) ?? s.closingCount?.toFixed(2) ?? null, countedAt: countedAt?.toISOString() ?? null, by: users.get(s.closedById ?? s.openedById) ?? '—', ...count, preview },
      expenses: expenses.map((e) => ({ id: e.id, amount: e.amount.toFixed(2), description: e.description, paidFrom: e.paidFrom, status: e.status, createdAt: e.createdAt.toISOString(), afterCount: !!countedAt && e.createdAt > countedAt, by: users.get(e.createdById) ?? '—' })),
      remittances: remits.map((x) => ({ id: x.id, declared: x.declaredAmount.toFixed(2), received: x.receivedAmount?.toFixed(2) ?? null, status: x.status, statusLabel: REMITTANCE_STATUS_LABEL[x.status], createdAt: x.createdAt.toISOString(), afterCount: !!countedAt && x.createdAt > countedAt, by: users.get(x.createdById) ?? '—' })),
      sources: { reported: v.totals.total, recordedElsewhere: recorded, compare: core.compareSales(v.totals.total, recorded) },
      revisions: revisions.map((x) => ({ version: x.version, reason: x.reason, by: users.get(x.createdById) ?? '—', at: x.createdAt.toISOString(), snapshot: x.snapshot })),
    };
  }

  /**
   * Merkez satış kararı (tek işlem, satır kilidiyle: çift tıklama ve iki yetkilinin aynı anda onayı tek kayıt üretir).
   * post: nakit satış şube kasasına, her cihazın tutarı kendi bekleyen POS hesabına yazılır (diğer kanallar incelemeye).
   * verify: satış başka kaynaktan (Genresman, merkez) zaten yazılmış; yalnız karşılaştırılır, fark incelemeye düşer.
   * skip: yazmadan kapat (gerekçe zorunlu).
   */
  async decide(ctx: AuthContext, id: string, d: z.infer<typeof DecideDto>) {
    return this.db.tx(ctx, async (tx) => {
      const r = await this.lockReport(tx, ctx, id);
      await tx.$queryRaw`SELECT id FROM shift WHERE id = ${r.shiftId}::uuid FOR UPDATE`;
      const s = await tx.shift.findUniqueOrThrow({ where: { id: r.shiftId } });
      if (s.salesStatus !== 'PENDING') throw new DomainError(`Bu gün sonu zaten sonuçlandı (${SALES_STATUS_LABEL[s.salesStatus]})`, 'DAY_NOT_PENDING', 409);
      if (r.status === 'CORRECTION') throw new DomainError('Şubeden düzeltme bekleniyor; yeni bildirim gelince karar verin', 'IN_CORRECTION', 409);
      const date = fmtDate(r.businessDate)!;
      const v = await this.salesView(tx, id);
      const recorded = await this.otherSales(tx, r.branchId, date, id);
      const journals: { cash: string | null; pos: { terminalId: string; journalId: string }[]; channels: { channel: string; accountId: string; journalId: string }[] } = { cash: null, pos: [], channels: [] };
      let verify: ReturnType<typeof core.compareSales> | null = null;
      const branch = await tx.branch.findUnique({ where: { id: r.branchId }, select: { name: true } });
      if (d.action === 'post') {
        if (recorded) throw new DomainError(`Bu şube ve gün için defterde zaten ${core.formatTRY(recorded)} satış var. Aynı satışsa "Başka kaynaktan girildi, karşılaştır" seçin.`, 'SALES_EXIST', 409, { recorded });
        if (d.activityId && !(await tx.activity.findUnique({ where: { id: d.activityId } }))) throw new DomainError('Faaliyeti listeden seçin', 'INVALID_REFERENCE');
        const base = { businessId: r.businessId, branchId: r.branchId, activityId: d.activityId ?? null, date };
        if (core.money(v.totals.cash).gt(0)) journals.cash = (await this.entries.createEntry(tx, ctx, { ...base, type: 'CASH_SALE', idempotencyKey: `day-end:${id}:cash`, amount: v.totals.cash, accountId: r.moneyAccountId, memo: 'Şube gün sonu: nakit satış' } as Entry)).id;
        for (const t of v.totals.byTerminal) {
          if (t.noActivity || !core.money(t.amount).gt(0)) continue;
          const term = await tx.posTerminal.findUniqueOrThrow({ where: { id: t.terminalId } });
          const acc = await tx.moneyAccount.findUnique({ where: { id: term.posAccountId } });
          if (!acc || acc.kind !== 'POS_PENDING' || acc.businessId !== r.businessId) throw new DomainError(`${term.name} cihazının bekleyen POS hesabı bu işletmeye ait değil. Şube ayarlarından cihazı düzeltin.`, 'POS_ACCOUNT_INVALID');
          const j = await this.entries.createEntry(tx, ctx, { ...base, type: 'CARD_SALE', idempotencyKey: `day-end:${id}:pos:${t.terminalId}`, amount: t.amount, accountId: term.posAccountId, memo: `Şube gün sonu: ${term.name}${term.terminalNo ? ` (…${last4(term.terminalNo)})` : ''}` } as Entry);
          journals.pos.push({ terminalId: t.terminalId, journalId: j.id });
        }
        // F3: yemek kartı ve online satış, tanımlı bekleyen tahsilat hesabı varsa satış günü gelir + alacak olarak yazılır
        // (banka girişiyle kapanır, komisyon bir kez gider olur). Hesap yoksa veya havale/veresiye ise incelemeye düşer.
        const rest: { channel: core.OtherChannel; amount: string }[] = [];
        for (const ch of ['MEAL_CARD', 'ONLINE', 'TRANSFER', 'CREDIT'] as const) {
          const amt = core.sum(v.other.filter((o) => o.channel === ch && !(ch === 'ONLINE' && o.includedInPos)).map((o) => o.amount));
          if (!amt.gt(0)) continue;
          const acc = ch === 'MEAL_CARD' || ch === 'ONLINE' ? await channelAccount(tx, r.businessId, r.branchId, ch) : null;
          if (!acc) { rest.push({ channel: ch, amount: amt.toFixed(2) }); continue; }
          const j = await this.entries.createEntry(tx, ctx, { ...base, type: 'CARD_SALE', idempotencyKey: `day-end:${id}:channel:${ch}`, amount: amt.toFixed(2), accountId: acc.id, memo: `Şube gün sonu: ${core.OTHER_CHANNEL_LABEL[ch]} (${acc.name})` } as Entry);
          journals.channels.push({ channel: ch, accountId: acc.id, journalId: j.id });
        }
        if (rest.length) {
          await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: r.businessId, branchId: r.branchId, kind: 'DAY_END_OTHER_CHANNELS', title: `${branch?.name ?? 'Şube'} ${date}: diğer kanallar (${rest.map((o) => core.OTHER_CHANNEL_LABEL[o.channel]).join(', ')}) ayrıca işlenmeli`, amount: core.sum(rest.map((o) => o.amount)).toFixed(2), refType: 'day_end_report', refId: id } });
        }
      } else if (d.action === 'verify') {
        if (!recorded) throw new DomainError('Bu şube ve gün için defterde başka kaynaktan satış yok. Satışı yazın veya gerekçeyle kapatın.', 'NO_RECORDED_SALES', 409);
        verify = core.compareSales(v.totals.total, recorded);
        if (verify.status === 'DIFFERENT') await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: r.businessId, branchId: r.branchId, kind: 'DAY_END_SOURCE_DIFF', title: `${branch?.name ?? 'Şube'} ${date}: şube bildirimi ile kayıtlı satış farklı (${verify.difference})`, amount: verify.difference, refType: 'day_end_report', refId: id } });
      }
      await tx.shift.update({ where: { id: s.id }, data: { salesStatus: d.action === 'post' ? 'POSTED' : 'SKIPPED', salesDecidedById: ctx.userId, salesDecidedAt: new Date(), salesNote: d.note ?? null } });
      await tx.dayEndReport.update({ where: { id }, data: { status: 'DONE', verifyResult: verify ? ({ ...verify, recorded, reported: v.totals.total } as unknown as Prisma.InputJsonValue) : undefined } });
      const count = await this.cashOps.recordDeferredCount(tx, ctx, s.id);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: `day_end.${d.action}`, entity: 'day_end_report', entityId: id, data: { countRecorded: !!count, verify: verify?.status ?? null } } });
      return { id, salesStatus: d.action === 'post' ? 'POSTED' : 'SKIPPED', journals, verify, count, countWaiting: !count };
    });
  }

  async requestCorrection(ctx: AuthContext, id: string, d: z.infer<typeof CorrectionDto>) {
    return this.db.tx(ctx, async (tx) => {
      const r = await this.lockReport(tx, ctx, id);
      const s = await tx.shift.findUniqueOrThrow({ where: { id: r.shiftId } });
      if (r.status !== 'SUBMITTED' || s.salesStatus !== 'PENDING') throw new DomainError('Yalnız merkez kontrolündeki gün sonu düzeltmeye gönderilebilir', 'NOT_SUBMITTED', 409);
      await tx.dayEndReport.update({ where: { id }, data: { status: 'CORRECTION', correctionReason: d.reason, correctionById: ctx.userId, correctionAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'day_end.correction', entity: 'day_end_report', entityId: id, data: {} } });
      return { id, status: 'CORRECTION' };
    });
  }

  /** Eksik belge takibi gerekçesiz kapanmaz */
  async closeMissingDoc(ctx: AuthContext, id: string, d: z.infer<typeof CloseMissingDto>) {
    return this.db.tx(ctx, async (tx) => {
      const r = await this.lockReport(tx, ctx, id);
      const rows = r.missingDocs as unknown as MissingDocRow[];
      const m = rows.find((x) => x.key === d.key);
      if (!m) throw new NotFoundException({ message: 'Eksik belge kaydı bulunamadı', code: 'NOT_FOUND' });
      if (m.followUp === 'DONE') return { ok: true, repeated: true };
      m.followUp = 'DONE';
      m.closedNote = d.note;
      m.closedById = ctx.userId;
      m.closedAt = new Date().toISOString();
      await tx.dayEndReport.update({ where: { id }, data: { missingDocs: rows as unknown as Prisma.InputJsonValue } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'day_end.missing_doc_closed', entity: 'day_end_report', entityId: id, data: { key: d.key } } });
      return { ok: true, repeated: false };
    });
  }
}

/** Z/POS raporundan okunan öneri (yalnız gösterim; girilen tutarın üzerine yazılmaz) */
export function zPosSuggestion(extracted: unknown): null | { kind: string; fields: Record<string, string | number | null | { rate: number; tax: string }[]>; issues: string[]; device: { status: string; terminalId: string | null; reason: string } | null } {
  const e = extracted as { zpos?: { kind: string; fields: Record<string, { value: string | number | null }>; issues?: string[]; device?: { status: string; terminalId: string | null; reason: string } } } | null;
  if (!e?.zpos) return null;
  return { kind: e.zpos.kind, fields: Object.fromEntries(Object.entries(e.zpos.fields).map(([k, v]) => [k, v?.value ?? null])), issues: e.zpos.issues ?? [], device: e.zpos.device ?? null };
}

/**
 * Paket 09.6: gönderilmiş gün sonunu vardiyanın Z/POS raporlarından okunan tutarlarla karşılaştırır. Raporlar satış
 * üretmez (tek kaynak gün sonu girişidir); fark varsa merkez incelemesine bir kez işaretlenir. Okuma sonradan
 * tamamlanırsa OCR işi de bu kontrolü çağırır. Okunmamış rapor karşılaştırılmaz (sıfır sayılmaz).
 */
export async function checkDayEndSources(tx: Tx, shiftId: string): Promise<core.SourceDiff[]> {
  const r = await tx.dayEndReport.findFirst({ where: { shiftId } });
  if (!r || r.status === 'DONE') return [];
  const lines = await tx.dayEndPosLine.findMany({ where: { reportId: r.id } });
  const docs = await tx.document.findMany({ where: { shiftId, removedAt: null, docType: { in: ['Z_RAPORU', 'POS_SLIP'] } }, select: { docType: true, posTerminalId: true, extracted: true } });
  const terms = await tx.posTerminal.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.terminalId))] } }, select: { id: true, name: true } });
  const totals = core.dayEndTotals({ cashSales: r.cashSales?.toFixed(2) ?? '0', pos: lines.map((l) => ({ terminalId: l.terminalId, closeRef: l.closeRef, amount: l.amount?.toFixed(2) ?? null, noActivity: l.noActivity })), other: (r.otherLines as unknown as { channel: core.OtherChannel; amount: string; includedInPos?: boolean }[]) ?? [] });
  const sug = (d: { extracted: unknown }) => zPosSuggestion(d.extracted);
  const zDoc = docs.map((d) => ({ d, s: sug(d) })).find((x) => x.d.docType === 'Z_RAPORU' && x.s);
  const diffs = core.compareDayEndSources({
    cashSales: totals.cash,
    totalSales: totals.total,
    pos: totals.byTerminal.filter((t) => !t.noActivity).map((t) => ({ terminalId: t.terminalId, name: terms.find((x) => x.id === t.terminalId)?.name ?? 'POS', entered: t.amount })),
    zRead: zDoc ? { net: (zDoc.s!.fields.net as string | null) ?? null, cash: (zDoc.s!.fields.cash as string | null) ?? null } : null,
    posReads: docs.filter((d) => d.docType === 'POS_SLIP' && d.posTerminalId && d.extracted && (d.extracted as { zpos?: unknown }).zpos).map((d) => ({ terminalId: d.posTerminalId!, net: (sug(d)?.fields.net as string | null) ?? null })),
  });
  if (diffs.length) {
    const open = await tx.reviewItem.findFirst({ where: { kind: 'DAY_END_SOURCE_DIFF', refType: 'day_end_report', refId: r.id, status: 'OPEN' } });
    const title = `Gün sonu ile rapor farkı: ${diffs.map((x) => `${x.label} (girilen ${x.entered}, okunan ${x.read})`).join('; ')}`.slice(0, 300);
    const amount = diffs.reduce((m, x) => (Math.abs(Number(x.diff)) > Math.abs(Number(m)) ? x.diff : m), '0');
    if (open) await tx.reviewItem.update({ where: { id: open.id }, data: { title, amount } });
    else await tx.reviewItem.create({ data: { tenantId: r.tenantId, businessId: r.businessId, branchId: r.branchId, kind: 'DAY_END_SOURCE_DIFF', title, amount, refType: 'day_end_report', refId: r.id } });
  }
  return diffs;
}

/** Paket 09.6: belgenin okuma durumu (okunuyor / okundu / okunamadı / okuma yok); ekran öneriyi beklerken kullanır */
async function withReading<T extends { id: string; suggestion?: unknown }>(tx: Tx, docs: T[]): Promise<(T & { reading: 'PENDING' | 'DONE' | 'FAILED' | 'NONE' })[]> {
  if (!docs.length) return [];
  const jobs = await tx.ocrJob.findMany({ where: { documentId: { in: docs.map((d) => d.id) } }, select: { documentId: true, status: true }, orderBy: { createdAt: 'desc' } });
  // Okuma, belge satırı okunduktan hemen sonra bitmiş olabilir: öneri boş ama okuma bitti görünüyorsa belge yeniden
  // okunur; artık sonuç varsa "okunuyor" denir ve ekran bir sonraki yoklamada öneriyi alır (boş öneri kalıcı sanılmaz).
  const doneIds = docs.filter((d) => d.suggestion == null && jobs.find((x) => x.documentId === d.id)?.status === 'DONE').map((d) => d.id);
  const late = new Set(doneIds.length ? (await tx.document.findMany({ where: { id: { in: doneIds }, NOT: { extracted: { equals: Prisma.DbNull } } }, select: { id: true } })).map((x) => x.id) : []);
  return docs.map((d) => {
    const j = jobs.find((x) => x.documentId === d.id);
    const reading = !j ? 'NONE' : late.has(d.id) ? 'PENDING' : j.status === 'DONE' ? 'DONE' : j.status === 'QUEUED' || j.status === 'RUNNING' ? 'PENDING' : 'FAILED';
    return { ...d, reading };
  });
}
