import { daysBetween } from './aging';

/**
 * Masraf kartı takvimi. Kart, başlangıç ayından itibaren her `intervalMonths` ayda bir
 * (bitiş ayı dahil) ödenir; vade günü 1–28 arasıdır (her ayda var olur).
 */
export interface ScheduleCard {
  startMonth: string;
  endMonth?: string | null;
  intervalMonths: number;
  dueDay: number;
}

export function monthIndex(m: string): number {
  const [y, mm] = m.split('-').map(Number);
  return y * 12 + (mm - 1);
}

export function isDueInMonth(c: ScheduleCard, month: string): boolean {
  if (month < c.startMonth) return false;
  if (c.endMonth && month > c.endMonth) return false;
  return (monthIndex(month) - monthIndex(c.startMonth)) % c.intervalMonths === 0;
}

export function dueDateOf(c: ScheduleCard, month: string): string {
  return `${month}-${String(c.dueDay).padStart(2, '0')}`;
}

export type OccurrenceStatus = 'RECORDED' | 'OVERDUE' | 'DUE_SOON' | 'UPCOMING';

/** Kayıt yoksa: vadesi geçmiş / 7 gün içinde / ileride */
export function occurrenceStatus(dueDate: string, today: string, recorded: boolean): OccurrenceStatus {
  if (recorded) return 'RECORDED';
  const d = daysBetween(today, dueDate);
  if (d < 0) return 'OVERDUE';
  if (d <= 7) return 'DUE_SOON';
  return 'UPCOMING';
}
