import { Decimal, money, MoneyInput } from './money';
import { daysBetween } from './aging';

// ---------------------------------------------------------------- Paket 09.16: cari işlemleri, ödeme ve vade durumu

/**
 * Karşı taraf türleri. Tedarikçi/müşteri/banka/kamu/diğer cari kartından; personel, ortak ve grup şirketi kendi
 * kayıtlarından (ikinci bir cari açılmaz). İç transferin karşı tarafı yoktur (INTERNAL).
 */
export const PARTY_TYPES = ['SUPPLIER', 'CUSTOMER', 'EMPLOYEE', 'PARTNER', 'BANK', 'PUBLIC', 'GROUP_COMPANY', 'OTHER', 'INTERNAL', 'NONE'] as const;
export type PartyType = (typeof PARTY_TYPES)[number];
export const PARTY_LABEL: Record<PartyType, string> = {
  SUPPLIER: 'Tedarikçi',
  CUSTOMER: 'Müşteri',
  EMPLOYEE: 'Personel',
  PARTNER: 'Patron / ortak',
  BANK: 'Banka',
  PUBLIC: 'Kamu kurumu',
  GROUP_COMPANY: 'Grup şirketi',
  OTHER: 'Diğer kişi / kurum',
  INTERNAL: 'İç transfer',
  NONE: 'Karşı taraf yok',
};

/** Cari kartı sınıfı (kind = taraf yönü CUSTOMER/SUPPLIER/BOTH; class = kurum türü) */
export const COUNTERPARTY_CLASSES = ['TRADE', 'BANK', 'PUBLIC', 'OTHER'] as const;
export type CounterpartyClass = (typeof COUNTERPARTY_CLASSES)[number];
export const COUNTERPARTY_CLASS_LABEL: Record<CounterpartyClass, string> = { TRADE: 'Ticari (tedarikçi / müşteri)', BANK: 'Banka', PUBLIC: 'Kamu kurumu', OTHER: 'Diğer kişi / kurum' };

export interface PartyInput {
  counterparty?: { kind: 'CUSTOMER' | 'SUPPLIER' | 'BOTH'; class: string | null } | null;
  /** Kaydın yönü: satış/tahsilat = CUSTOMER, alış/ödeme = SUPPLIER (BOTH carilerde tür seçimi için) */
  side?: 'CUSTOMER' | 'SUPPLIER' | null;
  employeeId?: string | null;
  partnerId?: string | null;
  loanId?: string | null;
  /** Grup içi karşı işletme (farklı işletmeyle bağlı kayıt) */
  counterpartyBusinessId?: string | null;
  /** Aynı işletme içi transfer veya hesaplar arası aktarım */
  internalTransfer?: boolean;
}

/** Bir para hareketinin karşı taraf türü. Öncelik: iç transfer > ortak > personel > grup şirketi > cari > kredi (banka). */
export function partyTypeOf(p: PartyInput): PartyType {
  if (p.internalTransfer && !p.counterpartyBusinessId) return 'INTERNAL';
  if (p.partnerId) return 'PARTNER';
  if (p.employeeId) return 'EMPLOYEE';
  if (p.counterpartyBusinessId) return 'GROUP_COMPANY';
  if (p.counterparty) {
    const c = p.counterparty.class ?? 'TRADE';
    if (c === 'BANK') return 'BANK';
    if (c === 'PUBLIC') return 'PUBLIC';
    if (c === 'OTHER') return 'OTHER';
    if (p.counterparty.kind === 'CUSTOMER') return 'CUSTOMER';
    if (p.counterparty.kind === 'SUPPLIER') return 'SUPPLIER';
    return p.side === 'CUSTOMER' ? 'CUSTOMER' : 'SUPPLIER';
  }
  if (p.loanId) return 'BANK';
  return 'NONE';
}

export type PaymentStatus = 'PAID' | 'PARTIAL' | 'UNPAID';
export type DueStatus = 'CLOSED' | 'NOT_DUE' | 'DUE_SOON' | 'DUE_TODAY' | 'OVERDUE';
export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = { PAID: 'Ödendi', PARTIAL: 'Kısmi ödendi', UNPAID: 'Ödenmedi' };
export const COLLECTION_STATUS_LABEL: Record<PaymentStatus, string> = { PAID: 'Tahsil edildi', PARTIAL: 'Kısmi tahsil edildi', UNPAID: 'Tahsil edilmedi' };
export const DUE_STATUS_LABEL: Record<DueStatus, string> = { CLOSED: 'Kapandı', NOT_DUE: 'Vadesi gelmedi', DUE_SOON: 'Vadesi yaklaşıyor', DUE_TODAY: 'Vadesi bugün', OVERDUE: 'Vadesi geçti' };

export interface SettleItem {
  ref: string;
  date: string;
  dueDate: string | null;
  /** Belgenin toplam tutarı (pozitif) */
  total: MoneyInput;
  /** Aynı kayıtta peşin ödenen kısım (kasa/banka satırı) */
  paidAtOnce: MoneyInput;
}
export interface SettlePayment {
  ref: string;
  date: string;
  amount: MoneyInput;
}
export interface Allocation {
  paymentRef: string;
  date: string;
  amount: string;
  atOnce: boolean;
}
export interface SettledItem {
  ref: string;
  date: string;
  dueDate: string | null;
  /** Vade yoksa belge tarihi esas alınır */
  dueBasis: 'DUE_DATE' | 'DOCUMENT_DATE';
  total: string;
  paid: string;
  remaining: string;
  paymentStatus: PaymentStatus;
  dueStatus: DueStatus;
  /** Vadeden bu yana geçen gün (yalnız vadesi geçmiş ve kalanı olan kalemde) */
  overdueDays: number | null;
  lastPaymentDate: string | null;
  allocations: Allocation[];
}

const SOON_DAYS = 7;

/** Vade durumu ödeme durumundan bağımsızdır: kısmi ödenmiş kalem aynı anda vadesi geçmiş olabilir */
export function dueStatusOf(due: string, remaining: Decimal, today: string): { status: DueStatus; overdueDays: number | null } {
  if (remaining.lte(0)) return { status: 'CLOSED', overdueDays: null };
  const d = daysBetween(today, due);
  if (d < 0) return { status: 'OVERDUE', overdueDays: -d };
  if (d === 0) return { status: 'DUE_TODAY', overdueDays: null };
  return { status: d <= SOON_DAYS ? 'DUE_SOON' : 'NOT_DUE', overdueDays: null };
}

/**
 * Cari işlemlerinin ödeme durumunu gerçekleşen hareketlerden hesaplar. Ayrı ödemeler belge tarihine göre en eskiden
 * başlayarak (FIFO, yaşlandırmayla aynı kural) dağıtılır; belgeye açıkça bağlanmış ödeme yoktur. Peşin kısım belgenin
 * kendi kaydıdır. Artan ödeme "avans" olarak döner (sonraki belgeye mahsup edilir). Tutarlar ondalık hassasiyetle.
 */
export function settleItems(items: SettleItem[], payments: SettlePayment[], today: string): { items: SettledItem[]; advance: string; unallocated: string } {
  const sorted = items.map((it, i) => ({ it, i })).sort((a, b) => (a.it.date === b.it.date ? a.i - b.i : a.it.date < b.it.date ? -1 : 1));
  const state = sorted.map(({ it }) => {
    const total = money(it.total).abs();
    const atOnce = Decimal.min(money(it.paidAtOnce).abs(), total);
    const allocations: Allocation[] = atOnce.gt(0) ? [{ paymentRef: it.ref, date: it.date, amount: atOnce.toFixed(2), atOnce: true }] : [];
    return { it, total, rest: total.minus(atOnce), allocations };
  });
  const pays = payments.map((p, i) => ({ p, i, amt: money(p.amount).abs() })).sort((a, b) => (a.p.date === b.p.date ? a.i - b.i : a.p.date < b.p.date ? -1 : 1));
  let advance = new Decimal(0);
  // Ödeme, kendi tarihine kadar oluşmuş açık belgelere; önceden yapılan ödeme avans olarak bekler
  const events: ({ t: 'item'; idx: number; date: string } | { t: 'pay'; idx: number; date: string })[] = [
    ...state.map((s, idx) => ({ t: 'item' as const, idx, date: s.it.date })),
    ...pays.map((p, idx) => ({ t: 'pay' as const, idx, date: p.p.date })),
  ].sort((a, b) => (a.date === b.date ? (a.t === b.t ? a.idx - b.idx : a.t === 'item' ? -1 : 1) : a.date < b.date ? -1 : 1));
  const advanceSources: { ref: string; date: string; rest: Decimal }[] = [];
  for (const e of events) {
    if (e.t === 'item') {
      const s = state[e.idx];
      while (s.rest.gt(0) && advanceSources.length) {
        const a = advanceSources[0];
        const use = Decimal.min(a.rest, s.rest);
        s.rest = s.rest.minus(use);
        a.rest = a.rest.minus(use);
        advance = advance.minus(use);
        s.allocations.push({ paymentRef: a.ref, date: a.date, amount: use.toFixed(2), atOnce: false });
        if (a.rest.isZero()) advanceSources.shift();
      }
      continue;
    }
    const pay = pays[e.idx];
    let left = pay.amt;
    for (const s of state) {
      if (left.isZero()) break;
      if (s.it.date > pay.p.date || s.rest.isZero()) continue;
      const use = Decimal.min(s.rest, left);
      s.rest = s.rest.minus(use);
      left = left.minus(use);
      s.allocations.push({ paymentRef: pay.p.ref, date: pay.p.date, amount: use.toFixed(2), atOnce: false });
    }
    if (left.gt(0)) {
      advance = advance.plus(left);
      advanceSources.push({ ref: pay.p.ref, date: pay.p.date, rest: left });
    }
  }
  const out = state
    .map((s) => {
      const paid = s.total.minus(s.rest);
      const due = s.it.dueDate && s.it.dueDate >= s.it.date ? s.it.dueDate : s.it.date;
      const ds = dueStatusOf(due, s.rest, today);
      const paymentStatus: PaymentStatus = s.rest.isZero() ? 'PAID' : paid.gt(0) ? 'PARTIAL' : 'UNPAID';
      const last = s.allocations.length ? s.allocations.map((a) => a.date).sort().at(-1)! : null;
      return {
        ref: s.it.ref,
        date: s.it.date,
        dueDate: s.it.dueDate,
        dueBasis: (s.it.dueDate ? 'DUE_DATE' : 'DOCUMENT_DATE') as SettledItem['dueBasis'],
        total: s.total.toFixed(2),
        paid: paid.toFixed(2),
        remaining: s.rest.toFixed(2),
        paymentStatus,
        dueStatus: ds.status,
        overdueDays: ds.overdueDays,
        lastPaymentDate: last,
        allocations: s.allocations,
      };
    })
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { items: out, advance: advance.toFixed(2), unallocated: advance.toFixed(2) };
}

export interface PeriodFlowRow {
  date: string;
  /** PURCHASE alış (gider/maliyet, peşin dahil), SALE satış, PAYMENT ödeme (peşin dahil), COLLECTION tahsilat */
  kind: 'PURCHASE' | 'SALE' | 'PAYMENT' | 'COLLECTION';
  amount: MoneyInput;
}
export interface PeriodFlow {
  period: string;
  purchases: string;
  payments: string;
  sales: string;
  collections: string;
  /** Dönem sonu borç ve alacak bakiyesi (alış − ödeme, satış − tahsilat; açılıştan itibaren kümülatif) */
  payableEnd: string;
  receivableEnd: string;
}

/** Cari kartı aylık/yıllık özet. Açılış bakiyesi ilk dönemin devreden bakiyesi olarak verilir. */
export function periodFlows(rows: PeriodFlowRow[], periods: string[], opening: { payable: MoneyInput; receivable: MoneyInput } = { payable: 0, receivable: 0 }): PeriodFlow[] {
  let pay = money(opening.payable);
  let rec = money(opening.receivable);
  const first = periods[0] ?? '';
  for (const r of rows) {
    if (r.date >= first) continue;
    const a = money(r.amount);
    if (r.kind === 'PURCHASE') pay = pay.plus(a);
    if (r.kind === 'PAYMENT') pay = pay.minus(a);
    if (r.kind === 'SALE') rec = rec.plus(a);
    if (r.kind === 'COLLECTION') rec = rec.minus(a);
  }
  return periods.map((p) => {
    const own = rows.filter((r) => r.date.startsWith(p));
    const sum = (k: PeriodFlowRow['kind']) => own.filter((r) => r.kind === k).reduce((s, r) => s.plus(money(r.amount)), new Decimal(0));
    const purchases = sum('PURCHASE');
    const payments = sum('PAYMENT');
    const sales = sum('SALE');
    const collections = sum('COLLECTION');
    pay = pay.plus(purchases).minus(payments);
    rec = rec.plus(sales).minus(collections);
    return { period: p, purchases: purchases.toFixed(2), payments: payments.toFixed(2), sales: sales.toFixed(2), collections: collections.toFixed(2), payableEnd: pay.toFixed(2), receivableEnd: rec.toFixed(2) };
  });
}
