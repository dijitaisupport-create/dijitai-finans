import { Body, Controller, Get, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeBusiness, canSeeInformal, inScope, scopeFilter } from '../auth/context';
import { loanPlans } from '../loans/loans.controller';
import { leaseAccruals } from '../leases/leases.controller';
import { LedgerService } from '../ledger/ledger.service';
import { accountBalance } from '../accounts/accounts.controller';

const CountDto = z.object({
  accountId: uuid,
  date: isoDate,
  counted: z.union([z.string(), z.number()]).transform((v) => String(v)).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Sayım tutarı geçersiz'),
});

/** Beklenen kasa = sayım günü sonu defter bakiyesi. Fark ayrıca kayda alınır ve incelemeye düşer. */
export async function recordCashCount(tx: Tx, ctx: AuthContext, ledger: LedgerService, accountId: string, date: string, counted: string) {
  const acc = await tx.moneyAccount.findUnique({ where: { id: accountId } });
  if (!acc || acc.kind !== 'CASH') throw new DomainError('Kasa hesabı seçin', 'ACCOUNT_KIND');
  if (!inScope(ctx.scope, acc.businessId, acc.branchId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
  if (acc.informal && !canSeeInformal(ctx)) throw new DomainError('Belgesiz kasa sayımı "Belgesiz kasalar" izni gerektirir', 'PERMISSION_REQUIRED', 403);
  const prev = await tx.cashCount.findUnique({ where: { tenantId_moneyAccountId_date: { tenantId: ctx.tenantId, moneyAccountId: acc.id, date: dateOf(date) } } });
  if (prev) throw new DomainError('Bu kasa için bu tarihte sayım zaten girilmiş', 'DUPLICATE', 409);
  const expected = await accountBalance(tx, acc.id, date);
  const r = core.cashCountDifference({ businessId: acc.businessId, branchId: acc.branchId, date, cashKey: acc.id, expected, counted });
  let journalId: string | null = null;
  if (r.journal) {
    journalId = (await ledger.post(tx, ctx, r.journal, { idempotencyKey: `cashcount:${acc.id}:${date}`, memo: `Kasa sayım farkı (beklenen ${expected}, sayılan ${core.money(counted).toFixed(2)})` })).id;
    await tx.reviewItem.create({
      data: { tenantId: ctx.tenantId, businessId: acc.businessId, branchId: acc.branchId, kind: 'CASH_COUNT_DIFF', title: `${acc.name}: sayım farkı ${r.difference}`, amount: r.difference, refType: 'journal', refId: journalId },
    });
  }
  const cc = await tx.cashCount.create({ data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, date: dateOf(date), expected, counted, difference: r.difference, journalId, createdById: ctx.userId } });
  return { id: cc.id, expected, counted: core.money(counted).toFixed(2), difference: r.difference, journalId };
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
        .map(({ c, a }) => ({ id: c.id, account: a.name, businessId: a.businessId, date: fmtDate(c.date), expected: c.expected.toFixed(2), counted: c.counted.toFixed(2), difference: c.difference.toFixed(2), journalId: c.journalId }));
    });
  }

  /** İnceleme kuyruğu + anlık kontroller (bekleyen POS yaşı, grup içi fark, eksik kaynak) */
  @CenterStaff()
  @Get('kuyruk')
  queue(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const items = await tx.reviewItem.findMany({ where: { status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: 200 });
      const users = await tx.user.findMany({ where: { role: { in: ['CENTER_ADMIN', 'FINANCE_STAFF'] }, status: 'ACTIVE' }, select: { id: true, name: true } });
      const today = core.todayInTz();
      const posOld = await tx.$queryRaw<{ id: string; name: string; businessId: string; balance: string; oldest: Date }[]>`
        SELECT a.id, a.name, a."businessId", SUM(l.amount)::text balance, MIN(l.date) oldest
        FROM money_account a JOIN journal_line l ON l."moneyAccountId" = a.id
        WHERE a.kind = 'POS_PENDING' AND ${scopeFilter(ctx.scope, 'a')}
        GROUP BY a.id HAVING SUM(l.amount) > 0 AND MIN(l.date) FILTER (WHERE l.amount > 0) < (${today}::date - 3)`;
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
      // Yaklaşan fatura (3 gün içinde vadesi gelen, girilmemiş) ve önceki faturaya göre aşırı artış (%25+ ve 100 TL+)
      const soon = core.addDays(today, 3);
      for (const c of cards) {
        if (!core.isDueInMonth(c, month)) continue;
        const due = core.dueDateOf(c, month);
        if (due >= today && due <= soon && !recorded.some((r) => r.recurringExpenseId === c.id && r.recurringPeriod === month)) {
          expenseChecks.push({ kind: 'EXPENSE_DUE_SOON', title: `${c.name}: ${month} faturasının son günü ${due}`, amount: c.amount?.toFixed(2) ?? null, businessId: c.businessId, href: '/masraf-kartlari' });
        }
      }
      const amounts = cards.length
        ? await tx.$queryRaw<{ cardId: string; period: string; amount: Prisma.Decimal }[]>`
            SELECT j."recurringExpenseId" AS "cardId", j."recurringPeriod" AS period,
              (SELECT SUM(l.amount) FROM journal_line l WHERE l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.kind IN ('OPEX','COGS')) AS amount
            FROM journal j WHERE j."recurringExpenseId" = ANY(${cards.map((c) => c.id)}::uuid[]) AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
              AND j."recurringPeriod" <= ${month} ORDER BY j."recurringPeriod" DESC`
        : [];
      for (const c of cards) {
        const h = amounts.filter((a) => a.cardId === c.id && a.amount);
        const cur = h.find((a) => a.period === month);
        const prevRec = h.find((a) => a.period < month);
        if (!cur || !prevRec || core.money(prevRec.amount.toString()).isZero()) continue;
        const diff = core.money(cur.amount.toString()).minus(prevRec.amount.toString());
        const pct = diff.div(prevRec.amount.toString()).times(100);
        if (pct.gte(25) && diff.gte(100)) {
          expenseChecks.push({ kind: 'EXPENSE_PRICE_JUMP', title: `${c.name}: bu ayki fatura öncekine göre %${pct.toDecimalPlaces(0).toString()} yüksek (${prevRec.period}: ${core.money(prevRec.amount.toString()).toFixed(2)} TL)`, amount: core.money(cur.amount.toString()).toFixed(2), businessId: c.businessId, href: '/masraf-kartlari' });
        }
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
          ...posOld.map((p) => ({ kind: 'POS_UNSETTLED', title: `${p.name}: ${fmtDate(p.oldest)} tarihinden beri bankaya geçmemiş POS`, amount: core.money(p.balance).toFixed(2), businessId: p.businessId })),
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
      await tx.reviewItem.update({ where: { id }, data: { status: 'RESOLVED', resolution: dto.resolution, resolvedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'review.resolve', entity: 'review_item', entityId: id, data: dto } });
      return { ok: true };
    });
  }
}
