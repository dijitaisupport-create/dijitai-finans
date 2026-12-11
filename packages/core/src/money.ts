import Decimal from 'decimal.js';

/**
 * Para için kesin ondalık aritmetik. Tüm tutarlar string olarak taşınır
 * (JSON'da kayan nokta hatası olmaması için) ve 2 haneye yuvarlanır.
 */
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

export type MoneyInput = string | number | Decimal;

export function money(v: MoneyInput | null | undefined): Decimal {
  if (v === null || v === undefined || v === '') return new Decimal(0);
  return new Decimal(v);
}

export function sum(values: MoneyInput[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(money(v)), new Decimal(0));
}

export function toAmountString(v: MoneyInput): string {
  return money(v).toFixed(2);
}

/** Önceki değer sıfırsa (veya yoksa) yüzde anlamsızdır: null döner. */
export function percentChange(current: MoneyInput, previous: MoneyInput | null): string | null {
  if (previous === null) return null;
  const p = money(previous);
  if (p.isZero()) return null;
  return money(current).minus(p).div(p.abs()).times(100).toFixed(1);
}

/** tr-TR para biçimi: 1.234.567,89 ₺ */
export function formatTRY(v: MoneyInput, currency = 'TRY'): string {
  const d = money(v);
  const n = Number(d.toFixed(2));
  return new Intl.NumberFormat('tr-TR', { style: 'currency', currency, minimumFractionDigits: 2 }).format(n);
}

export { Decimal };
