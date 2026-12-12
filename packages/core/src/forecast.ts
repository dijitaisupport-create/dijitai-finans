import { Decimal, money, MoneyInput } from './money';
import { daysBetween } from './aging';

/**
 * Nakit tahmini. Başlangıç = bugünkü kullanılabilir banka + kasa. Kalemler işaretlidir (+ giriş, − çıkış).
 * FIRM: kayıtlı ve vadesi belli yükümlülük/alacak. ESTIMATED: henüz kaydı olmayan beklenen hareket.
 * Vadesi bugünden önce olan kalemler projeksiyona katılmaz; ayrı "vadesi geçmiş" olarak raporlanır.
 */
export type Certainty = 'FIRM' | 'ESTIMATED';
export interface ForecastItem {
  date: string;
  amount: MoneyInput;
  certainty: Certainty;
  source: string;
}
export interface HorizonResult {
  days: number;
  end: string;
  firmIn: string;
  firmOut: string;
  estimatedIn: string;
  estimatedOut: string;
  closingFirm: string;
  closingWithEstimates: string;
  lowest: { date: string; amount: string };
}
export interface ForecastResult {
  opening: string;
  overdue: { in: string; out: string; count: number };
  horizons: HorizonResult[];
  weeks: { start: string; end: string; firmNet: string; estimatedNet: string; closing: string }[];
}

export function addDays(d: string, n: number): string {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}

export function forecastCash(input: { today: string; opening: MoneyInput; items: ForecastItem[]; horizons: number[] }): ForecastResult {
  const opening = money(input.opening);
  const max = Math.max(...input.horizons);
  const lastDay = addDays(input.today, max);
  const items = input.items.map((i) => ({ ...i, amt: money(i.amount) })).filter((i) => !i.amt.isZero());
  const past = items.filter((i) => i.date < input.today);
  const future = items.filter((i) => i.date >= input.today && i.date <= lastDay);
  const sum = (list: typeof items, f: (i: (typeof items)[number]) => boolean) => list.filter(f).reduce((s, i) => s.plus(i.amt), new Decimal(0));

  // Gün gün kümülatif bakiye (kesin + tahmini)
  const daily = new Map<string, Decimal>();
  for (const i of future) daily.set(i.date, (daily.get(i.date) ?? new Decimal(0)).plus(i.amt));

  const horizons = input.horizons.map((days) => {
    const end = addDays(input.today, days);
    const inH = future.filter((i) => i.date <= end);
    const firmIn = sum(inH, (i) => i.certainty === 'FIRM' && i.amt.gt(0));
    const firmOut = sum(inH, (i) => i.certainty === 'FIRM' && i.amt.lt(0)).abs();
    const estIn = sum(inH, (i) => i.certainty === 'ESTIMATED' && i.amt.gt(0));
    const estOut = sum(inH, (i) => i.certainty === 'ESTIMATED' && i.amt.lt(0)).abs();
    let run = opening;
    let low = { date: input.today, amount: opening };
    for (let d = 0; d <= days; d++) {
      const day = addDays(input.today, d);
      run = run.plus(daily.get(day) ?? 0);
      if (run.lt(low.amount)) low = { date: day, amount: run };
    }
    return {
      days,
      end,
      firmIn: firmIn.toFixed(2),
      firmOut: firmOut.toFixed(2),
      estimatedIn: estIn.toFixed(2),
      estimatedOut: estOut.toFixed(2),
      closingFirm: opening.plus(firmIn).minus(firmOut).toFixed(2),
      closingWithEstimates: opening.plus(firmIn).minus(firmOut).plus(estIn).minus(estOut).toFixed(2),
      lowest: { date: low.date, amount: low.amount.toFixed(2) },
    };
  });

  const weeks: ForecastResult['weeks'] = [];
  let closing = opening;
  for (let start = 0; start <= max; start += 7) {
    const s = addDays(input.today, start);
    const e = addDays(input.today, Math.min(start + 6, max));
    const w = future.filter((i) => i.date >= s && i.date <= e);
    const firmNet = sum(w, (i) => i.certainty === 'FIRM');
    const estNet = sum(w, (i) => i.certainty === 'ESTIMATED');
    closing = closing.plus(firmNet).plus(estNet);
    weeks.push({ start: s, end: e, firmNet: firmNet.toFixed(2), estimatedNet: estNet.toFixed(2), closing: closing.toFixed(2) });
  }

  return {
    opening: opening.toFixed(2),
    overdue: { in: sum(past, (i) => i.amt.gt(0)).toFixed(2), out: sum(past, (i) => i.amt.lt(0)).abs().toFixed(2), count: past.length },
    horizons,
    weeks,
  };
}

/** Vadesi geçmiş gün sayısı (yardımcı) */
export const overdueDays = (due: string, today: string) => Math.max(0, daysBetween(due, today));
