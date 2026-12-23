import { Body, Controller, Get, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, canSeeBusiness, canSeeInformal, inScope, scopeFilter } from '../auth/context';
import { loanPlans } from '../loans/loans.controller';
import { leaseAccruals } from '../leases/leases.controller';
import { LedgerService } from '../ledger/ledger.service';
import { accountBalance, posOpenDays } from '../accounts/accounts.controller';

const CountDto = z.object({
  accountId: uuid,
  date: isoDate,
  counted: z.union([z.string(), z.number()]).transform((v) => String(v)).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Sayım tutarı geçersiz'),
});

/**
 * Onay bekleyen sayım farkları defterde yoktur. Sonraki sayımın beklenen tutarı, aynı fark ikinci kez
 * görünmesin diye defter bakiyesine bu farklar eklenerek bulunur.
 */
export async function pendingCountDiff(tx: Tx, accountId: string, beforeDate: string) {
  const r = await tx.$queryRaw<{ s: string | null }[]>`
    SELECT sum(difference)::text s FROM cash_count WHERE "moneyAccountId" = ${accountId}::uuid AND "diffStatus" = 'PENDING' AND date < ${beforeDate}::date`;
  return core.money(r[0]?.s ?? '0');
}

/** Kasada beklenen nakit: gün sonu defter bakiyesi + o günden önceki onay bekleyen sayım farkları */
export async function expectedCash(tx: Tx, accountId: string, date: string) {
  return core.money(await accountBalance(tx, accountId, date)).plus(await pendingCountDiff(tx, accountId, date)).toFixed(2);
}

/** Fiziksel sayım kaydı: sayıldığı anda yazılır; veritabanı değiştirilmesine ve silinmesine izin vermez */
export async function recordPhysicalCount(tx: Tx, ctx: AuthContext, p: { moneyAccountId: string; businessId: string; branchId: string | null; businessDate: string; kind: 'OPEN' | 'CLOSE' | 'HANDOVER' | 'RECEIVE' | 'CENTER'; counted: string; shiftId?: string | null; handoverId?: string | null }) {
  return tx.physicalCount.create({
    data: { tenantId: ctx.tenantId, moneyAccountId: p.moneyAccountId, businessId: p.businessId, branchId: p.branchId, shiftId: p.shiftId ?? null, handoverId: p.handoverId ?? null, businessDate: dateOf(p.businessDate), kind: p.kind, counted: core.money(p.counted).toFixed(2), countedById: ctx.userId },
  });
}

/**
 * Kasa sayımı. Beklenen = sayım günü sonu defter bakiyesi + daha önceki onay bekleyen farklar.
 * Fark kesin gelir/gider OLUŞTURMAZ: inceleme kuyruğuna düşer ve yalnız "onay" izni olan kişi onaylarsa
 * sayım tarihine (iş gününe) deftere yazılır.
 */
export async function recordCashCount(tx: Tx, ctx: AuthContext, _ledger: LedgerService, accountId: string, date: string, counted: string, opts: { physicalCountId?: string; expected?: string } = {}) {
  const acc = await tx.moneyAccount.findUnique({ where: { id: accountId } });
  if (!acc || acc.kind !== 'CASH') throw new DomainError('Kasa hesabı seçin', 'ACCOUNT_KIND');
  if (!inScope(ctx.scope, acc.businessId, acc.branchId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
  if (acc.informal && !canSeeInformal(ctx)) throw new DomainError('Belgesiz kasa sayımı "Belgesiz kasalar" izni gerektirir', 'PERMISSION_REQUIRED', 403);
  const prev = await tx.cashCount.findUnique({ where: { tenantId_moneyAccountId_date: { tenantId: ctx.tenantId, moneyAccountId: acc.id, date: dateOf(date) } } });
  if (prev) throw new DomainError('Bu kasa için bu tarihte sayım zaten girilmiş', 'DUPLICATE', 409);
  // Şube gün sonu sayımı: sayım ANINDAKİ beklenen (sayımdan sonraki nakit hareketleri hariç) dışarıdan verilir
  const expected = opts.expected ?? (await expectedCash(tx, acc.id, date));
  const r = core.cashCountDifference({ businessId: acc.businessId, branchId: acc.branchId, date, cashKey: acc.id, expected, counted });
  const physicalCountId = opts.physicalCountId ?? (await recordPhysicalCount(tx, ctx, { moneyAccountId: acc.id, businessId: acc.businessId, branchId: acc.branchId, businessDate: date, kind: 'CENTER', counted })).id;
  const cc = await tx.cashCount.create({ data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, date: dateOf(date), expected, counted, difference: r.difference, journalId: null, createdById: ctx.userId, diffStatus: r.journal ? 'PENDING' : 'NONE', physicalCountId } });
  if (r.journal) {
    await tx.reviewItem.create({
      data: { tenantId: ctx.tenantId, businessId: acc.businessId, branchId: acc.branchId, kind: 'CASH_COUNT_DIFF', title: `${acc.name}: ${date} sayım farkı ${r.difference} (onay bekliyor)`, amount: r.difference, refType: 'cash_count', refId: cc.id },
    });
  }
  return { id: cc.id, expected, counted: core.money(counted).toFixed(2), difference: r.difference, journalId: null as string | null, diffStatus: cc.diffStatus };
}

/** Gün sonu kasa sayımı, POS kontrolü ve inceleme kuyruğu */
interface Check { kind: string; title: string; amount: string | null; businessId: string; href?: string }

@Controller('mutabakat')
export class ReconciliationController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  /** Beklenen kasa = sayım günü sonu defter bakiyesi. Fark ayrıca kayda alınır ve incelemeye düşer. */
  @CenterStaff()
  @Post('kasa-sayim')
  count(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CountDto.parse(body);
    return this.db.tx(ctx, (tx) => recordCashCount(tx, ctx, this.ledger, dto.accountId, dto.date, dto.counted));
  }

  @CenterStaff()
  @Get('kasa-sayim')
  counts(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const list = await tx.cashCount.findMany({ orderBy: { date: 'desc' }, take: 100 });
      const accs = await tx.moneyAccount.findMany({ where: { id: { in: list.map((c) => c.moneyAccountId) } } });
      return list
        .map((c) => ({ c, a: accs.find((a) => a.id === c.moneyAccountId)! }))
        .filter(({ a }) => inScope(ctx.scope, a.businessId, a.branchId))
        .map(({ c, a }) => ({ id: c.id, account: a.name, businessId: a.businessId, date: fmtDate(c.date), expected: c.expected.toFixed(2), counted: c.counted.toFixed(2), difference: c.difference.toFixed(2), journalId: c.journalId, diffStatus: c.diffStatus, decisionNote: c.decisionNote }));
    });
  }

  /**
   * Kasa sayım farkını onayla: fark sayımın iş gününe (sayım tarihine) kasa ile "Kasa sayım farkı" gideri
   * arasında deftere yazılır. Onay ertesi gün verilse de kayıt sayım gününe aittir.
   */
  @CenterStaff()
  @RequirePermission('approve')
  @Post('kasa-sayim/:id/onayla')
  approveDiff(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ note: z.string().trim().min(5, 'Onay gerekçesi en az 5 karakter').max(500) }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const c = await this.lockCount(tx, ctx, id);
      const acc = (await tx.moneyAccount.findUnique({ where: { id: c.moneyAccountId } }))!;
      const date = fmtDate(c.date)!;
      const r = core.cashCountDifference({ businessId: acc.businessId, branchId: acc.branchId, date, cashKey: acc.id, expected: c.expected.toFixed(2), counted: c.counted.toFixed(2) });
      const j = await this.ledger.post(tx, ctx, r.journal!, { idempotencyKey: `cashcount:${acc.id}:${date}`, memo: `Kasa sayım farkı (beklenen ${c.expected.toFixed(2)}, sayılan ${c.counted.toFixed(2)}). Onay: ${dto.note}` });
      await tx.cashCount.update({ where: { id }, data: { diffStatus: 'APPROVED', journalId: j.id, decidedById: ctx.userId, decidedAt: new Date(), decisionNote: dto.note } });
      await this.closeReview(tx, id, `Fark onaylandı ve deftere yazıldı: ${dto.note}`);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'cash_count.approve_difference', entity: 'cash_count', entityId: id, data: { journalId: j.id, difference: c.difference.toFixed(2), note: dto.note } } });
      return { id, diffStatus: 'APPROVED', journalId: j.id };
    });
  }

  /** Farkı onaylama: deftere hiçbir şey yazılmaz (ör. sayım hatası, para bulundu). Gerekçe zorunlu; sayım satırı korunur. */
  @CenterStaff()
  @RequirePermission('approve')
  @Post('kasa-sayim/:id/reddet')
  dismissDiff(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ note: z.string().trim().min(5, 'Gerekçe en az 5 karakter').max(500) }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const c = await this.lockCount(tx, ctx, id);
      // Sonraki sayım bu günden önce girildiyse, onun beklenen tutarı bu farkı varsaymıştı; reddetmek sonraki farkı bozar
      const later = await tx.cashCount.findFirst({ where: { moneyAccountId: c.moneyAccountId, date: { gt: c.date } }, select: { date: true } });
      if (later) throw new DomainError(`Bu kasada ${fmtDate(later.date)} tarihli daha yeni bir sayım var; bu fark artık yalnız onaylanabilir veya düzeltme kaydıyla ele alınır`, 'LATER_COUNT_EXISTS', 409);
      await tx.cashCount.update({ where: { id }, data: { diffStatus: 'DISMISSED', decidedById: ctx.userId, decidedAt: new Date(), decisionNote: dto.note } });
      await this.closeReview(tx, id, `Fark onaylanmadı, deftere yazılmadı: ${dto.note}`);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'cash_count.dismiss_difference', entity: 'cash_count', entityId: id, data: { difference: c.difference.toFixed(2), note: dto.note } } });
      return { id, diffStatus: 'DISMISSED' };
    });
  }

  private async lockCount(tx: Tx, ctx: AuthContext, id: string) {
    await tx.$queryRaw`SELECT id FROM cash_count WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.cashCount.findUnique({ where: { id } });
    const acc = c ? await tx.moneyAccount.findUnique({ where: { id: c.moneyAccountId } }) : null;
    if (!c || !acc || !inScope(ctx.scope, acc.businessId, acc.branchId)) throw new NotFoundException({ message: 'Sayım bulunamadı', code: 'NOT_FOUND' });
    if (acc.informal && !canSeeInformal(ctx)) throw new DomainError('Belgesiz kasa sayımı "Belgesiz kasalar" izni gerektirir', 'PERMISSION_REQUIRED', 403);
    if (c.diffStatus !== 'PENDING') throw new DomainError('Bu sayım farkı zaten sonuçlandı', 'ALREADY_DECIDED', 409);
    return c;
  }

  private async closeReview(tx: Tx, countId: string, resolution: string) {
    await tx.reviewItem.updateMany({ where: { refType: 'cash_count', refId: countId, status: 'OPEN' }, data: { status: 'RESOLVED', resolution, resolvedAt: new Date() } });
  }

  /** İnceleme kuyruğu + anlık kontroller (bekleyen POS yaşı, grup içi fark, eksik kaynak) */
  @CenterStaff()
  @Get('kuyruk')
  queue(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const items = await tx.reviewItem.findMany({ where: { status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: 200 });
      const users = await tx.user.findMany({ where: { role: { in: ['CENTER_ADMIN', 'FINANCE_STAFF'] }, status: 'ACTIVE' }, select: { id: true, name: true } });
      const today = core.todayInTz();
      // Bekleyen tahsilat (kart POS, yemek kartı, online platform): kanalın gecikme eşiğini aşan açık gün varsa (kart 3 gün)
      const posAccs = (await tx.moneyAccount.findMany({ where: { kind: 'POS_PENDING', active: true } })).filter((a) => inScope(ctx.scope, a.businessId, a.branchId));
      const posOpen = await posOpenDays(tx, posAccs.map((a) => a.id), today);
      const posOld = posAccs.flatMap((a) => {
        const ch = a.collectionChannel as core.CollectionChannel;
        const late = (posOpen.get(a.id) ?? []).filter((d) => core.daysBetween(d.date, today) > core.channelLateDays(ch, a.settlementDays, 3));
        if (!late.length) return [];
        return [{ id: a.id, name: a.name, businessId: a.businessId, channel: ch, balance: core.sum(late.map((d) => d.open)).toFixed(2), oldest: late[0].date }];
      });
      const interco = await tx.$queryRaw<{ businessId: string; counterpartyBusinessId: string; balance: string }[]>`
        SELECT l."businessId", l."counterpartyBusinessId", SUM(l.amount)::text balance FROM journal_line l
        WHERE l.kind = 'INTERCO' AND ${scopeFilter(ctx.scope, 'l')} GROUP BY 1, 2`;
      // Karşılıklı bakiyeler toplamı sıfır değilse belirsiz fark vardır; gizlenmez
      const pairs = new Map<string, core.Decimal>();
      for (const r of interco) {
        const k = [r.businessId, r.counterpartyBusinessId].sort().join('|');
        pairs.set(k, (pairs.get(k) ?? new core.Decimal(0)).plus(r.balance));
      }
      const sources = await tx.dataSource.findMany();
      const yesterday = new Date(dateOf(today).getTime() - 86400000);
      const stale = sources.filter((s) => canSeeBusiness(ctx.scope, s.businessId) && (!s.coveredThrough || s.coveredThrough < yesterday));
      // Kira: gecikmiş tahsilat ve vadesi geçtiği halde tahakkuk edilmemiş bu ay
      const month = today.slice(0, 7);
      const leases = (await tx.leaseContract.findMany({ where: { active: true } })).filter((l) => canSeeBusiness(ctx.scope, l.businessId));
      const rent = await leaseAccruals(tx, leases.map((l) => l.id), today);
      const rentChecks = leases.flatMap((l) => {
        const r = rent.get(l.id);
        const out: Check[] = [];
        if (r && r.overdue.gt(0)) out.push({ kind: 'RENT_OVERDUE', title: `${l.lesseeName}: tahsil edilmemiş kira${r.oldestOverdueDays ? `, en eskisi ${r.oldestOverdueDays} gün gecikmede` : ''}`, amount: r.overdue.toFixed(2), businessId: l.businessId, href: '/kiralar' });
        const due = `${month}-${String(l.dueDay).padStart(2, '0')}`;
        const inTerm = fmtDate(l.startDate)! <= due && (!l.endDate || fmtDate(l.endDate)! >= due);
        if (inTerm && due < today && !r?.items.some((a) => a.period === month)) out.push({ kind: 'RENT_NOT_ACCRUED', title: `${l.lesseeName}: ${month} kirası tahakkuk edilmedi (vade ${due})`, amount: l.monthlyRent.toFixed(2), businessId: l.businessId, href: '/kiralar' });
        return out;
      });
      // Masraf kartı: bu ay ve geçen ay vadesi geçmiş, kaydedilmemiş
      const prev = (() => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return d.toISOString().slice(0, 7); })();
      const cards = (await tx.recurringExpense.findMany({ where: { active: true } })).filter((c) => inScope(ctx.scope, c.businessId, c.branchId));
      const recorded = cards.length ? await tx.journal.findMany({ where: { recurringExpenseId: { in: cards.map((c) => c.id) }, recurringPeriod: { in: [prev, month] }, reversedById: null, reversalOfId: null }, select: { recurringExpenseId: true, recurringPeriod: true } }) : [];
      const expenseChecks: Check[] = [];
      for (const c of cards) for (const p of [prev, month]) {
        if (!core.isDueInMonth(c, p)) continue;
        const due = core.dueDateOf(c, p);
        if (due >= today || recorded.some((r) => r.recurringExpenseId === c.id && r.recurringPeriod === p)) continue;
        expenseChecks.push({ kind: 'EXPENSE_OVERDUE', title: `${c.name}: ${p} faturası girilmedi (vade ${due})`, amount: c.amount?.toFixed(2) ?? null, businessId: c.businessId, href: '/masraf-kartlari' });
      }
      // e-Fatura: 3 günden uzun süredir bekleyen
      const pendingInv = await tx.eInvoice.groupBy({ by: ['businessId'], where: { status: 'PENDING', createdAt: { lt: new Date(Date.now() - 3 * 86400000) } }, _count: { _all: true }, _sum: { payable: true } });
      const invoiceChecks: Check[] = pendingInv.filter((g) => canSeeBusiness(ctx.scope, g.businessId)).map((g) => ({ kind: 'EINVOICE_PENDING', title: `${g._count._all} e-Fatura 3 günden uzun süredir onay bekliyor`, amount: g._sum.payable?.toFixed(2) ?? null, businessId: g.businessId, href: '/e-fatura' }));
      // Kredi: vadesi geçmiş ödenmemiş taksitler
      const loans = (await tx.loan.findMany({ where: { active: true } })).filter((l) => canSeeBusiness(ctx.scope, l.businessId));
      const plans = await loanPlans(tx, loans.map((l) => l.id), today);
      const loanChecks: Check[] = loans.flatMap((l) => (plans.get(l.id) ?? []).filter((i) => i.status === 'OVERDUE').map((i) => ({ kind: 'LOAN_OVERDUE', title: `${l.name}: ${i.no}. taksit ödenmedi (vade ${i.dueDate})`, amount: i.principal.plus(i.interest).toFixed(2), businessId: l.businessId, href: '/krediler' })));
      return {
        items: items
          .filter((i) => !i.businessId || inScope(ctx.scope, i.businessId, i.branchId))
          .map((i) => ({ id: i.id, kind: i.kind, title: i.title, amount: i.amount?.toFixed(2) ?? null, businessId: i.businessId, branchId: i.branchId, refType: i.refType, refId: i.refId, createdAt: i.createdAt, assignedTo: users.find((u) => u.id === i.assignedToId)?.name ?? null, assignedToId: i.assignedToId })),
        checks: [
          ...posOld.map((p) => ({ kind: 'POS_UNSETTLED', title: p.channel === 'CARD' ? `${p.name}: ${p.oldest} tarihinden beri bankaya geçmemiş POS` : `${p.name}: ${p.oldest} tarihinden beri tahsil edilmemiş ${core.COLLECTION_CHANNEL_LABEL[p.channel].toLocaleLowerCase('tr-TR')} alacağı (ödeme süresi aşıldı)`, amount: p.balance, businessId: p.businessId, href: '/hesaplar' })),
          ...[...pairs.entries()].filter(([, v]) => !v.isZero()).map(([k, v]) => ({ kind: 'INTERCO_MISMATCH', title: 'Grup içi cari bakiyeler eşleşmiyor', amount: v.toFixed(2), businessId: k.split('|')[0] })),
          ...stale.map((s) => ({ kind: 'SOURCE_STALE', title: `${s.name}: ${s.coveredThrough ? `${fmtDate(s.coveredThrough)} sonrası veri yok` : 'hiç veri alınmadı'}`, amount: null, businessId: s.businessId })),
          ...rentChecks,
          ...expenseChecks,
          ...invoiceChecks,
          ...loanChecks,
        ],
        assignees: users,
      };
    });
  }

  @CenterStaff()
  @Post('kuyruk/:id/ata')
  assign(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ userId: uuid }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const item = await tx.reviewItem.findUnique({ where: { id } });
      if (!item || (item.businessId && !inScope(ctx.scope, item.businessId, item.branchId))) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
      const u = await tx.user.findUnique({ where: { id: dto.userId } });
      if (!u || u.role === 'OWNER') throw new DomainError('Sorumlu yalnız merkez ekibinden seçilebilir', 'INVALID_ASSIGNEE');
      await tx.reviewItem.update({ where: { id }, data: { assignedToId: u.id } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'review.assign', entity: 'review_item', entityId: id, data: { to: u.id } } });
      return { ok: true };
    });
  }

  @CenterStaff()
  @Post('kuyruk/:id/coz')
  resolve(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ resolution: z.string().trim().min(5, 'Çözüm açıklaması en az 5 karakter') }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const item = await tx.reviewItem.findUnique({ where: { id } });
      if (!item || (item.businessId && !inScope(ctx.scope, item.businessId, item.branchId))) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
      if (item.kind === 'INTERCO_UNVERIFIED') throw new DomainError('Grup içi transfer, transfer doğrulamasıyla kapanır', 'USE_TRANSFER_VERIFY');
      if (item.kind === 'CASH_COUNT_DIFF' && item.refType === 'cash_count') throw new DomainError('Kasa sayım farkı onay veya reddetme ile kapanır', 'USE_COUNT_DECISION');
      await tx.reviewItem.update({ where: { id }, data: { status: 'RESOLVED', resolution: dto.resolution, resolvedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'review.resolve', entity: 'review_item', entityId: id, data: dto } });
      return { ok: true };
    });
  }
}
