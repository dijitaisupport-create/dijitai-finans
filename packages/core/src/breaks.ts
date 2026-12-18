// ---------------------------------------------------------------- Paket 09.33: gerçek mola hesapları
//
// Gerçekleşen mola (work_break) ile planlanan mola (work_shift.breakMinutes) ayrı tutulur. Planlanan mola hiçbir zaman
// gerçekleşmiş sayılmaz; aşım yalnız operasyonel bilgidir (kesinti veya disiplin işlemi üretmez).

const ms = (s: string) => Date.parse(`${s.length === 16 ? `${s}:00` : s.slice(0, 19)}Z`);

export interface BreakSpan {
  /** Yerel saat "YYYY-AA-GGTSS:DD:ss" */
  startedAt: string;
  endedAt: string | null;
}

export interface BreakSummary {
  /** Açık mola varsa başlangıcı */
  openSince: string | null;
  /** Açık molanın şimdiye kadarki süresi (dk) */
  currentMinutes: number;
  /** Mesaideki toplam gerçek mola (açık mola şimdiye kadar dahil, dk) */
  totalMinutes: number;
  /** Kapanmış molaların toplamı (puantaja yazılan, dk) */
  closedMinutes: number;
  count: number;
  plannedMinutes: number;
  /** Planlanan mola hakkından kalan (dk; planlanan yoksa null) */
  remainingMinutes: number | null;
  /** Planlananın üstüne çıkılan (dk) */
  overMinutes: number;
}

/** Dakika: yarım dakikalar aşağı yuvarlanır (saniye hassasiyeti saklanır, gösterim dakikadır) */
export function spanMinutes(from: string, to: string): number {
  return Math.max(0, Math.floor((ms(to) - ms(from)) / 60000));
}

/** Mesai içindeki molaların özeti. Gece yarısını geçen mola tek parça sayılır (tarih değil zaman damgası kullanılır). */
export function breakSummary(breaks: BreakSpan[], now: string, plannedMinutes: number): BreakSummary {
  const open = breaks.find((b) => !b.endedAt) ?? null;
  const closedMinutes = breaks.filter((b) => b.endedAt).reduce((a, b) => a + spanMinutes(b.startedAt, b.endedAt!), 0);
  const currentMinutes = open ? spanMinutes(open.startedAt, now) : 0;
  const totalMinutes = closedMinutes + currentMinutes;
  return {
    openSince: open?.startedAt ?? null,
    currentMinutes,
    totalMinutes,
    closedMinutes,
    count: breaks.length,
    plannedMinutes,
    remainingMinutes: plannedMinutes > 0 ? Math.max(0, plannedMinutes - totalMinutes) : null,
    overMinutes: plannedMinutes > 0 ? Math.max(0, totalMinutes - plannedMinutes) : 0,
  };
}

/**
 * Mola düzeltme talebinin doğrulaması: mola mesai aralığında olmalı, başlangıç bitişten önce, en çok 12 saat. Bitiş
 * başlangıçtan önceyse ertesi güne geçtiği kabul edilir (gece yarısı).
 */
export function normalizeBreakClaim(baseDate: string, start: string, end: string): { start: string; end: string } {
  const s = `${baseDate}T${start}:00`;
  let e = `${baseDate}T${end}:00`;
  if (e <= s) {
    const d = new Date(Date.parse(`${baseDate}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    e = `${d}T${end}:00`;
  }
  return { start: s, end: e };
}

export function breakWithinRecord(b: { start: string; end: string }, rec: { start: string; end: string | null }, now: string): string | null {
  if (b.end <= b.start) return 'Mola bitişi başlangıçtan sonra olmalı';
  if (ms(b.end) - ms(b.start) > 12 * 3600_000) return 'Mola 12 saatten uzun olamaz';
  if (b.start < rec.start) return 'Mola mesai başlangıcından önce olamaz';
  if (b.end > (rec.end ?? now)) return rec.end ? 'Mola mesai bitişinden sonra olamaz' : 'Mola bitişi henüz gelmedi';
  return null;
}

/** Vardiyanın planlanan mola süresi (aynı gün birden fazla vardiya varsa toplam) */
export function plannedBreakMinutes(shifts: { kind: string; breakMinutes: number }[]): number {
  return shifts.filter((s) => s.kind === 'WORK').reduce((a, s) => a + (s.breakMinutes || 0), 0);
}
