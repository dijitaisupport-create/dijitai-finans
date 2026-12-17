import { Decimal, money, MoneyInput } from './money';
import { addDays } from './forecast';
import type { JournalDraft } from './ledger';

// ---------------------------------------------------------------- Ortaklar ve sermaye

export const PARTNER_MOVES = [
  'PARTNER_CAPITAL',
  'PARTNER_DEPOSIT',
  'PARTNER_WITHDRAWAL',
  'PROFIT_DISTRIBUTION',
  // Paket 09.17
  'PARTNER_DEBT_REPAYMENT',
  'PAID_FOR_PARTNER',
  'PARTNER_PAID_FOR_COMPANY',
  'EXPENSE_REIMBURSEMENT',
  'PARTNER_ADVANCE',
  'DIVIDEND_PAYMENT',
] as const;
export type PartnerMove = (typeof PARTNER_MOVES)[number];

/** Ortak hareketinin nakit yönü: OUT_DIRECT ortağa doğrudan, OUT_THIRD_PARTY ortak adına üçüncü kişiye, IN ortaktan giriş, NONE nakitsiz */
export type PartnerCashFlow = 'OUT_DIRECT' | 'OUT_THIRD_PARTY' | 'IN' | 'NONE';
export const PARTNER_MOVE_FLOW: Record<PartnerMove, PartnerCashFlow> = {
  PARTNER_CAPITAL: 'IN',
  PARTNER_DEPOSIT: 'IN',
  PARTNER_WITHDRAWAL: 'OUT_DIRECT',
  PROFIT_DISTRIBUTION: 'NONE',
  PARTNER_DEBT_REPAYMENT: 'OUT_DIRECT',
  PAID_FOR_PARTNER: 'OUT_THIRD_PARTY',
  PARTNER_PAID_FOR_COMPANY: 'NONE',
  EXPENSE_REIMBURSEMENT: 'OUT_DIRECT',
  PARTNER_ADVANCE: 'OUT_DIRECT',
  DIVIDEND_PAYMENT: 'OUT_DIRECT',
};

/**
 * Ortak hareketleri (hiçbiri faaliyet geliri değildir; yalnız ortağın şirket adına ödediği GİDER şirketin gerçek gideridir):
 * - PARTNER_CAPITAL: sermaye girişi. Borç kasa/banka, alacak EQUITY (sermaye).
 * - PARTNER_DEPOSIT: ortak şirkete para yatırdı (ortağa borç). Borç kasa/banka, alacak PARTNER.
 * - PARTNER_WITHDRAWAL: ortak şirketten para çekti. Borç PARTNER, alacak kasa/banka.
 * - PROFIT_DISTRIBUTION: kâr dağıtım kararı (nakit hareketi yok). Borç EQUITY (dağıtılan kâr), alacak PARTNER (ortağa borç).
 * - PARTNER_DEBT_REPAYMENT: şirketin ortağa olan borcunun geri ödenmesi. Borç PARTNER, alacak kasa/banka.
 * - PAID_FOR_PARTNER: ortak adına üçüncü kişiye ödeme (ortağın kişisel harcaması; şirket gideri DEĞİL). Borç PARTNER, alacak kasa/banka.
 * - PARTNER_PAID_FOR_COMPANY: ortağın şirket adına cebinden yaptığı ödeme. Gider/maliyet ise borç OPEX/COGS (tek kez gider),
 *   tedarikçi borcu ise borç PAYABLE; alacak PARTNER (şirketin ortağa borcu). Şirket kasası değişmez.
 * - EXPENSE_REIMBURSEMENT: ortağın şirket adına yaptığı harcamanın iadesi (gider ilk kayıtta tanındı; tekrar gider yazılmaz).
 *   Borç PARTNER, alacak kasa/banka.
 * - PARTNER_ADVANCE: ortağa verilen avans (ortaktan alacak). Borç PARTNER, alacak kasa/banka.
 * - DIVIDEND_PAYMENT: kararlaştırılmış kâr payının ödenmesi. Borç PARTNER, alacak kasa/banka.
 */
export function partnerMove(p: {
  type: PartnerMove;
  businessId: string;
  date: string;
  amount: MoneyInput;
  moneyAccount?: { key: string; kind: 'CASH' | 'BANK' } | null;
  /** PARTNER_PAID_FOR_COMPANY: ödenen şey (gider/maliyet kalemi veya tedarikçi borcu) */
  target?: { kind: 'OPEX' | 'COGS'; category: string; branchId?: string | null } | { kind: 'PAYABLE' } | null;
}): JournalDraft {
  const a = money(p.amount);
  if (a.lte(0)) throw new Error('Tutar sıfırdan büyük olmalı');
  const amt = a.toFixed(2);
  const neg = a.neg().toFixed(2);
  const b = p.businessId;
  const cash = (amount: string) => {
    if (!p.moneyAccount) throw new Error('Kasa veya banka hesabı seçin');
    return { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: b, amount };
  };
  const partner = (amount: string) => ({ accountKey: 'PARTNER', kind: 'PARTNER' as const, businessId: b, amount, category: 'Ortak cari' });
  switch (p.type) {
    case 'PARTNER_CAPITAL':
      return { type: p.type, date: p.date, lines: [cash(amt), { accountKey: 'EQUITY', kind: 'EQUITY', businessId: b, amount: neg, category: 'Sermaye' }] };
    case 'PARTNER_DEPOSIT':
      return { type: p.type, date: p.date, lines: [cash(amt), partner(neg)] };
    case 'PROFIT_DISTRIBUTION':
      return { type: p.type, date: p.date, lines: [{ accountKey: 'EQUITY', kind: 'EQUITY', businessId: b, amount: amt, category: 'Dağıtılan kâr' }, partner(neg)] };
    case 'PARTNER_PAID_FOR_COMPANY': {
      const t = p.target;
      if (!t) throw new Error('Ortağın ne ödediğini seçin (gider kalemi veya tedarikçi borcu)');
      const debit =
        t.kind === 'PAYABLE'
          ? { accountKey: 'PAYABLE', kind: 'PAYABLE' as const, businessId: b, amount: amt }
          : { accountKey: t.kind, kind: t.kind, businessId: b, branchId: t.branchId ?? null, amount: amt, category: t.category };
      return { type: p.type, date: p.date, lines: [debit, partner(neg)] };
    }
    case 'PARTNER_WITHDRAWAL':
    case 'PARTNER_DEBT_REPAYMENT':
    case 'PAID_FOR_PARTNER':
    case 'EXPENSE_REIMBURSEMENT':
    case 'PARTNER_ADVANCE':
    case 'DIVIDEND_PAYMENT':
      return { type: p.type, date: p.date, lines: [partner(amt), cash(neg)] };
  }
}

// ---------------------------------------------------------------- Başa baş

export interface BreakEvenInput {
  netRevenue: MoneyInput;
  variableCosts: MoneyInput;
  fixedCosts: MoneyInput;
  /** Dönemdeki gün sayısı (takvim) ve satış yapılan gün sayısı */
  days: number;
  salesDays: number;
  /** Maliyet verisi eksik mi (eksikse sonuç kesin değildir) */
  costsComplete: boolean;
}
export interface BreakEvenResult {
  status: 'final' | 'provisional' | 'not_computable';
  reason: string | null;
  contribution: string | null;
  contributionRatioPct: string | null;
  breakEvenRevenue: string | null;
  /** Başa baş cirosuna göre fark: + üstünde, − altında */
  marginOfSafety: string | null;
  /** Günlük hedef = dönem hedefi ÷ çalışma günü (dönemde satış yapılan gün; yoksa takvim günü) */
  dailyTarget: string | null;
  /** Dönem (ay) hedefi = başa baş cirosu */
  monthlyTarget: string | null;
  workingDays: number | null;
  workingDaysBasis: 'sales_days' | 'calendar_days' | null;
}

/**
 * Katkı payı = net satış − değişken giderler. Katkı oranı = katkı / net satış. Başa baş cirosu = sabit giderler / katkı oranı.
 * Dönem hedefi = başa baş cirosu. Günlük hedef = dönem hedefi ÷ gerçek çalışma günü (dönemde satış yapılan gün sayısı;
 * satış günü yoksa takvim günü). Satış yoksa, katkı payı sıfır/eksiyse veya sabit gider kaydı yoksa hedef üretilmez.
 * Maliyet eksikse sonuç "geçici"dir.
 */
export function breakEven(i: BreakEvenInput): BreakEvenResult {
  const rev = money(i.netRevenue);
  const v = money(i.variableCosts);
  const f = money(i.fixedCosts);
  const none = (reason: string): BreakEvenResult => ({ status: 'not_computable', reason, contribution: null, contributionRatioPct: null, breakEvenRevenue: null, marginOfSafety: null, dailyTarget: null, monthlyTarget: null, workingDays: null, workingDaysBasis: null });
  if (rev.lte(0)) return none('Dönemde satış yok; katkı oranı ölçülemez.');
  const c = rev.minus(v);
  if (c.lte(0)) return { ...none('Değişken giderler satışı karşılamıyor; hiçbir ciro düzeyinde başa baş yok.'), contribution: c.toFixed(2), contributionRatioPct: c.div(rev).times(100).toFixed(1) };
  if (f.lte(0)) return { ...none('Sabit gider kaydı yok; başa baş hedefi üretilmez (gider kayıtlarını tamamlayın).'), contribution: c.toFixed(2), contributionRatioPct: c.div(rev).times(100).toFixed(1) };
  const ratio = c.div(rev);
  const be = f.div(ratio);
  const wd = i.salesDays > 0 ? i.salesDays : i.days;
  const perDay = wd > 0 ? be.div(wd) : null;
  return {
    status: i.costsComplete ? 'final' : 'provisional',
    reason: i.costsComplete ? null : 'Maliyet verisi eksik: başa baş tahmini kesin değil.',
    contribution: c.toFixed(2),
    contributionRatioPct: ratio.times(100).toFixed(1),
    breakEvenRevenue: be.toFixed(2),
    marginOfSafety: rev.minus(be).toFixed(2),
    dailyTarget: perDay ? perDay.toFixed(2) : null,
    monthlyTarget: be.toFixed(2),
    workingDays: wd > 0 ? wd : null,
    workingDaysBasis: i.salesDays > 0 ? 'sales_days' : 'calendar_days',
  };
}

// ---------------------------------------------------------------- Senaryo simülasyonu

export interface ScenarioBase {
  /** Aylık ortalama (son tamamlanan aylar) */
  revenue: MoneyInput;
  variableCosts: MoneyInput;
  salaries: MoneyInput;
  rent: MoneyInput;
  otherFixed: MoneyInput;
  openingCash: MoneyInput;
}
export interface ScenarioParams {
  salaryIncreasePct?: number;
  rentIncreasePct?: number;
  salesChangePct?: number;
  /** Fiyat değişimi: ciroyu artırır, değişken gideri değiştirmez (miktar sabit varsayımı) */
  priceChangePct?: number;
  /** Tek seferlik yatırım (ilk ay nakit çıkışı; faaliyet sonucuna girmez) */
  investment?: MoneyInput;
  /** Yeni şube: aylık ciro ve sabit gider, başlangıç ayı (1–12), açılış yatırımı */
  newBranch?: { revenue: MoneyInput; fixedCosts: MoneyInput; startMonth: number; investment?: MoneyInput } | null;
  /** Kapatılan şube: aylık ciro, değişken ve sabit gider (kapanıştan sonra düşülür), kapanış ayı */
  closeBranch?: { revenue: MoneyInput; variableCosts: MoneyInput; fixedCosts: MoneyInput; fromMonth: number } | null;
  months?: number;
}
export interface ScenarioMonth { month: number; revenue: string; variableCosts: string; fixedCosts: string; result: string; cashFlow: string; closingCash: string }

/** Basit aylık projeksiyon: senaryo varsayımları taban aya uygulanır. Kayıt üretmez, yalnız hesaplar. */
export function simulateScenario(base: ScenarioBase, p: ScenarioParams): { months: ScenarioMonth[]; totals: { revenue: string; result: string; endCash: string; lowestCash: string; lowestMonth: number } } {
  const n = Math.min(Math.max(p.months ?? 12, 1), 36);
  const pct = (x?: number) => money(1).plus(money(x ?? 0).div(100));
  const sales = pct(p.salesChangePct);
  const price = pct(p.priceChangePct);
  const baseRev = money(base.revenue);
  const baseVar = money(base.variableCosts);
  const varRatio = baseRev.gt(0) ? baseVar.div(baseRev) : money(0);
  let cash = money(base.openingCash);
  let lowest = { m: 0, v: cash };
  const out: ScenarioMonth[] = [];
  let totRev = money(0);
  let totRes = money(0);
  for (let m = 1; m <= n; m++) {
    // Satış miktarı değişimi ciro ve değişken gideri birlikte, fiyat değişimi yalnız ciroyu etkiler
    let rev = baseRev.times(sales).times(price);
    let vc = baseRev.times(sales).times(varRatio);
    let fixed = money(base.salaries).times(pct(p.salaryIncreasePct)).plus(money(base.rent).times(pct(p.rentIncreasePct))).plus(base.otherFixed);
    let invest = m === 1 ? money(p.investment ?? 0) : money(0);
    if (p.closeBranch && m >= p.closeBranch.fromMonth) {
      rev = rev.minus(p.closeBranch.revenue);
      vc = vc.minus(p.closeBranch.variableCosts);
      fixed = fixed.minus(p.closeBranch.fixedCosts);
    }
    if (p.newBranch && m >= p.newBranch.startMonth) {
      rev = rev.plus(p.newBranch.revenue);
      vc = vc.plus(money(p.newBranch.revenue).times(varRatio));
      fixed = fixed.plus(p.newBranch.fixedCosts);
      if (m === p.newBranch.startMonth) invest = invest.plus(p.newBranch.investment ?? 0);
    }
    const result = rev.minus(vc).minus(fixed);
    const flow = result.minus(invest);
    cash = cash.plus(flow);
    if (cash.lt(lowest.v)) lowest = { m, v: cash };
    totRev = totRev.plus(rev);
    totRes = totRes.plus(result);
    out.push({ month: m, revenue: rev.toFixed(2), variableCosts: vc.toFixed(2), fixedCosts: fixed.toFixed(2), result: result.toFixed(2), cashFlow: flow.toFixed(2), closingCash: cash.toFixed(2) });
  }
  return { months: out, totals: { revenue: totRev.toFixed(2), result: totRes.toFixed(2), endCash: cash.toFixed(2), lowestCash: lowest.v.toFixed(2), lowestMonth: lowest.m } };
}

// ---------------------------------------------------------------- Finansal takvim

export const CALENDAR_TYPES = ['SALARY', 'RENT_EXPENSE', 'SGK', 'TAX', 'SUPPLIER', 'LOAN', 'CREDIT_CARD', 'POS', 'RENT_INCOME', 'COLLECTION', 'OTHER_EXPENSE'] as const;
export type CalendarType = (typeof CALENDAR_TYPES)[number];

/** Gider kalemi / kart / cari adına göre takvim türü (ad yalnız sınıflandırma için okunur) */
export function calendarTypeOf(source: string, hint: string | null | undefined): CalendarType {
  const h = (hint ?? '').toLocaleLowerCase('tr-TR');
  if (source === 'SALARY') return 'SALARY';
  if (source === 'LOAN') return 'LOAN';
  if (source === 'POS') return 'POS';
  if (source === 'RENT') return 'RENT_INCOME';
  if (source === 'RECEIVABLE') return /kira/.test(h) ? 'RENT_INCOME' : 'COLLECTION';
  if (/sgk|sosyal güvenlik|bağ-kur/.test(h)) return 'SGK';
  if (/vergi|kdv|stopaj|muhtasar|harç|damga/.test(h)) return 'TAX';
  if (/kredi kart/.test(h)) return 'CREDIT_CARD';
  if (/maaş|ücret|bordro/.test(h)) return 'SALARY';
  if (/kira/.test(h)) return 'RENT_EXPENSE';
  if (source === 'PAYABLE') return 'SUPPLIER';
  return 'OTHER_EXPENSE';
}

export interface CalendarItem { date: string; amount: MoneyInput; certainty: 'FIRM' | 'ESTIMATED'; type: CalendarType }
export interface CalendarDay { date: string; opening: string; inflow: string; outflow: string; closing: string; firmClosing: string; gap: boolean; byType: Partial<Record<CalendarType, string>> }

/**
 * Gün gün tahmini kapanış: açılış + o günün girişleri − çıkışları. "Kesin" kapanış yalnız kesin hareketlerle.
 * Kapanış eksiye düşen gün "açık" işaretlenir. Vadesi geçmiş kalemler tarihi belirsiz olduğu için dahil edilmez.
 */
export function cashCalendar(opening: MoneyInput, items: CalendarItem[], from: string, days: number): CalendarDay[] {
  const byDay = new Map<string, CalendarItem[]>();
  for (const i of items) byDay.set(i.date, [...(byDay.get(i.date) ?? []), i]);
  let run = money(opening);
  let firm = money(opening);
  const out: CalendarDay[] = [];
  for (let d = 0; d < days; d++) {
    const date = addDays(from, d);
    const list = byDay.get(date) ?? [];
    let inflow = new Decimal(0);
    let outflow = new Decimal(0);
    const byType: Partial<Record<CalendarType, Decimal>> = {};
    for (const i of list) {
      const a = money(i.amount);
      if (a.gt(0)) inflow = inflow.plus(a); else outflow = outflow.plus(a.abs());
      if (i.certainty === 'FIRM') firm = firm.plus(a);
      byType[i.type] = (byType[i.type] ?? new Decimal(0)).plus(a);
    }
    const open = run;
    run = run.plus(inflow).minus(outflow);
    out.push({ date, opening: open.toFixed(2), inflow: inflow.toFixed(2), outflow: outflow.toFixed(2), closing: run.toFixed(2), firmClosing: firm.toFixed(2), gap: run.lt(0), byType: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, v!.toFixed(2)])) });
  }
  return out;
}

// ---------------------------------------------------------------- Karşılaştırma dönemleri

export type ComparePreset = 'today' | 'yesterday' | 'week' | 'month' | 'last_year' | 'last3' | 'last6' | 'last12' | 'custom';
export interface CompareRange { from: string; to: string; previousFrom: string; previousTo: string; label: string; previousLabel: string; days: number }

const dIdx = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400000);
const dStr = (i: number) => new Date(i * 86400000).toISOString().slice(0, 10);
const minusYear = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return `${y - 1}-${String(m).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
};
const monthStart = (d: string, back: number) => {
  const [y, m] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 - back, 1));
  return t.toISOString().slice(0, 10);
};

/**
 * Karşılaştırma aralığı. Önceki dönem aynı uzunlukta hemen öncesidir; "geçen yıl" yılın aynı tarihleridir.
 * Hafta: bu haftanın pazartesisinden bugüne, önceki haftanın aynı günleri. Ay: ayın 1'inden bugüne, önceki ayın aynı günleri.
 * Son 3/6/12 ay: içinde bulunulan ay hariç tamamlanmış aylar.
 */
export function compareRange(preset: ComparePreset, today: string, custom?: { from: string; to: string }): CompareRange {
  const t = dIdx(today);
  const same = (from: number, to: number, label: string): CompareRange => {
    const len = to - from + 1;
    return { from: dStr(from), to: dStr(to), previousFrom: dStr(from - len), previousTo: dStr(from - 1), label, previousLabel: 'Hemen önceki eşit dönem', days: len };
  };
  switch (preset) {
    case 'today': return { ...same(t, t, 'Bugün'), previousLabel: 'Dün' };
    case 'yesterday': return { ...same(t - 1, t - 1, 'Dün'), previousLabel: 'Önceki gün' };
    case 'week': {
      const dow = (new Date(t * 86400000).getUTCDay() + 6) % 7;
      return { from: dStr(t - dow), to: today, previousFrom: dStr(t - dow - 7), previousTo: dStr(t - 7), label: 'Bu hafta (bugüne kadar)', previousLabel: 'Geçen haftanın aynı günleri', days: dow + 1 };
    }
    case 'month': {
      const from = monthStart(today, 0);
      const pf = monthStart(today, 1);
      const day = Number(today.slice(8, 10));
      const pLast = new Date(Date.UTC(Number(pf.slice(0, 4)), Number(pf.slice(5, 7)), 0)).getUTCDate();
      return { from, to: today, previousFrom: pf, previousTo: `${pf.slice(0, 8)}${String(Math.min(day, pLast)).padStart(2, '0')}`, label: 'Bu ay (bugüne kadar)', previousLabel: 'Geçen ayın aynı günleri', days: day };
    }
    case 'last_year': {
      const from = monthStart(today, 0);
      return { from, to: today, previousFrom: minusYear(from), previousTo: minusYear(today), label: 'Bu ay (bugüne kadar)', previousLabel: 'Geçen yılın aynı dönemi', days: t - dIdx(from) + 1 };
    }
    case 'last3': case 'last6': case 'last12': {
      const n = preset === 'last3' ? 3 : preset === 'last6' ? 6 : 12;
      const from = monthStart(today, n);
      const to = dStr(dIdx(monthStart(today, 0)) - 1);
      return { from, to, previousFrom: monthStart(today, 2 * n), previousTo: dStr(dIdx(from) - 1), label: `Son ${n} tamamlanmış ay`, previousLabel: `Önceki ${n} ay`, days: dIdx(to) - dIdx(from) + 1 };
    }
    case 'custom': {
      if (!custom) throw new Error('Özel aralık için başlangıç ve bitiş gerekli');
      const [a, b] = [dIdx(custom.from), dIdx(custom.to)];
      if (b < a) throw new Error('Bitiş başlangıçtan önce olamaz');
      return same(a, b, 'Seçilen aralık');
    }
  }
}

/**
 * Yanıltıcı karşılaştırmayı önleme: birimin dönemde ilk satış günü dönem başından sonraysa (yeni açılmış), veya karşılaştırma
 * döneminde hiç verisi yoksa yüzde üretilmez; satış günü sayısı farklıysa günlük ortalama ayrıca verilir.
 */
export function fairCompare(cur: { value: MoneyInput; activeDays: number; firstDay: string | null }, prev: { value: MoneyInput; activeDays: number }, range: { from: string; previousFrom: string; days: number }) {
  const c = money(cur.value);
  const p = money(prev.value);
  const notes: string[] = [];
  let comparable = true;
  if (prev.activeDays === 0) { comparable = false; notes.push('Önceki dönemde veri yok'); }
  if (cur.firstDay && cur.firstDay > range.from) notes.push('Dönem içinde başladı (yeni birim veya eksik veri)');
  if (cur.firstDay && cur.firstDay > range.from && prev.activeDays === 0) comparable = false;
  if (cur.activeDays !== prev.activeDays && cur.activeDays > 0 && prev.activeDays > 0) notes.push(`Satış günü farklı (${cur.activeDays} / ${prev.activeDays}); günlük ortalamaya bakın`);
  const perDay = (v: Decimal, d: number) => (d > 0 ? v.div(d).toFixed(2) : null);
  return {
    current: c.toFixed(2),
    previous: prev.activeDays ? p.toFixed(2) : null,
    percent: comparable && p.gt(0) ? c.minus(p).div(p).times(100).toFixed(1) : null,
    currentPerDay: perDay(c, cur.activeDays),
    previousPerDay: perDay(p, prev.activeDays),
    perDayPercent: comparable && prev.activeDays && cur.activeDays && p.gt(0) ? c.div(cur.activeDays).minus(p.div(prev.activeDays)).div(p.div(prev.activeDays)).times(100).toFixed(1) : null,
    comparable,
    notes,
  };
}
