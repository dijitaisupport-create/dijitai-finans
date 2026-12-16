import { ForbiddenException, Injectable } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { Tx } from '../common/prisma.service';
import { dateOf } from '../common/validate';
import { AuthContext, inScope, Scope, scopeFilter } from '../auth/context';
import { DataHealthService } from './data-health.service';

export interface ReportFilter {
  businessId?: string;
  /** 'none' = şubesiz (merkez + dağıtılmamış) */
  branchId?: string;
  activityId?: string;
}

const MONEY = ['CASH', 'BANK'];

/** Tek hesaplama motoru: panel, Patron Özeti ve karşılaştırmalar aynı fonksiyonları kullanır */
@Injectable()
export class ReportService {
  constructor(private readonly health: DataHealthService) {}

  /** Veri tamlığı ve güvenilirlik (işletme ve şube bazında) */
  dataHealth(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange, today?: string) {
    return this.health.assess(tx, scope, f, r, today);
  }

  assertFilter(ctx: AuthContext, f: ReportFilter) {
    if (f.businessId && !inScope(ctx.scope, f.businessId) && !(f.branchId && f.branchId !== 'none' && inScope(ctx.scope, f.businessId, f.branchId))) {
      throw new ForbiddenException({ message: 'Seçilen işletme yetki kapsamınız dışında', code: 'OUT_OF_SCOPE' });
    }
    if (f.branchId && f.branchId !== 'none' && !ctx.scope.all && !ctx.scope.branchIds.includes(f.branchId)) {
      // İşletme kapsamı şubeyi de kapsar; şube gerçekten o işletmeye mi bağlı, sorguda businessId filtresiyle sınırlanır
      if (!f.businessId || !ctx.scope.businessIds.includes(f.businessId)) throw new ForbiddenException({ message: 'Seçilen şube yetki kapsamınız dışında', code: 'OUT_OF_SCOPE' });
    }
  }

  where(scope: Scope, f: ReportFilter, alias = 'l'): Prisma.Sql {
    const c: Prisma.Sql[] = [scopeFilter(scope, alias)];
    const col = (n: string) => Prisma.raw(`${alias}."${n}"`);
    if (f.businessId) c.push(Prisma.sql`${col('businessId')} = ${f.businessId}::uuid`);
    if (f.branchId === 'none') c.push(Prisma.sql`${col('branchId')} IS NULL`);
    else if (f.branchId) c.push(Prisma.sql`${col('branchId')} = ${f.branchId}::uuid`);
    if (f.activityId) c.push(Prisma.sql`${col('activityId')} = ${f.activityId}::uuid`);
    return Prisma.join(c, ' AND ');
  }

  async flows(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange): Promise<core.KindTotals> {
    const rows = await tx.$queryRaw<{ kind: string; s: string }[]>`
      SELECT l.kind::text, SUM(l.amount)::text s FROM journal_line l
      WHERE l.date BETWEEN ${r.from}::date AND ${r.to}::date AND ${this.where(scope, f)} GROUP BY l.kind`;
    return Object.fromEntries(rows.map((x) => [x.kind, x.s]));
  }

  async balances(tx: Tx, scope: Scope, f: ReportFilter, asOf: string): Promise<core.KindTotals> {
    // Bakiye ölçülerinde faaliyet boyutu uygulanmaz (nakit faaliyete bölünmez)
    const ff = { ...f, activityId: undefined };
    const rows = await tx.$queryRaw<{ kind: string; s: string }[]>`
      SELECT l.kind::text, SUM(l.amount)::text s FROM journal_line l
      LEFT JOIN money_account a ON a.id = l."moneyAccountId"
      WHERE l.date <= ${asOf}::date AND ${this.where(scope, ff)}
        AND (a.id IS NULL OR a."isAvailable" OR l.kind <> ALL(ARRAY['CASH','BANK']::"LedgerKind"[]))
      GROUP BY l.kind`;
    return Object.fromEntries(rows.map((x) => [x.kind, x.s]));
  }

  /** Tahsilat/ödeme: kasa-banka satırları; iç transfer ve açılış hariç, grup içi transfer ayrı */
  async cashFlows(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange) {
    const ff = { ...f, activityId: undefined };
    const rows = await tx.$queryRaw<{ collections: string; payments: string; interco: string; internal: string }[]>`
      SELECT
        COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0 AND j.type NOT IN ('TRANSFER','INTERCO_TRANSFER','OPENING')), 0)::text collections,
        COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0 AND j.type NOT IN ('TRANSFER','INTERCO_TRANSFER','OPENING')), 0)::text payments,
        COALESCE(SUM(l.amount) FILTER (WHERE j.type = 'INTERCO_TRANSFER'), 0)::text interco,
        COALESCE(SUM(l.amount) FILTER (WHERE j.type = 'TRANSFER'), 0)::text internal
      FROM journal_line l JOIN journal j ON j.id = l."journalId"
      WHERE l.kind::text = ANY(${MONEY}) AND l.date BETWEEN ${r.from}::date AND ${r.to}::date AND ${this.where(scope, ff)}`;
    const x = rows[0];
    const net = core.money(x.collections).minus(x.payments).plus(x.interco).plus(x.internal);
    return { collections: core.money(x.collections).toFixed(2), payments: core.money(x.payments).toFixed(2), intercoNet: core.money(x.interco).toFixed(2), netCashMovement: net.toFixed(2) };
  }

  /** Eksik kaynak kontrolü: gelir üreten işletmenin maliyet kaynağı dönem sonunu kapsamalı */
  async coverage(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange): Promise<core.CoverageInput & { details: { businessId: string; kind: string; coveredThrough: string | null }[] }> {
    const any = await tx.$queryRaw<{ x: number }[]>`SELECT 1 x FROM journal_line l WHERE l.date <= ${r.to}::date AND ${this.where(scope, { ...f, activityId: undefined })} LIMIT 1`;
    if (!any.length) return { costsComplete: false, cashSourcesComplete: false, missingSources: [], details: [], noData: true };
    const revBiz = await tx.$queryRaw<{ businessId: string }[]>`
      SELECT DISTINCT l."businessId" FROM journal_line l WHERE l.kind = 'REVENUE' AND l.date BETWEEN ${r.from}::date AND ${r.to}::date AND ${this.where(scope, f)}`;
    const ids = revBiz.map((b) => b.businessId);
    const sources = await tx.dataSource.findMany({ where: { businessId: { in: ids.length ? ids : ['00000000-0000-0000-0000-000000000000'] } } });
    const biz = await tx.business.findMany({ where: { id: { in: ids } }, select: { id: true, shortName: true } });
    const yesterday = new Date(dateOf(core.todayInTz()).getTime() - 86400000);
    const cashNeed = dateOf(r.to) < yesterday ? dateOf(r.to) : yesterday;
    const missing: string[] = [];
    const details: { businessId: string; kind: string; coveredThrough: string | null }[] = [];
    let costsComplete = true;
    let cashSourcesComplete = true;
    for (const id of ids) {
      const name = biz.find((b) => b.id === id)?.shortName ?? 'İşletme';
      const cost = sources.find((s) => s.businessId === id && s.kind === 'COSTS');
      if (!cost?.coveredThrough || cost.coveredThrough < dateOf(r.to)) {
        costsComplete = false;
        missing.push(`${name} maliyet`);
        details.push({ businessId: id, kind: 'COSTS', coveredThrough: cost?.coveredThrough?.toISOString().slice(0, 10) ?? null });
      }
      const bank = sources.find((s) => s.businessId === id && s.kind === 'BANK');
      if (!bank?.coveredThrough || bank.coveredThrough < cashNeed) {
        cashSourcesComplete = false;
        missing.push(`${name} banka`);
        details.push({ businessId: id, kind: 'BANK', coveredThrough: bank?.coveredThrough?.toISOString().slice(0, 10) ?? null });
      }
    }
    return { costsComplete, cashSourcesComplete, missingSources: missing, details };
  }

  async summary(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange) {
    const [flows, balances, cov, cash] = await Promise.all([this.flows(tx, scope, f, r), this.balances(tx, scope, f, r.to), this.coverage(tx, scope, f, r), this.cashFlows(tx, scope, f, r)]);
    // Veri sağlığı: sonucu etkileyen eksikler (bekleyen onay, işlenmemiş fatura, eksik maaş/kira tahakkuku, satış/maliyet yok)
    const health = cov.noData ? null : await this.health.assess(tx, scope, f, r);
    const coverage = { ...cov, resultGaps: health?.gaps ?? [] };
    return { metrics: core.computeSummary(flows, balances, coverage), coverage, cash };
  }

  /** İşletme/şube satırları: şubesiz merkez ve dağıtılmamış ayrı satırlar */
  async breakdown(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange) {
    const rows = await tx.$queryRaw<{ businessId: string; branchId: string | null; allocation: string | null; kind: string; s: string }[]>`
      SELECT l."businessId", l."branchId", l.allocation, l.kind::text, SUM(l.amount)::text s FROM journal_line l
      WHERE l.date BETWEEN ${r.from}::date AND ${r.to}::date AND ${this.where(scope, f)}
        AND l.kind::text = ANY(${['REVENUE', 'CONTRA_REVENUE', 'COGS', 'OPEX']})
      GROUP BY 1, 2, 3, 4`;
    const key = (x: { businessId: string; branchId: string | null; allocation: string | null }) => `${x.businessId}|${x.branchId ?? x.allocation}`;
    const map = new Map<string, { businessId: string; branchId: string | null; allocation: string | null; t: core.KindTotals }>();
    for (const x of rows) {
      const k = key(x);
      if (!map.has(k)) map.set(k, { businessId: x.businessId, branchId: x.branchId, allocation: x.allocation, t: {} });
      map.get(k)!.t[x.kind as core.LedgerKind] = x.s;
    }
    return [...map.values()].map((v) => {
      const m = core.computeSummary(v.t, {}, { costsComplete: true, cashSourcesComplete: true });
      return { businessId: v.businessId, branchId: v.branchId, allocation: v.allocation, netRevenue: m.netRevenue.value!, cogs: m.cogs.value!, opex: m.opex.value!, result: m.managementResult.value! };
    });
  }

  async byActivity(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange) {
    const rows = await tx.$queryRaw<{ activityId: string | null; net: string }[]>`
      SELECT l."activityId", (-SUM(l.amount))::text net FROM journal_line l
      WHERE l.date BETWEEN ${r.from}::date AND ${r.to}::date AND ${this.where(scope, f)} AND l.kind IN ('REVENUE','CONTRA_REVENUE')
      GROUP BY 1 ORDER BY 2 DESC`;
    return rows.map((x) => ({ activityId: x.activityId, netRevenue: core.money(x.net).toFixed(2) }));
  }

  async expenseByCategory(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange) {
    const rows = await tx.$queryRaw<{ kind: string; category: string | null; s: string }[]>`
      SELECT l.kind::text, l.category, SUM(l.amount)::text s FROM journal_line l
      WHERE l.date BETWEEN ${r.from}::date AND ${r.to}::date AND ${this.where(scope, f)} AND l.kind IN ('COGS','OPEX')
      GROUP BY 1, 2`;
    return rows.map((x) => ({ kind: x.kind, category: x.category ?? 'Kategorisiz', amount: core.money(x.s).toFixed(2) }));
  }

  /** Aylık seri. Veri ve kaynak yoksa ay "eksik" işaretlenir, sıfırla doldurulmaz. */
  async monthly(tx: Tx, scope: Scope, f: ReportFilter, months: string[]) {
    const first = core.monthRange(months[0]).from;
    const last = core.monthRange(months[months.length - 1]).to;
    const rows = await tx.$queryRaw<{ m: string; kind: string; s: string }[]>`
      SELECT to_char(l.date, 'YYYY-MM') m, l.kind::text, SUM(l.amount)::text s FROM journal_line l
      WHERE l.date BETWEEN ${first}::date AND ${last}::date AND ${this.where(scope, f)}
      GROUP BY 1, 2`;
    const out = [];
    for (const m of months) {
      const t: core.KindTotals = {};
      for (const x of rows.filter((x) => x.m === m)) t[x.kind as core.LedgerKind] = x.s;
      const range = core.monthRange(m);
      const today = core.todayInTz();
      const effective = range.to > today ? { from: range.from, to: today } : range;
      const hasData = rows.some((x) => x.m === m);
      const cov = hasData ? await this.coverage(tx, scope, f, effective) : null;
      const s = core.computeSummary(t, {}, cov ?? { costsComplete: false, cashSourcesComplete: false });
      out.push({
        month: m,
        partial: range.to > today,
        status: !hasData ? 'missing' : s.managementResult.status,
        netRevenue: hasData ? s.netRevenue.value : null,
        cogs: hasData ? s.cogs.value : null,
        opex: hasData ? s.opex.value : null,
        result: hasData ? s.managementResult.value : null,
        missingSources: cov?.missingSources ?? [],
      });
    }
    return out;
  }
}
