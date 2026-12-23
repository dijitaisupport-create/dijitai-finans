import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, inScope, scopeFilter } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { ExpensesController } from '../expenses/expenses.controller';
import { openLines } from '../counterparties/counterparties.controller';
import { priceInfoFor } from '../einvoices/einvoices.controller';
import { controlSettings } from '../settings/control-settings.controller';

const HeadingQuery = z.object({ month: month.optional(), businessId: uuid.optional(), branchId: uuid.optional() }).strict();
const DueQuery = z.object({ businessId: uuid.optional() }).strict();

/** Ödenecekler listesinde "yakında" sayılan gün */
const SOON_DAYS = 7;

type DueStatus = 'OVERDUE' | 'DUE_SOON' | 'LATER';
const statusOf = (due: string, today: string): DueStatus => {
  const d = core.daysBetween(today, due);
  return d < 0 ? 'OVERDUE' : d <= SOON_DAYS ? 'DUE_SOON' : 'LATER';
};

interface CalendarItem {
  card: { id: string; name: string; businessId: string; branchId: string | null; category: string; counterparty: string | null; counterpartyId: string | null };
  period: string;
  dueDate: string;
  status: 'RECORDED' | 'OVERDUE' | 'DUE_SOON' | 'UPCOMING';
  expected: { value: string | null; basis: string };
  recorded: { amount: string; journalId: string } | null;
  variance: string | null;
  variancePct: string | null;
}

/**
 * Faturalar ve masraflar: gider başlıklarına göre özet (hangi işletme/şube ne ödüyor, geçen ayla) ve
 * ödenecekler (vadesi geçen/yaklaşan borçlar, girilmemiş masraf kartları, fiyat farkı uyarıları).
 * Hatırlatma uygulama içidir; dışarıya e-posta/SMS gönderilmez. Patron rolüne kapalıdır.
 */
@Controller()
export class BillsController {
  private readonly cards: ExpensesController;
  constructor(
    private readonly db: PrismaService,
    ledger: LedgerService,
  ) {
    this.cards = new ExpensesController(db, ledger);
  }

  @CenterStaff()
  @Get('gider-basliklari')
  headings(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = HeadingQuery.parse(raw);
    const today = core.todayInTz();
    const m = q.month ?? core.monthOf(today);
    if (m > core.monthOf(today)) throw new DomainError('Gelecek ay seçilemez', 'FUTURE_PERIOD', 422);
    const isCurrent = m === core.monthOf(today);
    const cmp = isCurrent ? core.monthToDateComparison(today) : core.fullMonthComparison(m);
    const prevFull = core.monthRange(core.addMonths(m, -1));
    return this.db.tx(ctx, async (tx) => {
      const conds: Prisma.Sql[] = [scopeFilter(ctx.scope, 'l'), Prisma.sql`l.kind IN ('OPEX','COGS')`, Prisma.sql`l.date BETWEEN ${prevFull.from}::date AND ${cmp.current.to}::date`];
      if (q.businessId) conds.push(Prisma.sql`l."businessId" = ${q.businessId}::uuid`);
      if (q.branchId) conds.push(Prisma.sql`l."branchId" = ${q.branchId}::uuid`);
      const rows = await tx.$queryRaw<{ category: string | null; kind: string; businessId: string; branchId: string | null; allocation: string | null; cur: Prisma.Decimal; prev: Prisma.Decimal; full: Prisma.Decimal; n: bigint }[]>`
        SELECT l.category, l.kind::text AS kind, l."businessId", l."branchId", l.allocation,
          COALESCE(SUM(l.amount) FILTER (WHERE l.date BETWEEN ${cmp.current.from}::date AND ${cmp.current.to}::date), 0) AS cur,
          COALESCE(SUM(l.amount) FILTER (WHERE l.date BETWEEN ${cmp.previous.from}::date AND ${cmp.previous.to}::date), 0) AS prev,
          COALESCE(SUM(l.amount) FILTER (WHERE l.date BETWEEN ${prevFull.from}::date AND ${prevFull.to}::date), 0) AS full,
          COUNT(DISTINCT l."journalId") FILTER (WHERE l.date BETWEEN ${cmp.current.from}::date AND ${cmp.current.to}::date) AS n
        FROM journal_line l
        WHERE ${Prisma.join(conds, ' AND ')}
        GROUP BY 1, 2, 3, 4, 5`;
      const cats = await tx.expenseCategory.findMany({ select: { name: true, cashGroup: true } });
      const groupOf = new Map(cats.map((c) => [c.name, c.cashGroup as core.CashGroup]));
      const heading = (r: { category: string | null; kind: string }): core.CashGroup => (r.category && groupOf.get(r.category)) || (r.kind === 'COGS' ? 'SUPPLY' : 'OTHER');
      const d = (v: Prisma.Decimal) => core.money(v.toString());
      const pct = (c: core.Decimal, p: core.Decimal) => (p.isZero() ? null : core.percentChange(c.toFixed(2), p.toFixed(2)));

      type Acc = { cur: core.Decimal; prev: core.Decimal; full: core.Decimal; n: number };
      const zero = (): Acc => ({ cur: core.money(0), prev: core.money(0), full: core.money(0), n: 0 });
      const add = (a: Acc, r: (typeof rows)[number]) => {
        a.cur = a.cur.plus(d(r.cur));
        a.prev = a.prev.plus(d(r.prev));
        a.full = a.full.plus(d(r.full));
        a.n += Number(r.n);
      };
      const byHeading = new Map<core.CashGroup, { acc: Acc; cats: Map<string, Acc> }>();
      const byUnit = new Map<string, { businessId: string; branchId: string | null; allocation: string | null; acc: Acc; headings: Map<core.CashGroup, core.Decimal> }>();
      const total = zero();
      for (const r of rows) {
        const h = heading(r);
        const hv = byHeading.get(h) ?? { acc: zero(), cats: new Map() };
        add(hv.acc, r);
        const name = r.category ?? (r.kind === 'COGS' ? 'Maliyet' : 'Gider');
        const cv = hv.cats.get(name) ?? zero();
        add(cv, r);
        hv.cats.set(name, cv);
        byHeading.set(h, hv);
        const uk = `${r.businessId}|${r.branchId ?? r.allocation ?? 'CENTER'}`;
        const uv = byUnit.get(uk) ?? { businessId: r.businessId, branchId: r.branchId, allocation: r.branchId ? null : (r.allocation ?? 'CENTER'), acc: zero(), headings: new Map() };
        add(uv.acc, r);
        uv.headings.set(h, (uv.headings.get(h) ?? core.money(0)).plus(d(r.cur)));
        byUnit.set(uk, uv);
        add(total, r);
      }
      const view = (a: Acc) => ({ current: a.cur.toFixed(2), previous: a.prev.toFixed(2), previousFull: a.full.toFixed(2), difference: a.cur.minus(a.prev).toFixed(2), percent: pct(a.cur, a.prev), count: a.n });
      const nonZero = (a: Acc) => !a.cur.isZero() || !a.prev.isZero() || !a.full.isZero();
      return {
        month: m,
        today,
        isCurrentMonth: isCurrent,
        periods: { current: cmp.current, previous: cmp.previous, previousFull: prevFull, label: cmp.label },
        measure: 'period_total',
        headings: core.CASH_GROUPS.filter((k) => byHeading.has(k) && nonZero(byHeading.get(k)!.acc)).map((k) => {
          const v = byHeading.get(k)!;
          return {
            key: k,
            label: core.CASH_GROUP_LABEL[k],
            ...view(v.acc),
            categories: [...v.cats.entries()].filter(([, a]) => nonZero(a)).sort((a, b) => b[1].cur.cmp(a[1].cur)).map(([name, a]) => ({ name, ...view(a) })),
          };
        }),
        units: [...byUnit.values()]
          .filter((u) => nonZero(u.acc))
          .sort((a, b) => b.acc.cur.cmp(a.acc.cur))
          .map((u) => ({ businessId: u.businessId, branchId: u.branchId, allocation: u.allocation, ...view(u.acc), headings: Object.fromEntries([...u.headings.entries()].filter(([, v]) => !v.isZero()).map(([k, v]) => [k, v.toFixed(2)])) })),
        totals: view(total),
      };
    });
  }

  @CenterStaff()
  @Get('odenecekler')
  async due(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = DueQuery.parse(raw);
    const today = core.todayInTz();
    const m = core.monthOf(today);
    // Son iki ayın girilmemiş kartları da hatırlatılır (geçen ay unutulan fatura)
    const months = [core.addMonths(m, -2), core.addMonths(m, -1), m];
    const calendars: { month: string; items: CalendarItem[] }[] = [];
    for (const mm of months) calendars.push((await this.cards.calendar(ctx, { month: mm, ...(q.businessId ? { businessId: q.businessId } : {}) })) as unknown as { month: string; items: CalendarItem[] });

    return this.db.tx(ctx, async (tx) => {
      const lines = (await openLines(tx, ctx, today, { businessId: q.businessId })).filter((l) => l.kind === 'PAYABLE');
      const groups = new Map<string, typeof lines>();
      for (const l of lines) {
        const k = `${l.businessId}|${l.counterpartyId ?? ''}`;
        groups.set(k, [...(groups.get(k) ?? []), l]);
      }
      const cps = new Map((await tx.counterparty.findMany({ select: { id: true, name: true } })).map((c) => [c.id, c.name]));
      const payables = [...groups.values()].flatMap((g) => {
        // ref = satır sırası: ödeme planı taksitleri aynı kayda ait ayrı satırlardır
        const { items } = core.openQueue(g.map((l, i) => ({ date: fmtDate(l.date)!, dueDate: fmtDate(l.dueDate), amount: l.amount.neg().toString(), ref: String(i) })), today);
        return items.map((it) => {
          const src = g[Number(it.ref)];
          return {
            source: 'PAYABLE' as const,
            journalId: src.journalId,
            installment: src.installment ?? null,
            businessId: src.businessId,
            branchId: src.branchId,
            counterpartyId: src.counterpartyId,
            counterparty: src.counterpartyId ? (cps.get(src.counterpartyId) ?? '—') : null,
            memo: src.memo,
            date: it.date,
            dueDate: it.due,
            amount: it.amount.toFixed(2),
            open: it.rest.toFixed(2),
            daysOverdue: Math.max(0, core.daysBetween(it.due, today)),
            status: statusOf(it.due, today),
          };
        });
      });

      const cards = calendars.flatMap((c) =>
        c.items
          .filter((i) => i.status !== 'RECORDED' && (c.month === m || i.status === 'OVERDUE'))
          .map((i) => ({
            source: 'CARD' as const,
            cardId: i.card.id,
            name: i.card.name,
            businessId: i.card.businessId,
            branchId: i.card.branchId,
            category: i.card.category,
            counterparty: i.card.counterparty,
            period: i.period,
            dueDate: i.dueDate,
            expected: i.expected.value,
            expectedBasis: i.expected.basis,
            daysOverdue: Math.max(0, core.daysBetween(i.dueDate, today)),
            status: statusOf(i.dueDate, today),
          })),
      );

      // Fiyat farkı uyarıları: son 60 günün gelen faturaları ve son iki ayın masraf kartları
      const since = core.addDays(today, -60);
      const recent = (await tx.eInvoice.findMany({ where: { direction: 'IN', status: { not: 'IGNORED' }, issueDate: { gte: new Date(`${since}T00:00:00Z`) }, ...(q.businessId ? { businessId: q.businessId } : {}) }, orderBy: { issueDate: 'desc' }, take: 300 })).filter((r) => inScope(ctx.scope, r.businessId));
      const settings = await controlSettings(tx);
      const info = await priceInfoFor(tx, recent, settings);
      const invoiceAlerts = recent
        .filter((r) => info.get(r.id)?.alert)
        .map((r) => {
          const p = info.get(r.id)!;
          return { source: 'INVOICE' as const, id: r.id, businessId: r.businessId, number: r.number, partyName: r.partyName, issueDate: fmtDate(r.issueDate), status: r.status, taxExclusive: core.money(r.taxExclusive.toString()).toFixed(2), previous: p.previous, totalChangePct: p.totalChangePct, changes: p.changes, effect: p.analysis ? { price: p.analysis.total.priceEffect, quantity: p.analysis.total.quantityEffect, driver: p.analysis.total.driver, baseline: p.analysis.total.baseline } : null, reasons: p.analysis?.reasons ?? [] };
        });
      const cardAlerts = calendars
        .slice(1)
        .flatMap((c) => c.items)
        .filter((i) => i.recorded && i.variancePct !== null && Math.abs(Number(i.variancePct)) >= settings.estimatePct)
        .map((i) => ({ source: 'CARD' as const, cardId: i.card.id, name: i.card.name, businessId: i.card.businessId, branchId: i.card.branchId, period: i.period, expected: i.expected.value, recorded: i.recorded!.amount, journalId: i.recorded!.journalId, variancePct: i.variancePct }));

      const pending = (await tx.eInvoice.findMany({ where: { status: 'PENDING', direction: 'IN', ...(q.businessId ? { businessId: q.businessId } : {}) }, select: { businessId: true, payable: true, issueDate: true } })).filter((r) => inScope(ctx.scope, r.businessId));

      const sumOf = (xs: { open?: string; expected?: string | null }[]) => core.sum(xs.map((x) => x.open ?? x.expected ?? '0')).toFixed(2);
      const all = [...payables, ...cards];
      const by = (s: DueStatus) => all.filter((x) => x.status === s);
      return {
        today,
        soonDays: SOON_DAYS,
        thresholds: { cardVariancePct: settings.estimatePct, unitPricePct: settings.unitPricePct, totalPct: settings.totalPct, minEffect: settings.minEffect },
        summary: {
          overdue: { count: by('OVERDUE').length, amount: sumOf(by('OVERDUE')), unknown: by('OVERDUE').filter((x) => x.source === 'CARD' && !x.expected).length },
          dueSoon: { count: by('DUE_SOON').length, amount: sumOf(by('DUE_SOON')), unknown: by('DUE_SOON').filter((x) => x.source === 'CARD' && !x.expected).length },
          later: { count: by('LATER').length, amount: sumOf(by('LATER')) },
          payableTotal: core.sum(payables.map((p) => p.open)).toFixed(2),
          pendingInvoices: { count: pending.length, amount: core.sum(pending.map((p) => p.payable.toString())).toFixed(2), oldest: pending.length ? fmtDate(pending.reduce((a, b) => (a.issueDate < b.issueDate ? a : b)).issueDate) : null },
          alerts: invoiceAlerts.length + cardAlerts.length,
        },
        payables: payables.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.open.localeCompare(a.open)),
        cards: cards.sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
        alerts: { invoices: invoiceAlerts, cards: cardAlerts },
      };
    });
  }
}
