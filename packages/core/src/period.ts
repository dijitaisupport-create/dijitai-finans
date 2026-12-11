/**
 * Dönem yardımcıları. İş tarihleri 'YYYY-MM-DD' takvim tarihleridir ve
 * pilot saat dilimi Europe/Istanbul'a göre yorumlanır.
 */
export const PILOT_TZ = 'Europe/Istanbul';

export interface DateRange {
  from: string; // dahil
  to: string; // dahil
}

export function todayInTz(tz = PILOT_TZ, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function parts(d: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) throw new Error(`Geçersiz tarih: ${d}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(y: number, m: number, day: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function isValidDate(d: string): boolean {
  try {
    const [y, m, day] = parts(d);
    return m >= 1 && m <= 12 && day >= 1 && day <= daysInMonth(y, m);
  } catch {
    return false;
  }
}

/** 'YYYY-MM' ayının tam aralığı */
export function monthRange(month: string): DateRange {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) throw new Error(`Geçersiz ay: ${month}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) throw new Error(`Geçersiz ay: ${month}`);
  return { from: fmt(y, mo, 1), to: fmt(y, mo, daysInMonth(y, mo)) };
}

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}

export function lastNMonths(endMonth: string, n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(addMonths(endMonth, -i));
  return out;
}

export interface PeriodComparison {
  kind: 'mtd' | 'full_month';
  current: DateRange;
  previous: DateRange;
  label: string;
}

/**
 * Varsayılan karşılaştırma: içinde bulunulan ayın 1'inden bugüne kadar,
 * önceki ayın aynı gün aralığıyla. Önceki ay daha kısaysa ayın sonuna kırpılır.
 */
export function monthToDateComparison(today: string): PeriodComparison {
  const [y, m, d] = parts(today);
  const prevMonth = addMonths(monthOf(today), -1);
  const [py, pm] = prevMonth.split('-').map(Number);
  const prevDay = Math.min(d, daysInMonth(py, pm));
  return {
    kind: 'mtd',
    current: { from: fmt(y, m, 1), to: today },
    previous: { from: fmt(py, pm, 1), to: fmt(py, pm, prevDay) },
    label: `Ayın 1–${d}. günleri, önceki ayın aynı gün aralığıyla`,
  };
}

/** Tam ay karşılaştırması: seçilen ay ile önceki ayın tamamı */
export function fullMonthComparison(month: string): PeriodComparison {
  const prev = addMonths(month, -1);
  return { kind: 'full_month', current: monthRange(month), previous: monthRange(prev), label: 'Tam ay, önceki tam ayla' };
}
