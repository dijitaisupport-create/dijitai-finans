// ---------------------------------------------------------------- Paket 09.18: şube personel ihtiyacı ve görev bazlı eksikler

/**
 * İhtiyaç kuralı kapsamı. Bir gün için en özel kapsam geçerlidir: DATE (tarih / özel gün) > DOW (haftanın günü) > WEEKDAY/WEEKEND.
 * Bir günde DATE kuralı varsa o günün bütün ihtiyacı DATE kurallarıdır (diğerleri o gün uygulanmaz).
 */
export const NEED_SCOPES = ['WEEKDAY', 'WEEKEND', 'DOW', 'DATE'] as const;
export type NeedScope = (typeof NEED_SCOPES)[number];

export interface StaffingNeedRule {
  id: string;
  scope: NeedScope;
  /** DOW için 1=Pzt … 7=Paz */
  weekday?: number | null;
  /** DATE için YYYY-AA-GG */
  date?: string | null;
  /** Görev veya departman: tam olarak biri dolu (Paket 09.32) */
  jobRoleId?: string | null;
  departmentId?: string | null;
  /** "HH:MM"; bitiş başlangıçtan küçük/eşitse gece yarısını geçer ("16:00"–"00:00" = 16:00–24:00) */
  start: string;
  end: string;
  count: number;
}

export interface CoverageShift {
  employeeId: string;
  jobRoleId: string | null;
  /** Vardiyanın (yoksa personelin) departmanı; kişi bir dilimde tek departmanda sayılır */
  departmentId?: string | null;
  /** Günün başından dakika (önceki gün başlayan vardiya negatif başlar) */
  start: number;
  end: number;
  breakMinutes: number;
  /** Mola başlangıcı (günün başından dakika). Girilmemişse vardiyanın ortasına yerleştirilir ve "tahmini" işaretlenir */
  breakStart?: number | null;
}

export type CoverageStatus = 'SHORT' | 'UNPLANNED' | 'OVER' | 'OK';
export interface CoverageRange {
  /** Görev bazlı ihtiyaçta görev; departman bazlı ihtiyaçta null */
  jobRoleId: string | null;
  departmentId: string | null;
  start: number;
  end: number;
  need: number;
  planned: number;
  /** need − planned (eksik +, fazla −) */
  gap: number;
  status: CoverageStatus;
  /** Bu aralıktaki eksiklik yalnız mola nedeniyle mi (mola dışında ihtiyaç karşılanıyor) */
  breakCaused: boolean;
}
export interface DayCoverage {
  date: string;
  /** Uygulanan kural kapsamı; null = bu gün için ihtiyaç tanımı yok (uyarı üretilmez) */
  scope: NeedScope | null;
  ranges: CoverageRange[];
  shortages: CoverageRange[];
  overstaffed: CoverageRange[];
  /** İhtiyaç olup hiç kimsenin planlanmadığı aralıklar */
  unplanned: CoverageRange[];
  /** Molası saatsiz girilen ve ortaya yerleştirilen vardiya sayısı */
  estimatedBreaks: number;
}

const STEP = 15;
export const hm = (s: string) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw new Error(`Saat biçimi SS:DD olmalı: ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
};
export const fmtMin = (m: number) => {
  const x = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
};
/** Kuralın günün başından dakika aralığı (gece yarısını geçen kural ertesi güne taşar) */
export function needWindow(r: { start: string; end: string }): { start: number; end: number } {
  const s = hm(r.start);
  let e = hm(r.end);
  if (e <= s) e += 1440;
  return { start: s, end: e };
}

/**
 * "Şu an" bu aralıkta mı? Gece yarısını geçen aralık ("22:45"–"01:45") ve gün sonu ("24:00") desteklenir.
 * `time` aynı günün yerel saatidir (HH:MM).
 */
export function inNeedRange(r: { start: string; end: string }, time: string): boolean {
  const t = hm(time);
  const s = hm(r.start);
  const e = r.end === '24:00' ? 1440 : needWindow(r).end;
  return s <= t && t < e;
}

/** Aralık bu saatten sonra hâlâ sürüyor mu (bitmemiş)? Gece yarısını geçen aralık için bitiş ertesi gündür. */
export function needRangeNotEnded(r: { start: string; end: string }, time: string): boolean {
  const e = r.end === '24:00' ? 1440 : needWindow(r).end;
  return e > hm(time);
}

const isoDow = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};

/** O gün uygulanacak kurallar ve kapsamı */
export function rulesForDate(rules: StaffingNeedRule[], date: string): { scope: NeedScope | null; rules: StaffingNeedRule[] } {
  const byDate = rules.filter((r) => r.scope === 'DATE' && r.date === date);
  if (byDate.length) return { scope: 'DATE', rules: byDate };
  const dow = isoDow(date);
  const byDow = rules.filter((r) => r.scope === 'DOW' && r.weekday === dow);
  if (byDow.length) return { scope: 'DOW', rules: byDow };
  const base = rules.filter((r) => r.scope === (dow >= 6 ? 'WEEKEND' : 'WEEKDAY'));
  return base.length ? { scope: dow >= 6 ? 'WEEKEND' : 'WEEKDAY', rules: base } : { scope: null, rules: [] };
}

export function validateNeed(r: Omit<StaffingNeedRule, 'id'>): string | null {
  if (!NEED_SCOPES.includes(r.scope)) return 'Geçersiz kapsam';
  if (!r.jobRoleId === !r.departmentId) return 'Görev veya departmandan birini seçin';
  if (r.scope === 'DOW' && !(r.weekday && r.weekday >= 1 && r.weekday <= 7)) return 'Haftanın gününü seçin';
  if (r.scope === 'DATE' && !(r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date))) return 'Tarihi seçin';
  if (!Number.isInteger(r.count) || r.count < 1 || r.count > 99) return 'Kişi sayısı 1–99 olmalı';
  try {
    const w = needWindow(r);
    if (w.end - w.start > 1440) return 'Aralık en fazla 24 saat olabilir';
    if (w.start % STEP || w.end % STEP) return 'Saatler 15 dakikalık adımlarla girilir';
  } catch (e) {
    return (e as Error).message;
  }
  return null;
}

/** Vardiyanın mola aralığı (günün başından dakika) */
export function breakWindow(s: CoverageShift): { start: number; end: number; estimated: boolean } | null {
  if (!s.breakMinutes) return null;
  if (s.breakStart !== null && s.breakStart !== undefined) return { start: s.breakStart, end: s.breakStart + s.breakMinutes, estimated: false };
  const mid = s.start + Math.floor((s.end - s.start - s.breakMinutes) / 2 / STEP) * STEP;
  return { start: mid, end: mid + s.breakMinutes, estimated: true };
}

/**
 * Görev × 15 dakikalık dilim bazında planlanan kişi sayısını ihtiyaçla karşılaştırır. Bir çalışan bir dilimde yalnız
 * bir görevi karşılar (vardiyasının görevi); aynı kişinin aynı saatte ikinci vardiyası veritabanında zaten engellidir,
 * yine de aynı dilimde kişi bir kez sayılır. Mola dakikaları çalışmıyor sayılır. İhtiyaç tanımı yoksa uyarı üretilmez.
 */
export function dayCoverage(date: string, rules: StaffingNeedRule[], shifts: CoverageShift[]): DayCoverage {
  const { scope, rules: today } = rulesForDate(rules, date);
  const empty: DayCoverage = { date, scope, ranges: [], shortages: [], overstaffed: [], unplanned: [], estimatedBreaks: 0 };
  if (!today.length) return empty;
  const breaks = new Map<CoverageShift, ReturnType<typeof breakWindow>>();
  for (const s of shifts) breaks.set(s, breakWindow(s));
  const estimatedBreaks = [...breaks.values()].filter((b) => b?.estimated).length;
  // Hedef (görev veya departman) → dilim → ihtiyaç (aynı hedef için çakışan kurallar toplanır)
  const keyOf = (r: { jobRoleId?: string | null; departmentId?: string | null }) => (r.jobRoleId ? `R:${r.jobRoleId}` : `D:${r.departmentId}`);
  const needMap = new Map<string, Map<number, number>>();
  for (const r of today) {
    const w = needWindow(r);
    const m = needMap.get(keyOf(r)) ?? new Map<number, number>();
    for (let t = w.start; t < w.end; t += STEP) m.set(t, (m.get(t) ?? 0) + r.count);
    needMap.set(keyOf(r), m);
  }
  const ranges: CoverageRange[] = [];
  for (const [key, slots] of needMap) {
    const isRole = key.startsWith('R:');
    const id = key.slice(2);
    const matches = (s: CoverageShift) => (isRole ? s.jobRoleId === id : (s.departmentId ?? null) === id);
    const times = [...slots.keys()].sort((a, b) => a - b);
    let cur: CoverageRange | null = null;
    for (const t of times) {
      // Kişi bir dilimde bir kez sayılır (Set); aynı kişinin aynı saatte ikinci vardiyası zaten engellidir
      const counted = new Set<string>();
      const countedNoBreak = new Set<string>();
      for (const s of shifts) {
        if (!matches(s) || s.start > t || s.end < t + STEP) continue;
        countedNoBreak.add(s.employeeId);
        const b = breaks.get(s);
        if (b && b.start < t + STEP && b.end > t) continue;
        counted.add(s.employeeId);
      }
      const need = slots.get(t)!;
      const planned = counted.size;
      const status: CoverageStatus = planned === 0 ? 'UNPLANNED' : planned < need ? 'SHORT' : planned > need ? 'OVER' : 'OK';
      const breakCaused = planned < need && countedNoBreak.size >= need;
      if (cur && cur.end === t && cur.need === need && cur.planned === planned && cur.breakCaused === breakCaused) cur.end = t + STEP;
      else {
        cur = { jobRoleId: isRole ? id : null, departmentId: isRole ? null : id, start: t, end: t + STEP, need, planned, gap: need - planned, status, breakCaused };
        ranges.push(cur);
      }
    }
  }
  ranges.sort((a, b) => a.start - b.start || (a.jobRoleId ?? `~${a.departmentId}`).localeCompare(b.jobRoleId ?? `~${b.departmentId}`));
  return {
    date,
    scope,
    ranges,
    shortages: ranges.filter((r) => r.status === 'SHORT' || r.status === 'UNPLANNED'),
    overstaffed: ranges.filter((r) => r.status === 'OVER'),
    unplanned: ranges.filter((r) => r.status === 'UNPLANNED'),
    estimatedBreaks,
  };
}
