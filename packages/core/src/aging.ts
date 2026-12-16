import { Decimal, money, MoneyInput } from './money';

/**
 * Borç/alacak yaşlandırması. Hareketler cari bakiyesini artıran (+) veya azaltan (−)
 * tutarlardır: alacak tarafında satış/tahakkuk +, tahsilat −; borç tarafında
 * gider tahakkuku +, ödeme −. Azaltan hareketler en eski açık kaleme uygulanır (FIFO).
 * Açık kalem yokken gelen fazla tutar "avans/fazla ödeme" olarak ayrı tutulur ve
 * sonraki tahakkuka mahsup edilir. Yaşlandırma vade tarihine (yoksa kayıt tarihine) göredir.
 */
export interface OpenItemEntry {
  date: string;
  dueDate?: string | null;
  amount: MoneyInput;
  /** Kaynak kayıt (açık kalemin hangi kayıttan kaldığını göstermek için) */
  ref?: string;
}

export const AGING_BUCKETS = ['notDue', 'd1_30', 'd31_60', 'd61_90', 'd90p'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export interface AgingResult {
  /** Açık kalemler toplamı − avans */
  balance: string;
  /** Açık kalem toplamı (avans düşülmeden) */
  open: string;
  /** Açık kalem kalmadan gelen fazla tutar (pozitif) */
  advance: string;
  overdue: string;
  buckets: Record<AgingBucket, string>;
  oldestOverdueDays: number | null;
}

function dayNumber(d: string): number {
  const [y, m, dd] = d.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, dd) / 86400000);
}

export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

export function bucketOf(daysOverdue: number): AgingBucket {
  if (daysOverdue <= 0) return 'notDue';
  if (daysOverdue <= 30) return 'd1_30';
  if (daysOverdue <= 60) return 'd31_60';
  if (daysOverdue <= 90) return 'd61_90';
  return 'd90p';
}

/** FIFO ile kapanmamış kalemler (vade, kalan) ve kalem kalmadan gelen fazla tutar */
export function openQueue(entries: OpenItemEntry[], asOf: string): { items: { due: string; rest: Decimal; date: string; amount: Decimal; ref?: string }[]; advance: Decimal } {
  const sorted = entries
    .filter((e) => e.date <= asOf)
    .map((e, i) => ({ ...e, i, amt: money(e.amount) }))
    .sort((a, b) => (a.date === b.date ? a.i - b.i : a.date < b.date ? -1 : 1));
  const queue: { due: string; rest: Decimal; date: string; amount: Decimal; ref?: string }[] = [];
  let advance = new Decimal(0);
  for (const e of sorted) {
    if (e.amt.isZero()) continue;
    if (e.amt.gt(0)) {
      let rest = e.amt;
      if (advance.gt(0)) {
        const use = Decimal.min(advance, rest);
        advance = advance.minus(use);
        rest = rest.minus(use);
      }
      if (rest.gt(0)) queue.push({ due: e.dueDate && e.dueDate >= e.date ? e.dueDate : e.date, rest, date: e.date, amount: e.amt, ref: e.ref });
    } else {
      let pay = e.amt.abs();
      while (pay.gt(0) && queue.length) {
        const head = queue[0];
        const use = Decimal.min(head.rest, pay);
        head.rest = head.rest.minus(use);
        pay = pay.minus(use);
        if (head.rest.isZero()) queue.shift();
      }
      if (pay.gt(0)) advance = advance.plus(pay);
    }
  }
  return { items: queue, advance };
}

export function ageOpenItems(entries: OpenItemEntry[], asOf: string): AgingResult {
  const { items: queue, advance } = openQueue(entries, asOf);
  const buckets = Object.fromEntries(AGING_BUCKETS.map((b) => [b, new Decimal(0)])) as Record<AgingBucket, Decimal>;
  let open = new Decimal(0);
  let oldest: number | null = null;
  for (const q of queue) {
    const days = daysBetween(q.due, asOf);
    buckets[bucketOf(days)] = buckets[bucketOf(days)].plus(q.rest);
    open = open.plus(q.rest);
    if (days > 0 && (oldest === null || days > oldest)) oldest = days;
  }
  const overdue = open.minus(buckets.notDue);
  return {
    balance: open.minus(advance).toFixed(2),
    open: open.toFixed(2),
    advance: advance.toFixed(2),
    overdue: overdue.toFixed(2),
    buckets: Object.fromEntries(AGING_BUCKETS.map((b) => [b, buckets[b].toFixed(2)])) as Record<AgingBucket, string>,
    oldestOverdueDays: oldest,
  };
}

/** Birden çok yaşlandırma sonucunu toplar (ör. tüm cariler) */
export function sumAging(list: AgingResult[]): AgingResult {
  const add = (k: keyof Omit<AgingResult, 'buckets' | 'oldestOverdueDays'>) => list.reduce((s, r) => s.plus(r[k]), new Decimal(0)).toFixed(2);
  return {
    balance: add('balance'),
    open: add('open'),
    advance: add('advance'),
    overdue: add('overdue'),
    buckets: Object.fromEntries(AGING_BUCKETS.map((b) => [b, list.reduce((s, r) => s.plus(r.buckets[b]), new Decimal(0)).toFixed(2)])) as Record<AgingBucket, string>,
    oldestOverdueDays: list.reduce<number | null>((m, r) => (r.oldestOverdueDays !== null && (m === null || r.oldestOverdueDays > m) ? r.oldestOverdueDays : m), null),
  };
}
