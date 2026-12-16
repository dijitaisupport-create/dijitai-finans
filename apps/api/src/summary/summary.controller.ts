import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { isoDate, month, uuid } from '../common/validate';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';
import { ReportService } from '../reports/report.service';
import { resolvePeriod } from '../reports/reports.controller';
import { PlanningService } from '../planning/planning.service';

const Q = z
  .object({
    compare: z.enum(['mtd', 'full_month']).default('mtd'),
    month: month.optional(),
    businessId: uuid.optional(),
    branchId: uuid.optional(),
    activityId: uuid.optional(),
    today: isoDate.optional(),
  })
  .strict();

type Kpi = { value: string | null; previous: string | null; percent: string | null; status: string; measure: string; note: string | null };

/**
 * Patron Özeti API'si. Yalnız sunucuda sabit boyut ve ölçülerle toplulaştırılmış
 * değerler döner. Satır detayı, isim, açıklama, hesap no, kategori metni dönmez.
 */
@Controller('ozet')
export class SummaryController {
  constructor(
    private readonly db: PrismaService,
    private readonly reports: ReportService,
    private readonly plan: PlanningService,
  ) {}

  /** Planlama özeti: gerçekleşen/beklenen, takvim, nakit riski, hedef, şube performansı (yalnız toplamlar) */
  @Roles('OWNER', 'CENTER_ADMIN')
  @Get('plan')
  planning(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = z.object({ businessId: uuid.optional() }).strict().parse(raw);
    return this.plan.ownerPlan(ctx, q);
  }

  @Roles('OWNER', 'CENTER_ADMIN')
  @Get()
  summary(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = Q.parse(raw);
    const f = { businessId: q.businessId, branchId: q.branchId, activityId: q.activityId };
    this.reports.assertFilter(ctx, f);
    const period = resolvePeriod({ compare: q.compare, month: q.month, today: q.today });
    return this.db.tx(ctx, async (tx) => {
      const [cur, prev] = [await this.reports.summary(tx, ctx.scope, f, period.current), await this.reports.summary(tx, ctx.scope, f, period.previous)];
      const kpi = (k: keyof core.SummaryMetrics): Kpi => {
        const c = cur.metrics[k];
        const p = prev.metrics[k];
        return { value: c.value, previous: p.value, percent: c.value !== null && p.value !== null ? core.percentChange(c.value, p.value) : null, status: c.status, measure: c.measure, note: c.note ?? null };
      };
      const [rows, activities, businesses, branches, acts, assignments] = await Promise.all([
        this.reports.breakdown(tx, ctx.scope, f, period.current),
        this.reports.byActivity(tx, ctx.scope, f, period.current),
        tx.business.findMany({ select: { id: true, shortName: true } }),
        tx.branch.findMany({ select: { id: true, name: true } }),
        tx.activity.findMany({ select: { id: true, name: true } }),
        tx.branchAssignment.findMany({ where: { validTo: null }, select: { branchId: true, businessId: true } }),
      ]);
      // İşletme toplamları
      const bizAgg = new Map<string, { netRevenue: core.Decimal; result: core.Decimal }>();
      for (const r of rows) {
        const a = bizAgg.get(r.businessId) ?? { netRevenue: new core.Decimal(0), result: new core.Decimal(0) };
        bizAgg.set(r.businessId, { netRevenue: a.netRevenue.plus(r.netRevenue), result: a.result.plus(r.result) });
      }
      // Kasa: belgesiz kasaların toplamı ve elden nakit çıkışı net tutarı (yalnız toplam; hesap adı, satır yok)
      const ff = { ...f, activityId: undefined };
      const ownerNet = async (r: core.DateRange) =>
        core.money((await tx.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(l.amount),0)::text s FROM journal_line l WHERE l.kind = 'OWNER' AND l.date BETWEEN ${r.from}::date AND ${r.to}::date AND ${this.reports.where(ctx.scope, ff)}`)[0].s).toFixed(2);
      const inf = (
        await tx.$queryRaw<{ n: number; balance: string; inflow: string; outflow: string }[]>`
          SELECT COUNT(DISTINCT a.id)::int n,
            COALESCE(SUM(l.amount) FILTER (WHERE l.date <= ${period.current.to}::date), 0)::text balance,
            COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0 AND l.date BETWEEN ${period.current.from}::date AND ${period.current.to}::date), 0)::text inflow,
            COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0 AND l.date BETWEEN ${period.current.from}::date AND ${period.current.to}::date), 0)::text outflow
          FROM money_account a LEFT JOIN journal_line l ON l."moneyAccountId" = a.id AND l."tenantId" = a."tenantId"
          WHERE a.informal AND a.active AND ${this.reports.where(ctx.scope, ff, 'a')}`
      )[0];
      const cash = {
        informal: inf.n > 0 ? { accounts: inf.n, balance: core.money(inf.balance).toFixed(2), inflow: core.money(inf.inflow).toFixed(2), outflow: core.money(inf.outflow).toFixed(2) } : null,
        ownerNet: { value: await ownerNet(period.current), previous: await ownerNet(period.previous) },
      };
      const visibleBiz = businesses.filter((b) => canSeeBusiness(ctx.scope, b.id) || rows.some((r) => r.businessId === b.id));
      return {
        period: { kind: period.kind, current: period.current, previous: period.previous, label: period.label },
        headline: {
          netRevenue: kpi('netRevenue'),
          costsAndExpenses: kpi('costsAndExpenses'),
          managementResult: kpi('managementResult'),
          availableCash: kpi('availableCash'),
        },
        balances: { receivables: kpi('receivables'), payables: kpi('payables'), posPending: kpi('posPending') },
        cash,
        missingSources: cur.coverage.missingSources ?? [],
        activities: activities.map((a) => ({ activityId: a.activityId, name: acts.find((x) => x.id === a.activityId)?.name ?? 'Faaliyete atanmamış', netRevenue: a.netRevenue })),
        businesses: [...bizAgg.entries()].map(([id, v]) => ({ businessId: id, name: businesses.find((b) => b.id === id)?.shortName ?? '—', netRevenue: v.netRevenue.toFixed(2), result: v.result.toFixed(2) })),
        branches: rows
          .filter((r) => r.branchId)
          .map((r) => ({ branchId: r.branchId, businessId: r.businessId, name: branches.find((b) => b.id === r.branchId)?.name ?? '—', netRevenue: r.netRevenue, result: r.result })),
        unbranched: rows.filter((r) => !r.branchId).map((r) => ({ businessId: r.businessId, allocation: r.allocation, netRevenue: r.netRevenue, result: r.result })),
        options: {
          businesses: visibleBiz.map((b) => ({ id: b.id, name: b.shortName })),
          branches: branches
            .filter((b) => ctx.scope.all || ctx.scope.branchIds.includes(b.id) || ctx.scope.businessIds.includes(assignments.find((a) => a.branchId === b.id)?.businessId ?? ''))
            .map((b) => ({ id: b.id, name: b.name, businessId: assignments.find((a) => a.branchId === b.id)?.businessId ?? null })),
          activities: acts.map((a) => ({ id: a.id, name: a.name })),
        },
      };
    });
  }
}
