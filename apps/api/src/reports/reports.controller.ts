import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../common/prisma.service';
import { fmtDate, isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeInformal, informalFilter, inScope } from '../auth/context';
import { ReportService } from './report.service';

const FilterQ = z.object({
  businessId: uuid.optional(),
  branchId: z.union([uuid, z.literal('none')]).optional(),
  activityId: uuid.optional(),
});
const PanelQ = FilterQ.extend({
  compare: z.enum(['mtd', 'full_month', 'custom']).default('mtd'),
  month: month.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  today: isoDate.optional(),
});

export function resolvePeriod(q: { compare: 'mtd' | 'full_month' | 'custom'; month?: string; from?: string; to?: string; today?: string }): core.PeriodComparison {
  const today = q.today ?? core.todayInTz();
  if (q.compare === 'full_month') return core.fullMonthComparison(q.month ?? core.addMonths(core.monthOf(today), -1));
  if (q.compare === 'custom' && q.from && q.to) {
    const days = Math.round((Date.parse(q.to) - Date.parse(q.from)) / 86400000);
    const prevTo = new Date(Date.parse(q.from) - 86400000);
    const prevFrom = new Date(prevTo.getTime() - days * 86400000);
    return { kind: 'mtd', current: { from: q.from, to: q.to }, previous: { from: fmtDate(prevFrom)!, to: fmtDate(prevTo)! }, label: 'Seçilen aralık, hemen önceki eşit uzunlukta aralıkla' };
  }
  if (q.month && q.month !== core.monthOf(today)) return core.fullMonthComparison(q.month);
  return core.monthToDateComparison(today);
}

const DRILL_METRICS = ['netRevenue', 'cogs', 'opex', 'costsAndExpenses', 'collections', 'payments', 'availableCash', 'receivables', 'payables', 'posPending', 'category'] as const;

/** Grup Finans Paneli (merkez ekibi) */
@Controller('panel')
export class ReportsController {
  constructor(
    private readonly db: PrismaService,
    private readonly reports: ReportService,
  ) {}

  @CenterStaff()
  @Get()
  panel(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = PanelQ.parse(raw);
    const f = { businessId: q.businessId, branchId: q.branchId, activityId: q.activityId };
    this.reports.assertFilter(ctx, f);
    const period = resolvePeriod(q);
    return this.db.tx(ctx, async (tx) => {
      const [cur, prev] = [await this.reports.summary(tx, ctx.scope, f, period.current), await this.reports.summary(tx, ctx.scope, f, period.previous)];
      const noData = !!cur.coverage.noData;
      const missing = (measure: string, previous: string | null) => ({ current: null, previous, difference: null, percent: null, status: 'missing', measure, note: 'Kapsamda henüz kayıt yok' });
      const kpi = (k: keyof core.SummaryMetrics) => {
        const c = cur.metrics[k];
        const p = prev.metrics[k];
        if (c.value === null) return missing(c.measure, p.value);
        if (p.value === null) return { current: c.value, previous: null, difference: null, percent: null, status: c.status, measure: c.measure, note: c.note ?? null };
        return { ...core.compare(c.value, p.value), status: c.status, measure: c.measure, note: c.note ?? null };
      };
      const cashKpi = (k: 'collections' | 'payments' | 'netCashMovement' | 'intercoNet') =>
        noData ? missing('period_total', prev.coverage.noData ? null : prev.cash[k]) : { ...core.compare(cur.cash[k], prev.cash[k]), status: 'final', measure: 'period_total', note: null };
      const [rows, activities, expCur, expPrev, openReviews] = await Promise.all([
        this.reports.breakdown(tx, ctx.scope, f, period.current),
        this.reports.byActivity(tx, ctx.scope, f, period.current),
        this.reports.expenseByCategory(tx, ctx.scope, f, period.current),
        this.reports.expenseByCategory(tx, ctx.scope, f, period.previous),
        tx.reviewItem.findMany({ where: { status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: 100 }),
      ]);
      const cats = new Map<string, { kind: string; category: string; current: string; previous: string }>();
      for (const e of expCur) cats.set(`${e.kind}|${e.category}`, { kind: e.kind, category: e.category, current: e.amount, previous: '0.00' });
      for (const e of expPrev) {
        const k = `${e.kind}|${e.category}`;
        cats.set(k, { ...(cats.get(k) ?? { kind: e.kind, category: e.category, current: '0.00' }), previous: e.amount } as { kind: string; category: string; current: string; previous: string });
      }
      const visibleReviews = openReviews.filter((i) => !i.businessId || inScope(ctx.scope, i.businessId, i.branchId));
      const sources = await tx.dataSource.findMany({ orderBy: [{ businessId: 'asc' }, { kind: 'asc' }] });
      return {
        period,
        kpis: {
          netRevenue: kpi('netRevenue'),
          costsAndExpenses: kpi('costsAndExpenses'),
          cogs: kpi('cogs'),
          opex: kpi('opex'),
          managementResult: kpi('managementResult'),
          collections: cashKpi('collections'),
          payments: cashKpi('payments'),
          intercoNet: cashKpi('intercoNet'),
          netCashMovement: cashKpi('netCashMovement'),
          availableCash: kpi('availableCash'),
          posPending: kpi('posPending'),
          receivables: kpi('receivables'),
          payables: kpi('payables'),
        },
        coverage: cur.coverage,
        rows,
        activities,
        expenseDiffs: [...cats.values()]
          .map((c) => ({ ...c, ...core.compare(c.current, c.previous) }))
          .sort((a, b) => Math.abs(Number(b.difference)) - Math.abs(Number(a.difference))),
        review: { openCount: visibleReviews.length, items: visibleReviews.slice(0, 6).map((i) => ({ id: i.id, kind: i.kind, title: i.title, amount: i.amount?.toFixed(2) ?? null, createdAt: i.createdAt })) },
        sources: sources.filter((s) => inScope(ctx.scope, s.businessId)).map((s) => ({ businessId: s.businessId, kind: s.kind, name: s.name, lastSuccessAt: s.lastSuccessAt, coveredThrough: fmtDate(s.coveredThrough) })),
      };
    });
  }

  /** Veri tamlığı ve güvenilirlik: her işletme ve şube için 11 kontrol; eksik varsa kâr/zarar geçici */
  @CenterStaff()
  @Get('veri-sagligi')
  health(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = PanelQ.parse(raw);
    const f = { businessId: q.businessId, branchId: q.branchId };
    this.reports.assertFilter(ctx, f);
    const period = resolvePeriod(q);
    return this.db.tx(ctx, (tx) => this.reports.dataHealth(tx, ctx.scope, f, period.current, q.today));
  }

  /** Rakamdan kaynak kayda: göstergeyi oluşturan yevmiye kayıtları */
  @CenterStaff()
  @Get('kaynak')
  drill(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = FilterQ.extend({ metric: z.enum(DRILL_METRICS), from: isoDate, to: isoDate, category: z.string().max(60).optional(), page: z.coerce.number().int().min(1).default(1) }).parse(raw);
    const f = { businessId: q.businessId, branchId: q.branchId, activityId: q.activityId };
    this.reports.assertFilter(ctx, f);
    const balance = ['availableCash', 'receivables', 'payables', 'posPending'].includes(q.metric);
    const kinds: Record<string, string[]> = {
      netRevenue: ['REVENUE', 'CONTRA_REVENUE'], cogs: ['COGS'], opex: ['OPEX'], costsAndExpenses: ['COGS', 'OPEX'], category: ['COGS', 'OPEX'],
      collections: ['CASH', 'BANK'], payments: ['CASH', 'BANK'], availableCash: ['CASH', 'BANK'], receivables: ['RECEIVABLE'], payables: ['PAYABLE'], posPending: ['POS_PENDING'],
    };
    const sign = ['netRevenue', 'payables'].includes(q.metric) ? -1 : 1;
    return this.db.tx(ctx, async (tx) => {
      const conds: Prisma.Sql[] = [this.reports.where(ctx.scope, balance ? { ...f, activityId: undefined } : f), Prisma.sql`l.kind::text = ANY(${kinds[q.metric]})`];
      conds.push(balance ? Prisma.sql`l.date <= ${q.to}::date` : Prisma.sql`l.date BETWEEN ${q.from}::date AND ${q.to}::date`);
      if (q.metric === 'collections') conds.push(Prisma.sql`l.amount > 0 AND j.type NOT IN ('TRANSFER','INTERCO_TRANSFER','OPENING')`);
      if (q.metric === 'payments') conds.push(Prisma.sql`l.amount < 0 AND j.type NOT IN ('TRANSFER','INTERCO_TRANSFER','OPENING')`);
      if (q.category) conds.push(Prisma.sql`l.category = ${q.category}`);
      const where = Prisma.join(conds, ' AND ');
      const total = await tx.$queryRaw<{ s: string; n: number }[]>`SELECT COALESCE(SUM(l.amount),0)::text s, COUNT(DISTINCT j.id)::int n FROM journal_line l JOIN journal j ON j.id = l."journalId" WHERE ${where}`;
      const items = await tx.$queryRaw<{ id: string; date: Date; type: string; memo: string | null; businessId: string; branchId: string | null; s: string }[]>`
        SELECT j.id, j.date, j.type, j.memo, MIN(l."businessId"::text) "businessId", MIN(l."branchId"::text) "branchId", SUM(l.amount)::text s
        FROM journal_line l JOIN journal j ON j.id = l."journalId" WHERE ${where} AND ${informalFilter(ctx, 'j')}
        GROUP BY j.id ORDER BY j.date DESC, j.id LIMIT 100 OFFSET ${(q.page - 1) * 100}`;
      // Toplam herkes için aynıdır; izin yoksa belgesiz kasa kayıtları yalnız listeden çıkarılır ve sayısı bildirilir
      const hidden = canSeeInformal(ctx) ? 0 : (await tx.$queryRaw<{ n: number }[]>`SELECT COUNT(DISTINCT j.id)::int n FROM journal_line l JOIN journal j ON j.id = l."journalId" WHERE ${where} AND NOT ${informalFilter(ctx, 'j')}`)[0].n;
      return {
        metric: q.metric,
        hiddenInformal: hidden,
        measure: balance ? 'point_balance' : 'period_total',
        range: { from: balance ? null : q.from, to: q.to },
        total: core.money(total[0].s).times(sign).toFixed(2),
        journalCount: total[0].n,
        items: items.map((i) => ({ id: i.id, date: fmtDate(i.date), type: i.type, memo: i.memo, businessId: i.businessId, branchId: i.branchId, amount: core.money(i.s).times(sign).toFixed(2) })),
      };
    });
  }

  /** Aylık karşılaştırma: son N ay ve seçilen ayın gider kalemleri önceki ayla */
  @CenterStaff()
  @Get('aylik')
  monthly(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = FilterQ.extend({ end: month.optional(), months: z.coerce.number().int().min(2).max(24).default(12) }).parse(raw);
    const f = { businessId: q.businessId, branchId: q.branchId, activityId: q.activityId };
    this.reports.assertFilter(ctx, f);
    const end = q.end ?? core.monthOf(core.todayInTz());
    const months = core.lastNMonths(end, q.months);
    return this.db.tx(ctx, async (tx) => {
      const series = await this.reports.monthly(tx, ctx.scope, f, months);
      const withDiff = series.map((s, i) => {
        const p = series[i - 1];
        return { ...s, revenueChange: p && s.netRevenue !== null && p.netRevenue !== null ? core.compare(s.netRevenue, p.netRevenue) : null, resultChange: p && s.result !== null && p.result !== null ? core.compare(s.result, p.result) : null };
      });
      return { months: withDiff };
    });
  }
}
