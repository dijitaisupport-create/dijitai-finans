import { Injectable, NotFoundException } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { TransactionsController } from '../transactions/transactions.controller';
import { expectedCash, recordCashCount } from '../reconciliation/reconciliation.controller';
import { BranchCtx } from './common';

export const SALES_STATUS_LABEL: Record<string, string> = { NONE: 'Bildirilmedi', PENDING: 'Merkez onayı bekliyor', POSTED: 'Deftere yazıldı', SKIPPED: 'Satış başka kaynaktan girildi' };
export const REMITTANCE_STATUS_LABEL: Record<string, string> = { PENDING: 'Merkez teslim almadı', RECEIVED: 'Merkez teslim aldı', DISPUTED: 'Teslim alındı, tutar farklı', CANCELLED: 'Geri alındı' };

type Entry = Parameters<TransactionsController['createEntry']>[2];

/**
 * Şube gün sonu satış bildirimi ve merkeze nakit teslimi (Paket 05).
 *
 * Gün sonunda personel Z raporu ve kart toplamını girer; satış merkez onayına kadar deftere yazılmaz. Kasa sayımı
 * da onaya kadar bekletilir: satışlar yazılmadan sayım yapılırsa günün nakit satışı sahte "sayım farkı" olarak
 * deftere geçer. Aynı nedenle merkezin henüz teslim almadığı nakit gönderimi olan günün sayımı da bekler.
 *
 * Merkeze nakit teslimi aynı işletme içinde kasa → kasa/banka transferidir: gelir veya gider oluşturmaz. Merkez
 * sayıp aldığı tutarla onaylar; fark incelemeye düşer ve şube kasasında kalan fark sonraki sayımda görünür.
 */
@Injectable()
export class BranchCashService {
  private readonly entries: TransactionsController;

  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {
    this.entries = new TransactionsController(db, ledger);
  }

  /** Kapanış sayımının anı (değiştirilemez fiziksel sayım; yoksa vardiya kapanışı) */
  private async countedAt(tx: Tx, shift: { id?: string; closedAt?: Date | null }) {
    if (!shift.id) return null;
    const pc = await tx.physicalCount.findFirst({ where: { shiftId: shift.id, kind: 'CLOSE' }, orderBy: { countedAt: 'desc' }, select: { countedAt: true } });
    return pc?.countedAt ?? shift.closedAt ?? null;
  }

  /**
   * Günün sayımı kaydedilebilir mi: satış kararı verilmiş ve SAYIMDAN ÖNCE bildirilmiş, teslim alınmamış nakit gönderimi
   * yok. Sayımdan sonra bildirilen gönderim sayımı etkilemez (beklemez; sayım anındaki beklenene katılmaz).
   */
  async countBlockers(tx: Tx, shift: { id?: string; moneyAccountId: string; businessDate: Date; salesStatus: string; closedAt?: Date | null }) {
    const at = await this.countedAt(tx, shift);
    const pendingRemit = await tx.cashRemittance.count({ where: { fromAccountId: shift.moneyAccountId, declaredDate: shift.businessDate, status: 'PENDING', ...(at ? { createdAt: { lte: at } } : {}) } });
    // Paket 08: sayımdan önce kasadan ödenip henüz merkez kararı verilmemiş masraf da sayımı bekletir (yoksa sahte açık
    // oluşur). Yalnız Paket 08 gün sonu bildirimiyle kapanan günlerde; eski akış değişmez.
    const branchId = shift.id ? (await tx.dayEndReport.findFirst({ where: { shiftId: shift.id }, select: { branchId: true } }))?.branchId : null;
    const pendingExpense = branchId && at ? await tx.branchExpense.count({ where: { branchId, date: shift.businessDate, paidFrom: 'CASH', status: 'PENDING', createdAt: { lte: at } } }) : 0;
    return { salesPending: shift.salesStatus === 'PENDING', pendingRemit, pendingExpense };
  }

  /**
   * Sayım anında beklenen kasa: iş günü sonu defter bakiyesi − sayımdan SONRA deftere yazılmış nakit hareketleri
   * (merkeze teslim, şube kasası masrafı) geri alınarak. Böylece teslim kaydı sonradan gelse de sahte fark oluşmaz.
   * includePendingBeforeCount: karar öncesi ön izlemede, sayımdan önce bildirilen ama henüz teslim alınmamış gönderimler düşülür.
   */
  async expectedAtCountFor(tx: Tx, shiftId: string, opts: { includePendingBeforeCount?: boolean } = { includePendingBeforeCount: true }) {
    const s = await tx.shift.findUniqueOrThrow({ where: { id: shiftId } });
    const date = fmtDate(s.businessDate)!;
    const at = await this.countedAt(tx, s);
    const end = await expectedCash(tx, s.moneyAccountId, date);
    if (!at) return end;
    const after: core.CashMoveAfterCount[] = [];
    const remits = await tx.cashRemittance.findMany({ where: { fromAccountId: s.moneyAccountId, declaredDate: s.businessDate, status: { in: ['RECEIVED', 'DISPUTED', ...(opts.includePendingBeforeCount ? ['PENDING'] : [])] } } });
    for (const r of remits) {
      if (r.status === 'PENDING') {
        // Henüz deftere yazılmadı: sayımdan önce bildirildiyse kasadan çıkmış sayılır (ön izleme)
        if (r.createdAt <= at) after.push({ direction: 'IN', amount: r.declaredAmount.toFixed(2) });
        continue;
      }
      if (r.createdAt > at && r.transferId && r.receivedAmount) after.push({ direction: 'OUT', amount: r.receivedAmount.toFixed(2) });
    }
    const exps = await tx.branchExpense.findMany({ where: { branchId: s.branchId, date: s.businessDate, status: 'APPROVED', paidFrom: 'CASH', createdAt: { gt: at }, journalId: { not: null } } });
    for (const e of exps) after.push({ direction: 'OUT', amount: e.amount.toFixed(2) });
    return core.expectedAtCount(end, after);
  }

  /** Bir şube ve iş günü için bekletilen sayımları yeniden dener (masraf kararı, teslim teyidi sonrası) */
  async settleCountsFor(tx: Tx, ctx: AuthContext, branchId: string, date: Date) {
    const shifts = await tx.shift.findMany({ where: { branchId, businessDate: date, countPending: true }, select: { id: true } });
    for (const s of shifts) await this.recordDeferredCount(tx, ctx, s.id);
  }

  /** Bekletilen gün sonu sayımını, engel kalmadıysa sayım anındaki beklenene göre kaydeder */
  async recordDeferredCount(tx: Tx, ctx: AuthContext, shiftId: string) {
    const s = await tx.shift.findUnique({ where: { id: shiftId } });
    if (!s || !s.countPending || s.closingCount === null) return null;
    const bl = await this.countBlockers(tx, s);
    if (bl.salesPending || bl.pendingRemit || bl.pendingExpense) return null;
    const date = fmtDate(s.businessDate)!;
    const existing = await tx.cashCount.findFirst({ where: { moneyAccountId: s.moneyAccountId, date: s.businessDate } });
    // Kapanışta yazılan değiştirilemez fiziksel sayım esas alınır (vardiya satırındaki değer değil)
    const pc = await tx.physicalCount.findFirst({ where: { shiftId: s.id, kind: 'CLOSE' }, orderBy: { countedAt: 'desc' } });
    const counted = pc ? pc.counted.toFixed(2) : s.closingCount.toFixed(2);
    const expected = await this.expectedAtCountFor(tx, s.id, { includePendingBeforeCount: false });
    const id = existing ? existing.id : (await recordCashCount(tx, { ...ctx, permissions: [...ctx.permissions, 'informal_cash'] }, this.ledger, s.moneyAccountId, date, counted, { ...(pc ? { physicalCountId: pc.id } : {}), expected })).id;
    const cc = await tx.cashCount.findUnique({ where: { id } });
    await tx.shift.update({ where: { id: s.id }, data: { countPending: false, cashCountId: id, closingExpected: cc?.expected ?? s.closingExpected } });
    return { id, difference: cc?.difference.toFixed(2) ?? null, recordedBefore: !!existing };
  }

  // ------------------------------------------------------------ gün sonu satışları (merkez)

  private async lockShift(tx: Tx, ctx: AuthContext, id: string) {
    await tx.$queryRaw`SELECT id FROM shift WHERE id = ${id}::uuid FOR UPDATE`;
    const s = await tx.shift.findUnique({ where: { id } });
    if (!s || !inScope(ctx.scope, s.businessId, s.branchId)) throw new NotFoundException({ message: 'Gün sonu bulunamadı', code: 'NOT_FOUND' });
    return s;
  }

  /** Bu şube ve gün için defterde zaten satış var mı (ör. merkez veya Genresman aktarımı girdi) */
  private async existingSales(tx: Tx, branchId: string, date: string) {
    const r = await tx.$queryRaw<{ s: string | null }[]>`SELECT SUM(-amount)::text s FROM journal_line WHERE kind = 'REVENUE' AND "branchId" = ${branchId}::uuid AND date = ${date}::date`;
    return r[0].s && !core.money(r[0].s).isZero() ? core.money(r[0].s).toFixed(2) : null;
  }

  private async posAccount(tx: Tx, businessId: string, branchId: string) {
    const list = await tx.moneyAccount.findMany({ where: { kind: 'POS_PENDING', businessId, active: true, OR: [{ branchId }, { branchId: null }] }, orderBy: { name: 'asc' } });
    return list.find((a) => a.branchId === branchId) ?? (list.length === 1 ? list[0] : null);
  }

  /** Önerilen faaliyet: şubenin son 90 günde en çok gelir yazılan faaliyeti (yoksa öneri yok) */
  private async suggestedActivity(tx: Tx, branchId: string, date: string) {
    const r = await tx.$queryRaw<{ activityId: string }[]>`
      SELECT "activityId" FROM journal_line WHERE kind = 'REVENUE' AND "branchId" = ${branchId}::uuid AND "activityId" IS NOT NULL
        AND date BETWEEN (${date}::date - 90) AND ${date}::date GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1`;
    return r[0]?.activityId ?? null;
  }

  async listDayReports(tx: Tx, ctx: AuthContext, status: 'PENDING' | 'DONE') {
    const rows = await tx.shift.findMany({
      where: status === 'PENDING' ? { salesStatus: 'PENDING' } : { salesStatus: { in: ['POSTED', 'SKIPPED'] }, salesDecidedAt: { gte: new Date(Date.now() - 14 * 86400000) } },
      orderBy: [{ businessDate: 'desc' }, { closedAt: 'desc' }],
      take: 100,
    });
    // Paket 08 bildirimi olan günler ayrı listede (cihaz bazında); burada yalnız eski biçim gün sonları
    const withReport = new Set((await tx.dayEndReport.findMany({ where: { shiftId: { in: rows.map((s) => s.id) } }, select: { shiftId: true } })).map((r) => r.shiftId));
    const visible = rows.filter((s) => inScope(ctx.scope, s.businessId, s.branchId) && !withReport.has(s.id));
    const users = new Map((await tx.user.findMany({ where: { id: { in: visible.flatMap((s) => [s.closedById, s.salesDecidedById].filter(Boolean) as string[]) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const branches = new Map((await tx.branch.findMany({ where: { id: { in: visible.map((s) => s.branchId) } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    const out = [];
    for (const s of visible) {
      const date = fmtDate(s.businessDate)!;
      const z = s.zReportTotal?.toFixed(2) ?? null;
      const card = s.cardTotal?.toFixed(2) ?? '0.00';
      const cash = z ? core.money(z).minus(card).toFixed(2) : null;
      let preview: null | { expectedAfter: string; difference: string } = null;
      if (s.salesStatus === 'PENDING' && s.closingCount && cash) {
        // Satış yazılınca beklenen kasa ve tahmini sayım farkı (karar vermeye yardım; kayıt değildir)
        const bal = await expectedCash(tx, s.moneyAccountId, date);
        const remit = await tx.cashRemittance.aggregate({ where: { fromAccountId: s.moneyAccountId, declaredDate: s.businessDate, status: 'PENDING' }, _sum: { declaredAmount: true } });
        const expectedAfter = core.money(bal).plus(cash).minus(remit._sum.declaredAmount?.toFixed(2) ?? '0').toFixed(2);
        preview = { expectedAfter, difference: core.money(s.closingCount.toFixed(2)).minus(expectedAfter).toFixed(2) };
      }
      const pos = s.salesStatus === 'PENDING' && !core.money(card).isZero() ? await this.posAccount(tx, s.businessId, s.branchId) : null;
      const bl = await this.countBlockers(tx, s);
      out.push({
        id: s.id,
        businessId: s.businessId,
        branchId: s.branchId,
        branch: branches.get(s.branchId) ?? '—',
        date,
        closedBy: s.closedById ? (users.get(s.closedById) ?? '—') : '—',
        closedAt: s.closedAt?.toISOString() ?? null,
        zReportTotal: z,
        cardTotal: card,
        cashSales: cash,
        counted: s.closingCount?.toFixed(2) ?? null,
        preview,
        existingSales: s.salesStatus === 'PENDING' ? await this.existingSales(tx, s.branchId, date) : null,
        posAccount: pos ? { id: pos.id, name: pos.name } : null,
        suggestedActivityId: s.salesStatus === 'PENDING' ? await this.suggestedActivity(tx, s.branchId, date) : null,
        countPending: s.countPending,
        waitingRemittances: bl.pendingRemit,
        status: s.salesStatus,
        statusLabel: SALES_STATUS_LABEL[s.salesStatus],
        decidedBy: s.salesDecidedById ? (users.get(s.salesDecidedById) ?? '—') : null,
        decidedAt: s.salesDecidedAt?.toISOString() ?? null,
        note: s.salesNote,
      });
    }
    return out;
  }

  async decideDay(ctx: AuthContext, id: string, d: { action: 'post' | 'skip'; activityId?: string | null; zReportTotal?: string; cardTotal?: string; allowExisting?: boolean; note?: string }) {
    return this.db.tx(ctx, async (tx) => {
      const s = await this.lockShift(tx, ctx, id);
      if (await tx.dayEndReport.findFirst({ where: { shiftId: id }, select: { id: true } })) throw new DomainError('Bu gün sonu cihaz bazında bildirildi; kararı gün sonu ayrıntısından verin', 'USE_DAY_END_REPORT', 409);
      if (s.salesStatus !== 'PENDING') throw new DomainError(`Bu gün sonu zaten sonuçlandı (${SALES_STATUS_LABEL[s.salesStatus]})`, 'DAY_NOT_PENDING', 409);
      const date = fmtDate(s.businessDate)!;
      const z = core.money(d.zReportTotal ?? s.zReportTotal!.toFixed(2));
      const card = core.money(d.cardTotal ?? s.cardTotal?.toFixed(2) ?? '0');
      if (card.gt(z)) throw new DomainError('Kartlı satış Z raporu toplamından büyük olamaz', 'CARD_GT_Z');
      const cash = z.minus(card);
      const posted: { cash: string | null; card: string | null } = { cash: null, card: null };
      if (d.action === 'post') {
        const existing = await this.existingSales(tx, s.branchId, date);
        if (existing && !d.allowExisting) throw new DomainError(`Bu şube ve gün için defterde zaten ${core.formatTRY(existing)} satış var. Satışlar başka kaynaktan girildiyse "Satışı yazmadan sayımı kaydet" seçin; ayrı bir satışsa açıkça onaylayın.`, 'SALES_EXIST', 409);
        if (d.activityId) {
          const a = await tx.activity.findUnique({ where: { id: d.activityId } });
          if (!a) throw new DomainError('Faaliyeti listeden seçin', 'INVALID_REFERENCE');
        }
        const base = { businessId: s.businessId, branchId: s.branchId, activityId: d.activityId ?? null, date, memo: 'Şube gün sonu (Z raporu)' };
        if (cash.gt(0)) {
          const r = await this.entries.createEntry(tx, ctx, { ...base, type: 'CASH_SALE', idempotencyKey: `shift-sales:${s.id}:cash`, amount: cash.toFixed(2), accountId: s.moneyAccountId } as Entry);
          posted.cash = r.id;
        }
        if (card.gt(0)) {
          const pos = await this.posAccount(tx, s.businessId, s.branchId);
          if (!pos) throw new DomainError('Kartlı satış için şubenin bekleyen POS hesabı tanımlı değil. Banka ve kasa sayfasından POS hesabı açın.', 'POS_ACCOUNT_MISSING');
          const r = await this.entries.createEntry(tx, ctx, { ...base, type: 'CARD_SALE', idempotencyKey: `shift-sales:${s.id}:card`, amount: card.toFixed(2), accountId: pos.id } as Entry);
          posted.card = r.id;
        }
      }
      await tx.shift.update({
        where: { id },
        data: { salesStatus: d.action === 'post' ? 'POSTED' : 'SKIPPED', salesDecidedById: ctx.userId, salesDecidedAt: new Date(), salesNote: d.note ?? null, zReportTotal: z.toFixed(2), cardTotal: card.toFixed(2) },
      });
      const count = await this.recordDeferredCount(tx, ctx, id);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: `branch_day.${d.action}`, entity: 'shift', entityId: id, data: { corrected: [d.zReportTotal !== undefined && d.zReportTotal !== s.zReportTotal?.toFixed(2) ? 'zReportTotal' : '', d.cardTotal !== undefined && d.cardTotal !== (s.cardTotal?.toFixed(2) ?? '0.00') ? 'cardTotal' : ''].filter(Boolean), countRecorded: !!count } } });
      return { id, status: d.action === 'post' ? 'POSTED' : 'SKIPPED', cashSale: cash.toFixed(2), cardSale: card.toFixed(2), journals: posted, count, countWaiting: !count && s.countPending };
    });
  }

  // ------------------------------------------------------------ merkeze nakit teslimi

  /** Personel: açık vardiyasındaki kasadan merkeze nakit gönderir (tutar bildirimi; para hareketi merkez teslim alınca yazılır) */
  async declare(tx: Tx, ctx: AuthContext, b: BranchCtx, shift: { id: string; moneyAccountId: string; businessDate: Date }, d: { idempotencyKey: string; amount: string; carrier?: string; note?: string }) {
    const same = await tx.cashRemittance.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: d.idempotencyKey } } });
    if (same) {
      if (same.createdById !== ctx.userId) throw new DomainError('İstek anahtarı çakıştı; sayfayı yenileyip tekrar deneyin', 'IDEMPOTENCY_CONFLICT', 409);
      return { id: same.id, status: same.status, repeated: true };
    }
    const r = await tx.cashRemittance.create({
      data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, fromAccountId: shift.moneyAccountId, shiftId: shift.id, idempotencyKey: d.idempotencyKey, declaredAmount: core.money(d.amount).toFixed(2), declaredDate: shift.businessDate, carrier: d.carrier ?? null, note: d.note ?? null, createdById: ctx.userId },
    });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'cash_remittance.declare', entity: 'cash_remittance', entityId: r.id, data: {} } });
    return { id: r.id, status: r.status, repeated: false };
  }

  async cancelDeclared(tx: Tx, ctx: AuthContext, b: BranchCtx, id: string) {
    await tx.$queryRaw`SELECT id FROM cash_remittance WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.cashRemittance.findUnique({ where: { id } });
    if (!r || r.branchId !== b.branchId || r.createdById !== ctx.userId) throw new NotFoundException({ message: 'Nakit gönderimi bulunamadı', code: 'NOT_FOUND' });
    if (r.status !== 'PENDING') throw new DomainError('Merkez teslim aldığı için geri alınamaz', 'REMITTANCE_DONE', 409);
    const open = r.shiftId ? await tx.shift.findUnique({ where: { id: r.shiftId } }) : null;
    if (!open || open.status !== 'OPEN' || open.openedById !== ctx.userId) throw new DomainError('Vardiya kapandıktan sonra gönderim geri alınamaz; merkeze bildirin', 'SHIFT_CLOSED', 409);
    await tx.cashRemittance.update({ where: { id }, data: { status: 'CANCELLED', decidedAt: new Date() } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'cash_remittance.cancel', entity: 'cash_remittance', entityId: id, data: {} } });
    return { ok: true };
  }

  async listForStaff(tx: Tx, userId: string, branchId: string) {
    const rows = await tx.cashRemittance.findMany({ where: { branchId, createdById: userId, createdAt: { gte: new Date(Date.now() - 7 * 86400000) } }, orderBy: { createdAt: 'desc' }, take: 20 });
    // Personel kör sayım ilkesi: merkezin saydığı tutar gösterilmez, yalnız durum
    return rows.map((r) => ({ id: r.id, amount: r.declaredAmount.toFixed(2), createdAt: r.createdAt.toISOString(), carrier: r.carrier, status: r.status, statusLabel: REMITTANCE_STATUS_LABEL[r.status], canCancel: r.status === 'PENDING' }));
  }

  async listForCenter(tx: Tx, ctx: AuthContext) {
    const rows = await tx.cashRemittance.findMany({ where: { OR: [{ status: 'PENDING' }, { decidedAt: { gte: new Date(Date.now() - 14 * 86400000) } }] }, orderBy: { createdAt: 'desc' }, take: 200 });
    const visible = rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId));
    const users = new Map((await tx.user.findMany({ where: { id: { in: visible.flatMap((r) => [r.createdById, r.decidedById].filter(Boolean) as string[]) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const branches = new Map((await tx.branch.findMany({ where: { id: { in: visible.map((r) => r.branchId) } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    const accts = new Map((await tx.moneyAccount.findMany({ where: { id: { in: visible.flatMap((r) => [r.fromAccountId, r.toAccountId].filter(Boolean) as string[]) } }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
    return visible.map((r) => ({
      id: r.id,
      businessId: r.businessId,
      branchId: r.branchId,
      branch: branches.get(r.branchId) ?? '—',
      date: fmtDate(r.declaredDate),
      createdAt: r.createdAt.toISOString(),
      createdBy: users.get(r.createdById) ?? '—',
      carrier: r.carrier,
      note: r.note,
      declared: r.declaredAmount.toFixed(2),
      from: accts.get(r.fromAccountId) ?? '—',
      status: r.status,
      statusLabel: REMITTANCE_STATUS_LABEL[r.status],
      to: r.toAccountId ? (accts.get(r.toAccountId) ?? '—') : null,
      received: r.receivedAmount?.toFixed(2) ?? null,
      difference: r.difference?.toFixed(2) ?? null,
      decidedBy: r.decidedById ? (users.get(r.decidedById) ?? '—') : null,
    }));
  }

  /** Merkez: gönderilen nakdi sayıp hesabına alır. Aynı işletme içi transfer (gelir/gider değil). */
  async receive(ctx: AuthContext, id: string, d: { toAccountId: string; counted: string; note?: string }) {
    return this.db.tx(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM cash_remittance WHERE id = ${id}::uuid FOR UPDATE`;
      const r = await tx.cashRemittance.findUnique({ where: { id } });
      if (!r || !inScope(ctx.scope, r.businessId, r.branchId)) throw new NotFoundException({ message: 'Nakit gönderimi bulunamadı', code: 'NOT_FOUND' });
      if (r.status !== 'PENDING') throw new DomainError('Bu gönderim zaten sonuçlandı', 'REMITTANCE_DONE', 409);
      const [from, to] = await Promise.all([tx.moneyAccount.findUnique({ where: { id: r.fromAccountId } }), tx.moneyAccount.findUnique({ where: { id: d.toAccountId } })]);
      if (!from || !to || !to.active) throw new DomainError('Hesabı listeden seçin', 'INVALID_REFERENCE');
      if (to.id === from.id) throw new DomainError('Gönderen şube kasası teslim alan hesap olamaz', 'SAME_ACCOUNT');
      if (to.kind !== 'CASH' && to.kind !== 'BANK') throw new DomainError('Teslim alan hesap kasa veya banka olmalı', 'ACCOUNT_KIND');
      if (to.businessId !== r.businessId) throw new DomainError('Nakit aynı işletmenin hesabına alınır; başka işletmeye aktarım grup içi işlem olarak ayrıca girilir', 'CROSS_BUSINESS');
      if (!inScope(ctx.scope, to.businessId, to.branchId)) throw new DomainError(`${to.name} hesabı kapsamınız dışında`, 'OUT_OF_SCOPE', 403);
      if (from.currency !== to.currency) throw new DomainError('Farklı para birimleri arasında doğrulanmış kur olmadan aktarım yapılamaz', 'CURRENCY');
      const received = core.money(d.counted);
      const difference = received.minus(r.declaredAmount.toFixed(2));
      const date = fmtDate(r.declaredDate)!;
      let transferId: string | null = null;
      if (received.gt(0)) {
        const t = await tx.transfer.create({
          data: { tenantId: ctx.tenantId, kind: 'INTERNAL', fromAccountId: from.id, toAccountId: to.id, fromBusinessId: r.businessId, toBusinessId: r.businessId, amount: received.toFixed(2), date: dateOf(date), purpose: 'Şubeden merkeze nakit teslimi', verificationStatus: 'VERIFIED', createdById: ctx.userId },
        });
        const draft = core.internalTransfer({ businessId: r.businessId, date, from: { key: from.id, kind: 'CASH' }, to: { key: to.id, kind: to.kind as 'CASH' | 'BANK' }, amount: received.toFixed(2), branchId: from.branchId, toBranchId: to.branchId });
        await this.ledger.post(tx, ctx, draft, { idempotencyKey: `remittance:${r.id}`, memo: 'Şubeden merkeze nakit teslimi', transferId: t.id });
        transferId = t.id;
      }
      const same = difference.isZero();
      await tx.cashRemittance.update({ where: { id }, data: { status: same ? 'RECEIVED' : 'DISPUTED', toAccountId: to.id, receivedAmount: received.toFixed(2), difference: difference.toFixed(2), transferId, decidedById: ctx.userId, decidedAt: new Date(), responseNote: d.note ?? null } });
      if (!same) {
        const br = await tx.branch.findUnique({ where: { id: r.branchId }, select: { name: true } });
        await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: r.businessId, branchId: r.branchId, kind: 'CASH_REMITTANCE_DIFF', title: `${br?.name ?? 'Şube'}: merkeze gönderilen nakitte fark ${difference.toFixed(2)}`, amount: difference.toFixed(2), refType: 'cash_remittance', refId: id } });
      }
      // Bu güne ait bekletilen sayım varsa (ve satış kararı verildiyse) artık kaydedilir
      const shifts = await tx.shift.findMany({ where: { moneyAccountId: from.id, businessDate: r.declaredDate, countPending: true }, select: { id: true } });
      let count = null;
      for (const s of shifts) count = (await this.recordDeferredCount(tx, ctx, s.id)) ?? count;
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'cash_remittance.receive', entity: 'cash_remittance', entityId: id, data: { matched: same } } });
      return { id, status: same ? 'RECEIVED' : 'DISPUTED', difference: difference.toFixed(2), transferId, count };
    });
  }
}
