/**
 * Paket 09.10–09.12 — haftalık vardiya ve puantaj hesapları (saf işlevler).
 *
 * Saatler İstanbul YEREL duvar saatidir ve "YYYY-MM-DDTHH:MM:SS" biçiminde taşınır (saat dilimi dönüşümü yok; Türkiye
 * yaz saati uygulamadığından gün uzunluğu sabittir). Gece yarısını geçen vardiyada bitiş ertesi gündür. Vardiya saatinin
 * başlaması çalışıldığı anlamına gelmez: gerçekleşen çalışma ayrı kayıttır. Yasal fazla mesai, ücret veya kesinti
 * HESAPLANMAZ; yalnız hedef saatin üzerindeki süre bilgi olarak gösterilir.
 */
/** Vardiya/çalışma girişinin iş kuralı hatası (API 422 olarak döner) */
export class ScheduleError extends Error {}

export type ShiftKind = 'WORK' | 'WEEKLY_OFF' | 'ANNUAL_LEAVE' | 'OTHER_LEAVE' | 'SICK_LEAVE';
export const SHIFT_KIND_LABEL: Record<ShiftKind, string> = { WORK: 'Çalışma', WEEKLY_OFF: 'Haftalık izin', ANNUAL_LEAVE: 'Yıllık izin', OTHER_LEAVE: 'Diğer izin', SICK_LEAVE: 'Raporlu' };
/** Paket 09.32: çalışma dışı (izin veya rapor) günü */
export const isLeaveKind = (k: string) => k === 'WEEKLY_OFF' || k === 'ANNUAL_LEAVE' || k === 'OTHER_LEAVE' || k === 'SICK_LEAVE';
export const WEEKDAY_SHORT = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'] as const;
export const WEEKDAY_LONG = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'] as const;

/** Varsayılan görevler (merkez düzenler, yenisini ekler) */
export const DEFAULT_JOB_ROLES = ['Şube müdürü', 'Şube müdür yardımcısı', 'Barista', 'Kasiyer', 'Garson', 'Servis personeli', 'Mutfak personeli', 'Aşçı', 'Temizlik personeli', 'Otopark görevlisi', 'Depo personeli', 'Merkez personeli'] as const;
/** Varsayılan vardiya şablonları (şube düzenler). Mola varsayılan 0: mola süresi şube tarafından girilir, varsayılmaz. */
export const DEFAULT_SHIFT_TEMPLATES: { name: string; kind: ShiftKind; startTime: string | null; endTime: string | null }[] = [
  { name: 'Sabah', kind: 'WORK', startTime: '08:00', endTime: '16:00' },
  { name: 'Ara', kind: 'WORK', startTime: '12:00', endTime: '20:00' },
  { name: 'Akşam', kind: 'WORK', startTime: '16:00', endTime: '00:00' },
  { name: 'Özel çalışma', kind: 'WORK', startTime: null, endTime: null },
  { name: 'Haftalık izin', kind: 'WEEKLY_OFF', startTime: null, endTime: null },
  { name: 'Yıllık izin', kind: 'ANNUAL_LEAVE', startTime: null, endTime: null },
  { name: 'Diğer izin', kind: 'OTHER_LEAVE', startTime: null, endTime: null },
  { name: 'Raporlu', kind: 'SICK_LEAVE', startTime: null, endTime: null },
];

const ms = (s: string) => Date.parse(`${s.length === 16 ? `${s}:00` : s}Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 19);
export const addDaysIso = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Tarihin haftasının pazartesisi */
export function weekStartOf(date: string): string {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0=Paz
  return addDaysIso(date, dow === 0 ? -6 : 1 - dow);
}
export const weekDates = (weekStart: string) => Array.from({ length: 7 }, (_, i) => addDaysIso(weekStart, i));
/** 1=Pzt … 7=Paz */
export const isoDow = (date: string) => ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** Gün + başlangıç/bitiş saatinden yerel zaman aralığı. Bitiş ≤ başlangıç ise (ör. 16:00–00:00) bitiş ertesi gündür. */
export function shiftTimes(date: string, start: string, end: string): { startsAt: string; endsAt: string } {
  if (!HHMM.test(start) || !HHMM.test(end)) throw new ScheduleError('Saat SS:DD biçiminde olmalı');
  const s = ms(`${date}T${start}:00`);
  let e = ms(`${date}T${end}:00`);
  if (e <= s) e += 86400000;
  if (e - s > 16 * 3600000) throw new ScheduleError('Bir vardiya en fazla 16 saat olabilir');
  return { startsAt: iso(s), endsAt: iso(e) };
}

/** Net çalışma dakikası = süre − mola (mola süreden uzunsa hata) */
export function netMinutes(startsAt: string, endsAt: string, breakMinutes = 0): number {
  const m = Math.round((ms(endsAt) - ms(startsAt)) / 60000);
  if (m <= 0) throw new ScheduleError('Bitiş başlangıçtan sonra olmalı');
  if (breakMinutes >= m) throw new ScheduleError('Mola çalışma süresinden kısa olmalı');
  return m - breakMinutes;
}
/**
 * Gerçekleşen kayıt için güvenli süre (görünüm/puantaj): hata atmaz. Telefonla birkaç saniyede açılıp kapanan veya
 * molası süresinden uzun kayıtlar 0 dakika sayılır (inceleme bayrağı ayrıca gösterilir).
 */
export function workedMinutes(startsAt: string, endsAt: string, breakMinutes = 0): number {
  const m = Math.round((ms(endsAt) - ms(startsAt)) / 60000);
  return Math.max(0, m - Math.max(0, breakMinutes));
}
export const fmtMinutes = (m: number) => `${Math.floor(m / 60)} sa${m % 60 ? ` ${m % 60} dk` : ''}`;
export const hhmm = (localIso: string) => localIso.slice(11, 16);

export interface PlannedShift {
  id?: string;
  employeeId: string;
  branchId: string;
  workDate: string;
  kind: ShiftKind;
  startsAt: string | null;
  endsAt: string | null;
  breakMinutes: number;
}

export interface Conflict {
  code: 'OVERLAP' | 'ON_LEAVE' | 'HAS_WORK' | 'LEAVE_EXISTS' | 'INACTIVE';
  message: string;
  withShiftId?: string;
  otherBranchId?: string;
}

/**
 * Yeni satırın mevcut satırlarla çatışması. Aynı kişinin çalışma saatleri hiçbir şubede kesişemez; izinli güne çalışma
 * verilemez; çalışması olan güne izin yazılamaz (önce çalışma kaldırılır). Veritabanı aynı kuralı ayrıca uygular.
 */
export function conflictsFor(row: PlannedShift, existing: PlannedShift[], branchName: (id: string) => string = () => 'başka şube'): Conflict[] {
  const out: Conflict[] = [];
  const mine = existing.filter((x) => x.employeeId === row.employeeId && !(row.id && x.id === row.id));
  if (row.kind === 'WORK') {
    const s = ms(row.startsAt!);
    const e = ms(row.endsAt!);
    for (const x of mine) {
      if (x.kind === 'WORK' && x.startsAt && x.endsAt && ms(x.startsAt) < e && s < ms(x.endsAt)) {
        out.push({ code: 'OVERLAP', message: `${hhmm(x.startsAt)}–${hhmm(x.endsAt)} saatlerinde ${x.branchId === row.branchId ? 'bu şubede' : branchName(x.branchId)} vardiyası var`, withShiftId: x.id, ...(x.branchId !== row.branchId ? { otherBranchId: x.branchId } : {}) });
      }
      if (x.kind !== 'WORK' && x.workDate === row.workDate) out.push({ code: 'ON_LEAVE', message: `Bu gün ${SHIFT_KIND_LABEL[x.kind].toLocaleLowerCase('tr-TR')} olarak işaretli`, withShiftId: x.id });
    }
  } else {
    for (const x of mine.filter((y) => y.workDate === row.workDate)) {
      if (x.kind === 'WORK') out.push({ code: 'HAS_WORK', message: `Bu gün ${x.branchId === row.branchId ? 'bu şubede' : branchName(x.branchId)} çalışması var; önce kaldırın`, withShiftId: x.id });
      else out.push({ code: 'LEAVE_EXISTS', message: 'Bu gün için izin zaten girilmiş', withShiftId: x.id });
    }
  }
  return out;
}

/** Geçen haftanın satırlarını yeni haftaya taşır (7 gün ileri); izinler dahil. Çatışma kontrolü kaydederken yapılır. */
export function copyWeek<T extends PlannedShift>(rows: T[], days = 7): T[] {
  const sh = (v: string | null) => (v ? iso(ms(v) + days * 86400000) : null);
  return rows.map((r) => ({ ...r, id: undefined, workDate: addDaysIso(r.workDate, days), startsAt: sh(r.startsAt), endsAt: sh(r.endsAt) }));
}

/** Kişi başına haftalık planlanan net dakika (yalnız WORK), izin günü sayısı ve hedefe göre fark */
export function weeklyTotals(rows: PlannedShift[], targets: Record<string, number | null | undefined> = {}): Record<string, { minutes: number; days: number; leaveDays: number; target: number | null; overTarget: number | null }> {
  const out: Record<string, { minutes: number; days: number; leaveDays: number; target: number | null; overTarget: number | null }> = {};
  for (const r of rows) {
    const o = (out[r.employeeId] ??= { minutes: 0, days: 0, leaveDays: 0, target: targets[r.employeeId] ?? null, overTarget: null });
    if (r.kind === 'WORK') {
      o.minutes += netMinutes(r.startsAt!, r.endsAt!, r.breakMinutes);
      o.days = new Set(rows.filter((x) => x.employeeId === r.employeeId && x.kind === 'WORK').map((x) => x.workDate)).size;
    } else o.leaveDays++;
  }
  for (const o of Object.values(out)) o.overTarget = o.target === null ? null : o.minutes - o.target;
  return out;
}

/** Şablondan satır (WORK şablonunda saat yoksa özel saat gerekir) */
export function fromTemplate(t: { kind: ShiftKind; startTime: string | null; endTime: string | null; breakMinutes: number }, date: string, custom?: { start: string; end: string; breakMinutes?: number }): Pick<PlannedShift, 'kind' | 'startsAt' | 'endsAt' | 'breakMinutes'> {
  if (t.kind !== 'WORK') return { kind: t.kind, startsAt: null, endsAt: null, breakMinutes: 0 };
  const start = custom?.start ?? t.startTime;
  const end = custom?.end ?? t.endTime;
  if (!start || !end) throw new ScheduleError('Özel çalışma için başlangıç ve bitiş saatini girin');
  return { kind: 'WORK', ...shiftTimes(date, start, end), breakMinutes: custom?.breakMinutes ?? t.breakMinutes };
}

// ---------------------------------------------------------------- puantaj (Paket 09.12)

export type WorkStatus = 'STARTED' | 'WORKED' | 'ABSENT' | 'LEAVE';
export const WORK_STATUS_LABEL: Record<WorkStatus, string> = { STARTED: 'İşe başladı', WORKED: 'Çalıştı', ABSENT: 'Gelmedi', LEAVE: 'İzinli' };

export interface WorkMetrics {
  netMinutes: number | null;
  lateMinutes: number | null;
  earlyLeaveMinutes: number | null;
  plannedMinutes: number | null;
  /** Planlanandan fazla çalışılan dakika (yalnız bilgi; yasal fazla mesai değildir) */
  overPlanMinutes: number | null;
}

/**
 * Planlanan ve gerçekleşen karşılaştırması. Gerçekleşen yoksa (teyit edilmedi) değerler null'dır: varsayım yapılmaz.
 * 5 dakikaya kadar gecikme/erken çıkış gösterilir ama "geç kaldı" sayılmaz (tolerans parametre).
 */
export function workMetrics(planned: { startsAt: string | null; endsAt: string | null; breakMinutes: number } | null, actual: { status: WorkStatus; start: string | null; end: string | null; breakMinutes: number } | null, tolerance = 5): WorkMetrics {
  const plannedMinutes = planned?.startsAt && planned.endsAt ? netMinutes(planned.startsAt, planned.endsAt, planned.breakMinutes) : null;
  if (!actual || actual.status === 'ABSENT' || actual.status === 'LEAVE' || !actual.start) return { netMinutes: actual?.status === 'ABSENT' || actual?.status === 'LEAVE' ? 0 : null, lateMinutes: null, earlyLeaveMinutes: null, plannedMinutes, overPlanMinutes: null };
  const late = planned?.startsAt ? Math.round((ms(actual.start) - ms(planned.startsAt)) / 60000) : null;
  const net = actual.end ? workedMinutes(actual.start, actual.end, actual.breakMinutes) : null;
  const early = planned?.endsAt && actual.end ? Math.round((ms(planned.endsAt) - ms(actual.end)) / 60000) : null;
  return {
    netMinutes: net,
    lateMinutes: late !== null && late > tolerance ? late : 0,
    earlyLeaveMinutes: early !== null ? (early > tolerance ? early : 0) : null,
    plannedMinutes,
    overPlanMinutes: net !== null && plannedMinutes !== null && net > plannedMinutes ? net - plannedMinutes : net !== null && plannedMinutes !== null ? 0 : null,
  };
}

export interface TimesheetRow {
  employeeId: string;
  plannedMinutes: number;
  workedMinutes: number;
  /** Gerçekleşeni teyit edilmemiş planlı vardiya sayısı */
  unconfirmed: number;
  lateCount: number;
  lateMinutes: number;
  earlyCount: number;
  absentDays: number;
  leaveDays: number;
  target: number | null;
  /** Hedef üzerindeki süre (dönem hedefi = haftalık hedef × hafta sayısı; yalnız bilgi) */
  overTarget: number | null;
}

/** Haftalık/aylık puantaj özeti. Teyitsiz vardiya çalışılmış sayılmaz, ayrı sayılır. */
export function timesheet(rows: { employeeId: string; planned: Parameters<typeof workMetrics>[0]; actual: Parameters<typeof workMetrics>[1]; leaveKind?: boolean }[], weeklyTarget: Record<string, number | null>, weeks: number): TimesheetRow[] {
  const out = new Map<string, TimesheetRow>();
  for (const r of rows) {
    const o = out.get(r.employeeId) ?? { employeeId: r.employeeId, plannedMinutes: 0, workedMinutes: 0, unconfirmed: 0, lateCount: 0, lateMinutes: 0, earlyCount: 0, absentDays: 0, leaveDays: 0, target: weeklyTarget[r.employeeId] != null ? weeklyTarget[r.employeeId]! * weeks : null, overTarget: null };
    if (r.leaveKind) {
      o.leaveDays++;
      out.set(r.employeeId, o);
      continue;
    }
    const m = workMetrics(r.planned, r.actual);
    o.plannedMinutes += m.plannedMinutes ?? 0;
    if (!r.actual || (r.actual.status === 'STARTED' && !r.actual.end)) {
      if (r.planned) o.unconfirmed++;
    } else if (r.actual.status === 'ABSENT') o.absentDays++;
    else if (r.actual.status === 'LEAVE') o.leaveDays++;
    o.workedMinutes += m.netMinutes ?? 0;
    if ((m.lateMinutes ?? 0) > 0) {
      o.lateCount++;
      o.lateMinutes += m.lateMinutes!;
    }
    if ((m.earlyLeaveMinutes ?? 0) > 0) o.earlyCount++;
    out.set(r.employeeId, o);
  }
  for (const o of out.values()) o.overTarget = o.target === null ? null : Math.max(0, o.workedMinutes - o.target);
  return [...out.values()];
}
