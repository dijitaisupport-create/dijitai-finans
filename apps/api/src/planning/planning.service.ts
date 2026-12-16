import { Injectable } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { AuthContext, canSeeBusiness, hasPermission, inScope, Scope } from '../auth/context';
import { ForecastController } from '../forecast/forecast.controller';
import { ReportService } from '../reports/report.service';
import { budgetCompare } from '../budget/budget.controller';

/** Faaliyet dışı nakit hareketleri: finansman ve ortak hareketleri (faaliyet tahsilatı/ödemesi sayılmaz) */
export const FINANCING_TYPES = ['LOAN_DISBURSEMENT', 'LOAN_PAYMENT', 'OWNER_CONTRIBUTION', 'OWNER_DRAW', 'EMPLOYEE_ADVANCE', 'ADVANCE_REPAYMENT', ...core.PARTNER_MOVES];
/** Nakit akışına girmeyen hesaplar arası hareketler ve açılış */
const NEUTRAL_TYPES = ['TRANSFER', 'INTERCO_TRANSFER', 'OPENING'];
/** Varsayılan değişken gider kalemleri (maliyet davranışı tanımlanmamışsa) */
const DEFAULT_VARIABLE = ['pos komisyonu'];
const SALARY_RE = /maaş|personel|ücret|sgk/i;
const RENT_RE = /kira/i;

export type Filter = { businessId?: string; branchId?: string };
type Money = core.Decimal;

const z0 = () => core.money(0);
const s2 = (d: Money) => d.toFixed(2);
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * Finansal planlama: gerçekleşen/beklenen finans, finansal takvim, başa baş, senaryo tabanı ve karşılaştırmalar.
 * İkinci hesap motoru değildir: nakit beklentileri nakit tahmininden (ForecastController.compute), kâr ölçüleri
 * defter satırlarından aynı kurallarla gelir. Hiçbir metot finansal kayıt yazmaz.
 */
@Injectable()
export class PlanningService {
  private readonly forecast: ForecastController;
  constructor(
    private readonly db: PrismaService,
    private readonly reports: ReportService,
  ) {
    this.forecast = new ForecastController(db);
  }

  assertFilter(ctx: AuthContext, f: Filter) {
    if (f.branchId && !f.businessId) throw new DomainError('Şube için işletmeyi de seçin', 'BUSINESS_REQUIRED');
    this.reports.assertFilter(ctx, f);
  }

  private where(scope: Scope, f: Filter, alias = 'l') {
    return this.reports.where(scope, f, alias);
  }

  /** Gerçekleşen nakit akışı (açılış ve hesaplar arası transfer hariç), faaliyet ve finansman ayrı */
  async realizedFlows(tx: Tx, scope: Scope, f: Filter, from: string, to: string) {
    // Grup görünümünde işletmeler arası transfer iki tarafta da göründüğü için akışı şişirir: hariç tutulur.
    // Tek işletme görünümünde gerçek nakit giriş/çıkışıdır: finansman satırında gösterilir (faaliyet sayılmaz).
    const single = !!f.businessId;
    const neutral = single ? NEUTRAL_TYPES.filter((x) => x !== 'INTERCO_TRANSFER') : NEUTRAL_TYPES;
    const financing = single ? [...FINANCING_TYPES, 'INTERCO_TRANSFER'] : FINANCING_TYPES;
    const rows = await tx.$queryRaw<{ opIn: string; opOut: string; finIn: string; finOut: string }[]>`
      SELECT
        COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0 AND NOT (t.type = ANY(${financing}))), 0)::text "opIn",
        COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0 AND NOT (t.type = ANY(${financing}))), 0)::text "opOut",
        COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0 AND t.type = ANY(${financing})), 0)::text "finIn",
        COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0 AND t.type = ANY(${financing})), 0)::text "finOut"
      FROM journal_line l JOIN journal j ON j.id = l."journalId"
      LEFT JOIN journal o ON o.id = j."reversalOfId"
      CROSS JOIN LATERAL (SELECT COALESCE(o.type, j.type) AS type) t
      JOIN money_account a ON a.id = l."moneyAccountId"
      WHERE l.kind IN ('CASH','BANK') AND a.currency = 'TRY' AND l.date BETWEEN ${from}::date AND ${to}::date
        AND NOT (t.type = ANY(${neutral})) AND ${this.where(scope, { ...f })}`;
    const r = rows[0];
    return { operatingIn: core.money(r.opIn), operatingOut: core.money(r.opOut), financingIn: core.money(r.finIn), financingOut: core.money(r.finOut) };
  }

  /**
   * 1) Gerçekleşen ve beklenen finans (içinde bulunulan ay). Gerçekleşen = ay başından bugüne kasa/banka hareketleri;
   * kesin gelecek = kayıtlı vadeli alacak/borç ve kredi taksitleri; tahmini = kaydı olmayan beklenenler (kira, masraf kartı,
   * maaş, POS geçişi). Vadesi geçmiş açık kalemler ayrı gösterilir ve dönem sonu tahminine katılmaz.
   */
  async status(ctx: AuthContext, f: Filter) {
    this.assertFilter(ctx, f);
    if (f.branchId) throw new DomainError('Nakit durumu işletme veya grup düzeyindedir', 'BRANCH_NOT_SUPPORTED');
    const today = core.todayInTz();
    const m = today.slice(0, 7);
    const end = monthEnd(m);
    const fc = await this.forecast.compute(ctx, f.businessId ? { businessId: f.businessId } : {}, [Math.max(1, dayDiff(today, end))]);
    const flows = await this.db.tx(ctx, (tx) => this.realizedFlows(tx, ctx.scope, f, `${m}-01`, today));
    const upto = fc.allItems.filter((i) => i.date > today && i.date <= end);
    const sum = (c: 'FIRM' | 'ESTIMATED', dir: 1 | -1) => upto.filter((i) => i.certainty === c && core.money(i.amount).times(dir).gt(0)).reduce((s, i) => s.plus(core.money(i.amount).abs()), z0());
    // Bugüne vadeli kalemler henüz gerçekleşmediyse "bugün beklenen"dir; gün içinde girilebilir, tahmine dahil edilir
    const todayItems = fc.allItems.filter((i) => i.date === today);
    const tSum = (c: 'FIRM' | 'ESTIMATED', dir: 1 | -1) => todayItems.filter((i) => i.certainty === c && core.money(i.amount).times(dir).gt(0)).reduce((s, i) => s.plus(core.money(i.amount).abs()), z0());
    const firmIn = sum('FIRM', 1).plus(tSum('FIRM', 1));
    const firmOut = sum('FIRM', -1).plus(tSum('FIRM', -1));
    const estIn = sum('ESTIMATED', 1).plus(tSum('ESTIMATED', 1));
    const estOut = sum('ESTIMATED', -1).plus(tSum('ESTIMATED', -1));
    const cash = core.money(fc.opening);
    return {
      today, month: m, periodEnd: end,
      realized: {
        operatingIn: s2(flows.operatingIn), operatingOut: s2(flows.operatingOut),
        financingIn: s2(flows.financingIn), financingOut: s2(flows.financingOut),
        note: 'Açılış bakiyeleri ve hesaplar arası transferler hariç; kredi, ortak ve avans hareketleri finansman satırındadır.',
      },
      currentCash: s2(cash),
      expected: {
        firm: { inflow: s2(firmIn), outflow: s2(firmOut) },
        estimated: { inflow: s2(estIn), outflow: s2(estOut) },
      },
      overdue: fc.overdueTotals,
      periodEndCash: {
        firmOnly: s2(cash.plus(firmIn).minus(firmOut)),
        withEstimates: s2(cash.plus(firmIn).minus(firmOut).plus(estIn).minus(estOut)),
      },
      salaryIncluded: fc.salaryIncluded,
      gaps: fc.gaps,
    };
  }

  /** 2) Finansal takvim: gün/hafta/ay; her günün tahmini kapanışı ve nakit açığı */
  async calendar(ctx: AuthContext, f: Filter & { view: 'day' | 'week' | 'month'; days?: number }) {
    this.assertFilter(ctx, f);
    if (f.branchId) throw new DomainError('Finansal takvim işletme veya grup düzeyindedir', 'BRANCH_NOT_SUPPORTED');
    const today = core.todayInTz();
    const days = f.days ?? (f.view === 'day' ? 31 : f.view === 'week' ? 84 : 180);
    const fc = await this.forecast.compute(ctx, f.businessId ? { businessId: f.businessId } : {}, [days]);
    const items = fc.allItems.map((i) => ({ date: i.date, amount: i.amount, certainty: i.certainty as 'FIRM' | 'ESTIMATED', type: i.type as core.CalendarType }));
    const dayRows = core.cashCalendar(fc.opening, items, today, days);
    const firstGap = dayRows.find((d) => d.gap)?.date ?? null;
    const lowest = dayRows.reduce<core.CalendarDay | null>((m, d) => (!m || core.money(d.closing).lt(m.closing) ? d : m), null);
    const bucketKey = (d: string) => {
      if (f.view === 'day') return d;
      if (f.view === 'month') return d.slice(0, 7);
      const t = Date.parse(`${d}T00:00:00Z`) / 86400000;
      const dow = (new Date(t * 86400000).getUTCDay() + 6) % 7;
      return new Date((t - dow) * 86400000).toISOString().slice(0, 10);
    };
    const buckets = new Map<string, { key: string; from: string; to: string; opening: string; inflow: Money; outflow: Money; closing: string; firmClosing: string; minClosing: Money; gapDays: number; byType: Map<string, Money> }>();
    for (const d of dayRows) {
      const k = bucketKey(d.date);
      let b = buckets.get(k);
      if (!b) { b = { key: k, from: d.date, to: d.date, opening: d.opening, inflow: z0(), outflow: z0(), closing: d.closing, firmClosing: d.firmClosing, minClosing: core.money(d.closing), gapDays: 0, byType: new Map() }; buckets.set(k, b); }
      b.to = d.date;
      b.inflow = b.inflow.plus(d.inflow);
      b.outflow = b.outflow.plus(d.outflow);
      b.closing = d.closing;
      b.firmClosing = d.firmClosing;
      if (core.money(d.closing).lt(b.minClosing)) b.minClosing = core.money(d.closing);
      if (d.gap) b.gapDays++;
      for (const [t, v] of Object.entries(d.byType)) b.byType.set(t, (b.byType.get(t) ?? z0()).plus(v!));
    }
    const typeTotals = new Map<string, { inflow: Money; outflow: Money; count: number }>();
    for (const i of items) {
      const t = typeTotals.get(i.type) ?? { inflow: z0(), outflow: z0(), count: 0 };
      const a = core.money(i.amount);
      if (a.gt(0)) t.inflow = t.inflow.plus(a); else t.outflow = t.outflow.plus(a.abs());
      t.count++;
      typeTotals.set(i.type, t);
    }
    return {
      today, view: f.view, days, opening: core.money(fc.opening).toFixed(2),
      firstGapDate: firstGap,
      lowest: lowest ? { date: lowest.date, closing: lowest.closing } : null,
      periods: [...buckets.values()].map((b) => ({
        key: b.key, from: b.from, to: b.to, opening: b.opening, inflow: s2(b.inflow), outflow: s2(b.outflow), closing: b.closing, firmClosing: b.firmClosing,
        lowestClosing: s2(b.minClosing), gapDays: b.gapDays,
        byType: Object.fromEntries([...b.byType].map(([t, v]) => [t, s2(v)])),
      })),
      types: core.CALENDAR_TYPES.filter((t) => typeTotals.has(t)).map((t) => ({ type: t, inflow: s2(typeTotals.get(t)!.inflow), outflow: s2(typeTotals.get(t)!.outflow), count: typeTotals.get(t)!.count })),
      overdue: fc.overdueTotals,
      salaryIncluded: fc.salaryIncluded,
      gaps: fc.gaps,
    };
  }

  /** Maliyet davranışı: kalem → sabit/değişken (tanımsız gider kalemi sabit, SMM ve POS komisyonu değişken varsayılır) */
  async behaviors(tx: Tx) {
    const rows = await tx.costBehavior.findMany();
    return new Map(rows.map((r) => [r.category.toLocaleLowerCase('tr-TR'), r.behavior as 'FIXED' | 'VARIABLE']));
  }

  /** Dönemin gelir/gider ayrıştırması (tahakkuk esaslı defter satırları) */
  async pnlParts(tx: Tx, scope: Scope, f: Filter, from: string, to: string, opts: { payroll: boolean }) {
    const rows = await tx.$queryRaw<{ kind: string; category: string | null; amount: core.Decimal }[]>`
      SELECT l.kind::text AS kind, l.category, SUM(l.amount) AS amount FROM journal_line l
      WHERE l.kind IN ('REVENUE','CONTRA_REVENUE','COGS','OPEX') AND l.date BETWEEN ${from}::date AND ${to}::date AND ${this.where(scope, f)}
      GROUP BY 1, 2`;
    const days = await tx.$queryRaw<{ n: number }[]>`
      SELECT COUNT(DISTINCT l.date)::int n FROM journal_line l WHERE l.kind = 'REVENUE' AND l.date BETWEEN ${from}::date AND ${to}::date AND ${this.where(scope, f)}`;
    const beh = await this.behaviors(tx);
    let revenue = z0(), cogs = z0(), varOpex = z0(), fixed = z0(), salaries = z0(), rent = z0();
    const variableCats: string[] = [];
    for (const r of rows) {
      const a = core.money(r.amount.toString());
      if (r.kind === 'REVENUE' || r.kind === 'CONTRA_REVENUE') { revenue = revenue.minus(a); continue; }
      if (r.kind === 'COGS') { cogs = cogs.plus(a); continue; }
      const cat = (r.category ?? '').toLocaleLowerCase('tr-TR');
      const b = beh.get(cat) ?? (DEFAULT_VARIABLE.includes(cat) ? 'VARIABLE' : 'FIXED');
      if (b === 'VARIABLE') { varOpex = varOpex.plus(a); if (r.category) variableCats.push(r.category); continue; }
      fixed = fixed.plus(a);
      if (opts.payroll && SALARY_RE.test(cat)) salaries = salaries.plus(a);
      else if (RENT_RE.test(cat)) rent = rent.plus(a);
    }
    return { revenue, cogs, variableOpex: varOpex, fixed, salaries, rent, otherFixed: fixed.minus(salaries).minus(rent), salesDays: days[0]?.n ?? 0, variableCats };
  }

  /** 3) Başa baş: seçilen ay; işletme veya şube kırılımı */
  async breakEven(ctx: AuthContext, f: Filter & { month: string; by: 'business' | 'branch' }) {
    this.assertFilter(ctx, f);
    const from = `${f.month}-01`;
    const to = monthEnd(f.month);
    const today = core.todayInTz();
    const until = to < today ? to : today;
    if (from > today) throw new DomainError('Gelecek ay için başa baş hesaplanmaz; senaryo kullanın', 'FUTURE_PERIOD');
    const days = dayDiff(from, until) + 1;
    return this.db.tx(ctx, async (tx) => {
      const units = await this.units(tx, ctx, f, f.by, until);
      const r: core.DateRange = { from, to: until };
      const calc = async (uf: Filter) => {
        const p = await this.pnlParts(tx, ctx.scope, uf, from, until, { payroll: true });
        const cov = await this.reports.coverage(tx, ctx.scope, uf, r);
        const variable = p.cogs.plus(p.variableOpex);
        const res = core.breakEven({ netRevenue: p.revenue, variableCosts: variable, fixedCosts: p.fixed, days, salesDays: p.salesDays, costsComplete: !!cov.costsComplete && !p.cogs.isZero() });
        const missing = [...(cov.missingSources ?? [])];
        if (p.revenue.gt(0) && p.cogs.isZero()) missing.push('Satılan ürün/hizmet maliyeti kaydı yok');
        return {
          netRevenue: s2(p.revenue), variableCosts: s2(variable), fixedCosts: s2(p.fixed), salesDays: p.salesDays,
          ...res,
          status: missing.length && res.status === 'final' ? 'provisional' : res.status,
          reason: missing.length && res.status !== 'not_computable' ? 'Maliyet verisi eksik: başa baş tahmini kesin değil.' : res.reason,
          missing,
        };
      };
      const items = [];
      for (const u of units) items.push({ ...u, ...(await calc(u.filter)), filter: undefined });
      const total = await calc({ businessId: f.businessId, branchId: f.branchId });
      return { month: f.month, from, to: until, days, partial: until < to, by: f.by, total, items };
    });
  }

  /** Kırılım birimleri: kapsamdaki işletmeler veya şubeler (seçilen işletme/şube ile sınırlı) */
  async units(tx: Tx, ctx: AuthContext, f: Filter, by: 'business' | 'branch', asOf: string) {
    if (by === 'business') {
      const biz = await tx.business.findMany({ select: { id: true, shortName: true }, orderBy: { shortName: 'asc' } });
      return biz.filter((b) => canSeeBusiness(ctx.scope, b.id) && (!f.businessId || b.id === f.businessId)).map((b) => ({ id: b.id, name: b.shortName, businessId: b.id, branchId: null as string | null, filter: { businessId: b.id } as Filter }));
    }
    const asg = await tx.branchAssignment.findMany({ where: { validFrom: { lte: new Date(`${asOf}T00:00:00Z`) }, OR: [{ validTo: null }, { validTo: { gte: new Date(`${asOf}T00:00:00Z`) } }] } });
    const names = new Map((await tx.branch.findMany({ where: { id: { in: asg.map((a) => a.branchId) } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    return asg
      .map((a) => ({ ...a, branch: { name: names.get(a.branchId) ?? '' } }))
      .filter((a) => inScope(ctx.scope, a.businessId, a.branchId) && (!f.businessId || a.businessId === f.businessId) && (!f.branchId || a.branchId === f.branchId))
      .sort((a, b) => a.branch.name.localeCompare(b.branch.name, 'tr'))
      .map((a) => ({ id: a.branchId, name: a.branch.name, businessId: a.businessId, branchId: a.branchId as string | null, filter: { businessId: a.businessId, branchId: a.branchId } as Filter }));
  }

  /** 5) Senaryo tabanı: son 3 tamamlanmış ayın aylık ortalaması ve bugünkü kullanılabilir nakit */
  async scenarioBase(ctx: AuthContext, f: Filter) {
    this.assertFilter(ctx, f);
    const today = core.todayInTz();
    const r = core.compareRange('last3', today);
    const payroll = hasPermission(ctx, 'payroll');
    const fc = await this.forecast.compute(ctx, f.businessId ? { businessId: f.businessId } : {}, [1]);
    return this.db.tx(ctx, async (tx) => {
      const p = await this.pnlParts(tx, ctx.scope, f, r.from, r.to, { payroll });
      const months = await tx.$queryRaw<{ n: number }[]>`
        SELECT COUNT(DISTINCT date_trunc('month', l.date))::int n FROM journal_line l WHERE l.kind = 'REVENUE' AND l.date BETWEEN ${r.from}::date AND ${r.to}::date AND ${this.where(ctx.scope, f)}`;
      const n = months[0]?.n ?? 0;
      const avg = (d: Money) => (n ? d.div(n).toDecimalPlaces(2) : z0());
      const cov = await this.reports.coverage(tx, ctx.scope, f, { from: r.from, to: r.to });
      const notes: string[] = [];
      if (n < 3) notes.push(n ? `Yalnız ${n} ayın satış verisi var; ortalama daha az güvenilir.` : 'Son 3 ayda satış verisi yok; senaryo tabanı boş, değerleri elle girin.');
      if (!payroll) notes.push('Bordro izniniz olmadığı için maaşlar diğer sabit giderlerin içindedir; maaş artışı senaryosu uygulanamaz.');
      if (!cov.costsComplete) notes.push('Maliyet verisi eksik: senaryo sonuçları kesin değildir.');
      return {
        period: { from: r.from, to: r.to, monthsWithSales: n },
        base: {
          revenue: s2(avg(p.revenue)), variableCosts: s2(avg(p.cogs.plus(p.variableOpex))), salaries: s2(avg(p.salaries)), rent: s2(avg(p.rent)), otherFixed: s2(avg(p.otherFixed)),
          openingCash: core.money(fc.opening).toFixed(2),
        },
        salarySeparated: payroll,
        costsComplete: !!cov.costsComplete,
        notes,
      };
    });
  }

  /** 7) Gelişmiş karşılaştırma: dönem ön ayarı + işletme/şube yan yana; yanıltıcı yüzde üretilmez */
  async compare(ctx: AuthContext, f: Filter & { preset: core.ComparePreset; from?: string; to?: string; by: 'business' | 'branch' }) {
    this.assertFilter(ctx, f);
    const today = core.todayInTz();
    let range: core.CompareRange;
    try {
      range = core.compareRange(f.preset, today, f.from && f.to ? { from: f.from, to: f.to } : undefined);
    } catch (e) {
      throw new DomainError((e as Error).message, 'RANGE');
    }
    if (range.days > 400) throw new DomainError('Aralık en fazla 400 gün olabilir', 'RANGE');
    if (range.to > today) range = { ...range, to: today };
    return this.db.tx(ctx, async (tx) => {
      const units = await this.units(tx, ctx, f, f.by, range.to);
      const measure = async (uf: Filter) => {
        const [cur, prev] = await Promise.all([this.pnlParts(tx, ctx.scope, uf, range.from, range.to, { payroll: false }), this.pnlParts(tx, ctx.scope, uf, range.previousFrom, range.previousTo, { payroll: false })]);
        const first = await tx.$queryRaw<{ d: Date | null }[]>`SELECT MIN(l.date) d FROM journal_line l WHERE l.kind = 'REVENUE' AND ${this.where(ctx.scope, uf)}`;
        const firstDay = first[0]?.d ? first[0].d.toISOString().slice(0, 10) : null;
        const cost = (p: typeof cur) => p.cogs.plus(p.variableOpex).plus(p.fixed);
        const res = (p: typeof cur) => p.revenue.minus(cost(p));
        const cmp = (a: Money, b: Money) => core.fairCompare({ value: a, activeDays: cur.salesDays, firstDay }, { value: b, activeDays: prev.salesDays }, range);
        return {
          firstSaleDate: firstDay,
          salesDays: { current: cur.salesDays, previous: prev.salesDays },
          netRevenue: cmp(cur.revenue, prev.revenue),
          costs: cmp(cost(cur), cost(prev)),
          result: { current: s2(res(cur)), previous: prev.salesDays ? s2(res(prev)) : null },
        };
      };
      const items = [];
      for (const u of units) items.push({ id: u.id, name: u.name, businessId: u.businessId, branchId: u.branchId, ...(await measure(u.filter)) });
      const total = await measure({ businessId: f.businessId, branchId: f.branchId });
      return { range, by: f.by, total, items, note: 'Tutarlar tahakkuk esaslıdır (KDV hariç defter tutarları). Önceki dönemde veri yoksa veya birim dönem içinde başladıysa yüzde verilmez.' };
    });
  }

  /**
   * 9) Patron Özeti planlama bölümü: yalnız toplamlar. Kalem adı, cari, kişi, açıklama, tekil kayıt dönmez. Nakit beklentisi
   * maaşları da içerir (aksi hâlde nakit riski olduğundan iyi görünür) ama maaş tutarı ayrı gösterilmez: takvimde maaş,
   * SGK ve vergi "Personel, SGK ve vergi" olarak birleşik verilir.
   */
  async ownerPlan(ctx: AuthContext, f: Filter) {
    this.assertFilter(ctx, f);
    if (f.branchId) throw new DomainError('Planlama özeti işletme veya grup düzeyindedir', 'BRANCH_NOT_SUPPORTED');
    const today = core.todayInTz();
    const m = today.slice(0, 7);
    const agg: AuthContext = { ...ctx, permissions: Array.from(new Set([...ctx.permissions, 'payroll' as const])) };
    const [st, cal] = [await this.status(agg, f), await this.calendar(agg, { ...f, view: 'week', days: 30 })];
    const MERGE: Record<string, string> = { SALARY: 'PEOPLE_TAX', SGK: 'PEOPLE_TAX', TAX: 'PEOPLE_TAX' };
    const types = new Map<string, { inflow: Money; outflow: Money }>();
    for (const t of cal.types) {
      const k = MERGE[t.type] ?? t.type;
      const x = types.get(k) ?? { inflow: z0(), outflow: z0() };
      types.set(k, { inflow: x.inflow.plus(t.inflow), outflow: x.outflow.plus(t.outflow) });
    }
    const week = cal.periods.slice(0, 5).map((p) => ({ from: p.from, to: p.to, inflow: p.inflow, outflow: p.outflow, closing: p.closing, gapDays: p.gapDays }));
    const extra = await this.db.tx(ctx, async (tx) => {
      const units = await this.units(tx, ctx, f, 'business', today);
      const ids = units.map((u) => u.businessId);
      const b = ids.length ? await budgetCompare(tx, ids, m, null, today) : null;
      return { budget: b };
    });
    const prevM = core.addMonths(m, -1);
    const be = await this.breakEven(ctx, { ...f, month: prevM, by: 'business' });
    const cmp = await this.compare(ctx, { ...f, preset: 'month', by: 'branch' });
    const day = Number(today.slice(8, 10));
    const mtdRevenue = cmp.total.netRevenue.current;
    // Bugüne kadarki hedef: geçen ayın başa baş cirosu bu ayın geçen gün oranıyla (takvim) orantılanır
    const daysInMonth = Number(monthEnd(m).slice(8, 10));
    const beTarget = be.total.monthlyTarget ? core.money(be.total.monthlyTarget).times(day).div(daysInMonth) : null;
    const b = extra.budget;
    return {
      today, month: m,
      realized: { inflow: st.realized.operatingIn, outflow: st.realized.operatingOut, financingIn: st.realized.financingIn, financingOut: st.realized.financingOut },
      expected: st.expected,
      overdue: { inflow: st.overdue.inflow, outflow: st.overdue.outflow },
      currentCash: st.currentCash,
      periodEndCash: st.periodEndCash,
      cashRisk: {
        firstGapDate: cal.firstGapDate,
        lowest: cal.lowest,
        level: cal.firstGapDate ? (cal.firstGapDate <= core.addDays(today, 7) ? 'high' : 'medium') : core.money(st.periodEndCash.withEstimates).lt(0) ? 'medium' : 'low',
      },
      calendar: { weeks: week, types: [...types].map(([type, v]) => ({ type, inflow: s2(v.inflow), outflow: s2(v.outflow) })) },
      targets: {
        budget: b && b.hasBudget ? { revenueBudget: b.totals.revenue.budget, revenueActual: b.totals.revenue.actual, revenueExpectedMonthEnd: b.totals.revenue.expectedMonthEnd, expenseBudget: b.totals.expenses.budget, expenseActual: b.totals.expenses.actual, expenseExpectedMonthEnd: b.totals.expenses.expectedMonthEnd } : null,
        breakEven: be.total.status === 'not_computable' ? null : { basedOn: prevM, status: be.total.status, dailyTarget: be.total.dailyTarget, targetToDate: beTarget ? s2(beTarget) : null, actualToDate: mtdRevenue, achievedPct: beTarget && beTarget.gt(0) ? core.money(mtdRevenue).div(beTarget).times(100).toFixed(0) : null },
      },
      branches: cmp.items.map((i) => ({ branchId: i.branchId, businessId: i.businessId, name: i.name, netRevenue: i.netRevenue.current, previous: i.netRevenue.previous, percent: i.netRevenue.percent, comparable: i.netRevenue.comparable, result: i.result.current })),
      notes: ['Gerçekleşen, kesin ve tahmini tutarlar ayrıdır.', 'Nakit beklentisi personel ödemelerini içerir; ayrıntı gösterilmez.'],
    };
  }

  /** Senaryo karşılaştırması için gerçek kayıtlara dokunmayan hesap */
  simulate(base: core.ScenarioBase, params: core.ScenarioParams) {
    return core.simulateScenario(base, params);
  }
}


