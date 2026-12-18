// ---------------------------------------------------------------- Paket 09.32: şube yöneticisi ekip merkezi
//
// Saf işlevler: vardiya grubu, kişinin anlık durumu (planlanan ≠ gerçekleşen), ekip sayaçları ve akıllı uyarılar.
// Unvan, departman, sorumluluk ve sistem yetkisi birbirinden bağımsızdır; buradaki hiçbir sonuç yetki vermez.

export type ShiftGroupKind = 'MORNING' | 'MID' | 'EVENING' | 'NIGHT' | 'CUSTOM';
export const SHIFT_GROUPS: ShiftGroupKind[] = ['MORNING', 'MID', 'EVENING', 'NIGHT', 'CUSTOM'];
export const SHIFT_GROUP_LABEL: Record<ShiftGroupKind, string> = {
  MORNING: 'Sabah ekibi',
  MID: 'Ara ekip',
  EVENING: 'Akşam ekibi',
  NIGHT: 'Gece ekibi',
  CUSTOM: 'Özel vardiyalar',
};

/** Şablonu olmayan vardiyanın grubu başlangıç saatinden çıkarılır (05–10 sabah, 10–14 ara, 14–20 akşam, diğer gece). */
export function groupFromStart(hhmm: string | null | undefined): ShiftGroupKind {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return 'CUSTOM';
  if (hhmm >= '05:00' && hhmm < '10:00') return 'MORNING';
  if (hhmm >= '10:00' && hhmm < '14:00') return 'MID';
  if (hhmm >= '14:00' && hhmm < '20:00') return 'EVENING';
  return 'NIGHT';
}

export type PresenceStatus =
  | 'NOT_PLANNED'
  | 'WEEKLY_OFF'
  | 'ON_LEAVE'
  | 'SICK'
  | 'NOT_STARTED'
  | 'LATE'
  | 'WORKING'
  | 'ON_BREAK'
  | 'DONE'
  | 'ABSENT'
  | 'UNPLANNED_WORKING'
  | 'AWAY';

export const PRESENCE_LABEL: Record<PresenceStatus, string> = {
  NOT_PLANNED: 'Planlanmadı',
  WEEKLY_OFF: 'Haftalık izin',
  ON_LEAVE: 'İzinli',
  SICK: 'Raporlu',
  NOT_STARTED: 'Henüz başlamadı',
  LATE: 'Gecikiyor',
  WORKING: 'Mesaide',
  ON_BREAK: 'Molada (plana göre)',
  DONE: 'Mesaisini tamamladı',
  ABSENT: 'Gelmedi',
  UNPLANNED_WORKING: 'Plansız çalışıyor',
  AWAY: 'Başka şubede görevli',
};

/** Durumun tonu (renk tek başına anlam taşımaz; metin her zaman yanında) */
export const PRESENCE_TONE: Record<PresenceStatus, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  NOT_PLANNED: 'neutral',
  WEEKLY_OFF: 'neutral',
  ON_LEAVE: 'info',
  SICK: 'info',
  NOT_STARTED: 'neutral',
  LATE: 'warning',
  WORKING: 'success',
  ON_BREAK: 'info',
  DONE: 'neutral',
  ABSENT: 'danger',
  UNPLANNED_WORKING: 'warning',
  AWAY: 'info',
};

export interface PresenceShift {
  kind: string;
  /** Yerel saat "YYYY-AA-GGTSS:DD:ss" */
  startsAt: string | null;
  endsAt: string | null;
  breakMinutes: number;
  breakStart: string | null;
}
export interface PresenceRecord {
  /** STARTED, WORKED, ABSENT, LEAVE */
  status: string;
  actualStart: string | null;
  actualEnd: string | null;
}
export interface PresenceInput {
  /** Yerel saat "YYYY-AA-GGTSS:DD:ss" */
  now: string;
  graceMinutes: number;
  /** Kişinin o günkü bu şubedeki satırları (çalışma ve izin) */
  shifts: PresenceShift[];
  record: PresenceRecord | null;
}
export interface Presence {
  status: PresenceStatus;
  /** Planlanan başlangıçtan tolerans sonrası giriş yaptı veya hâlâ gelmedi */
  late: boolean;
  lateMinutes: number | null;
  plannedStart: string | null;
  plannedEnd: string | null;
}

const t = (s: string) => Date.parse(`${s.length === 16 ? `${s}:00` : s.slice(0, 19)}Z`);
const minutesBetween = (a: string, b: string) => Math.round((t(b) - t(a)) / 60000);

/** Planlanan mola aralığı (mola başlangıcı girilmemişse vardiyanın ortası) */
function breakWindow(s: PresenceShift): { from: number; to: number } | null {
  if (!s.breakMinutes || !s.startsAt || !s.endsAt) return null;
  if (s.breakStart) return { from: t(s.breakStart), to: t(s.breakStart) + s.breakMinutes * 60000 };
  const mid = t(s.startsAt) + Math.floor((t(s.endsAt) - t(s.startsAt) - s.breakMinutes * 60000) / 2);
  return { from: mid, to: mid + s.breakMinutes * 60000 };
}

/**
 * Kişinin seçilen andaki durumu. Planlanan (vardiya) ile gerçekleşen (mesai kaydı) ayrıdır: vardiya saatinin başlamış
 * olması kişinin çalıştığı anlamına gelmez. Mola kaydı tutulmadığı için "Molada" yalnız plana göredir.
 */
export function presence(i: PresenceInput): Presence {
  const work = i.shifts.filter((s) => s.kind === 'WORK' && s.startsAt && s.endsAt).sort((a, b) => a.startsAt!.localeCompare(b.startsAt!));
  const leave = i.shifts.find((s) => s.kind !== 'WORK');
  const r = i.record;
  const plannedStart = work[0]?.startsAt ?? null;
  const plannedEnd = work.length ? work[work.length - 1].endsAt : null;
  const base = { plannedStart, plannedEnd };
  if (!work.length) {
    if (r && r.actualStart && (r.status === 'STARTED' || r.status === 'WORKED')) return { ...base, status: r.actualEnd ? 'DONE' : 'UNPLANNED_WORKING', late: false, lateMinutes: null };
    if (leave) return { ...base, status: leave.kind === 'SICK_LEAVE' ? 'SICK' : leave.kind === 'WEEKLY_OFF' ? 'WEEKLY_OFF' : 'ON_LEAVE', late: false, lateMinutes: null };
    return { ...base, status: 'NOT_PLANNED', late: false, lateMinutes: null };
  }
  if (r?.status === 'ABSENT') return { ...base, status: 'ABSENT', late: false, lateMinutes: null };
  if (r?.status === 'LEAVE') return { ...base, status: 'ON_LEAVE', late: false, lateMinutes: null };
  const graceEnd = t(plannedStart!) + i.graceMinutes * 60000;
  const now = t(i.now);
  if (r?.actualStart) {
    const lateMin = minutesBetween(plannedStart!, r.actualStart);
    const late = t(r.actualStart) > graceEnd;
    if (r.actualEnd || r.status === 'WORKED') return { ...base, status: 'DONE', late, lateMinutes: late ? lateMin : null };
    const onBreak = work.some((s) => {
      const b = breakWindow(s);
      return !!b && b.from <= now && now < b.to;
    });
    return { ...base, status: onBreak ? 'ON_BREAK' : 'WORKING', late, lateMinutes: late ? lateMin : null };
  }
  if (now < graceEnd) return { ...base, status: 'NOT_STARTED', late: false, lateMinutes: null };
  if (now < t(plannedEnd!)) return { ...base, status: 'LATE', late: true, lateMinutes: minutesBetween(plannedStart!, i.now) };
  return { ...base, status: 'ABSENT', late: true, lateMinutes: null };
}

export interface TeamCounters {
  headcount: number;
  plannedToday: number;
  working: number;
  onBreak: number;
  late: number;
  absent: number;
  onLeave: number;
  sick: number;
  notStarted: number;
  done: number;
  away: number;
  visiting: number;
  unplannedWorking: number;
}

/**
 * Ekip sayaçları. `home` kişiler şubenin kendi personelidir; `visitors` bugün geçici olarak bu şubede çalışanlardır.
 * Kişi tek bir durumda sayılır; "geç kalan" ayrıca işaretlenir (geç gelip şu an mesaide olan da geç kalandır).
 */
export function teamCounters(home: { status: PresenceStatus; late: boolean; plannedHere: boolean }[], visitors: { status: PresenceStatus; late: boolean }[]): TeamCounters {
  const all = [...home.filter((p) => p.status !== 'AWAY'), ...visitors];
  const c = (s: PresenceStatus) => all.filter((p) => p.status === s).length;
  return {
    headcount: home.length,
    plannedToday: home.filter((p) => p.plannedHere).length + visitors.length,
    working: c('WORKING') + c('UNPLANNED_WORKING'),
    onBreak: c('ON_BREAK'),
    late: all.filter((p) => p.late && p.status !== 'ABSENT').length,
    absent: c('ABSENT'),
    onLeave: c('ON_LEAVE') + c('WEEKLY_OFF'),
    sick: c('SICK'),
    notStarted: c('NOT_STARTED'),
    done: c('DONE'),
    away: home.filter((p) => p.status === 'AWAY').length,
    visiting: visitors.length,
    unplannedWorking: c('UNPLANNED_WORKING'),
  };
}

// ---------------------------------------------------------------- sorumluluk türleri (09.27 genişletmesi)

/** Varsayılan sorumluluk şablonları (merkez düzenler ve genişletir); kritik olanlar için sorumlu yoksa uyarı üretilir */
export const DEFAULT_RESPONSIBILITIES: { name: string; kind: string; critical: boolean }[] = [
  { name: 'Açılış sorumlusu', kind: 'OPENING', critical: true },
  { name: 'Kapanış sorumlusu', kind: 'CLOSING', critical: true },
  { name: 'Vardiya sorumlusu', kind: 'SHIFT_LEAD', critical: true },
  { name: 'Kasa sorumlusu', kind: 'CASH', critical: true },
  { name: 'Bar sorumlusu', kind: 'BAR', critical: false },
  { name: 'Mal kabul sorumlusu', kind: 'GOODS_RECEIPT', critical: false },
  { name: 'Depo sorumlusu', kind: 'STORAGE', critical: false },
  { name: 'Salon sorumlusu', kind: 'FLOOR', critical: false },
  { name: 'Hijyen sorumlusu', kind: 'CLEANING', critical: false },
  { name: 'Sayım sorumlusu', kind: 'STOCK_COUNT', critical: false },
];

// ---------------------------------------------------------------- akıllı uyarılar

export type TeamAlertKind =
  | 'NO_SHOW'
  | 'DEPT_SHORT'
  | 'CRITICAL_UNOWNED'
  | 'CRITICAL_HOLDER_AWAY'
  | 'TASK_ON_LEAVE'
  | 'TOMORROW_NOT_READY'
  | 'NO_CLOSER'
  | 'DELIVERY_OPEN'
  | 'FORGOT_CLOCK_OUT';

export interface TeamAlert {
  /** Kararlı anahtar: aynı durum aynı anahtarı üretir, uyarı tekrar tekrar oluşmaz */
  key: string;
  kind: TeamAlertKind;
  severity: 'high' | 'medium';
  title: string;
  detail: string;
  /** İlgili hızlı işlem */
  action: 'SCHEDULE' | 'RESPONSIBILITY' | 'TASKS' | 'DELIVERIES' | 'RECORDS' | 'NEEDS' | null;
}

const UNAVAILABLE: PresenceStatus[] = ['ON_LEAVE', 'SICK', 'WEEKLY_OFF', 'ABSENT', 'NOT_PLANNED', 'AWAY'];

export interface AlertInput {
  now: string;
  people: { id: string; name: string; status: PresenceStatus; plannedEnd: string | null; recordOpen: boolean }[];
  /** Şu an veya bugün kalan saatlerde ihtiyacın altında kalan hedefler (görev veya departman) */
  shortages: { targetKey: string; label: string; start: string; end: string; gap: number }[];
  /** Bugün geçerli kritik sorumluluklar ve sahipleri */
  critical: { name: string; kind: string; holders: { id: string; name: string }[] }[];
  tasksOnLeave: { id: string; title: string; employeeName: string }[];
  tomorrow: { date: string; ready: boolean };
  closerDefined: boolean;
  openDeliveries: { id: string; no: string }[];
  /** Mesai bitişinden kaç dakika sonra çıkış unutulmuş sayılır */
  clockOutGraceMinutes?: number;
}

/** Uyarıları anahtar tekilleştirmesiyle üretir; önce yüksek önem, sonra başlığa göre sıralar */
export function buildTeamAlerts(i: AlertInput): TeamAlert[] {
  const out = new Map<string, TeamAlert>();
  const add = (a: TeamAlert) => {
    if (!out.has(a.key)) out.set(a.key, a);
  };
  const byId = new Map(i.people.map((p) => [p.id, p]));
  const hm = (s: string | null) => (s ? s.slice(11, 16) : '');
  for (const p of i.people) {
    if (p.status === 'LATE') add({ key: `NO_SHOW:${p.id}`, kind: 'NO_SHOW', severity: 'high', title: `${p.name} vardiyası başladı, giriş yapmadı`, detail: 'Kişiyle iletişime geçin veya yerine birini görevlendirin.', action: 'SCHEDULE' });
    if (p.recordOpen && p.plannedEnd && t(i.now) > t(p.plannedEnd) + (i.clockOutGraceMinutes ?? 60) * 60000)
      add({ key: `FORGOT_CLOCK_OUT:${p.id}`, kind: 'FORGOT_CLOCK_OUT', severity: 'medium', title: `${p.name} mesai çıkışı yapmadı`, detail: `Planlanan bitiş ${hm(p.plannedEnd)}. Çıkışı unuttuysa mesai düzeltme talebi oluşturun.`, action: 'RECORDS' });
  }
  for (const s of i.shortages) add({ key: `DEPT_SHORT:${s.targetKey}:${s.start}`, kind: 'DEPT_SHORT', severity: 'high', title: `${s.label}: ${s.gap} kişi eksik`, detail: `${s.start}–${s.end} arasında planlanan personel ihtiyacın altında.`, action: 'SCHEDULE' });
  for (const c of i.critical) {
    const available = c.holders.filter((h) => !UNAVAILABLE.includes(byId.get(h.id)?.status ?? 'NOT_PLANNED'));
    if (!c.holders.length) add({ key: `CRITICAL_UNOWNED:${c.kind}:${c.name}`, kind: 'CRITICAL_UNOWNED', severity: 'high', title: `${c.name} belirlenmedi`, detail: 'Bugün için kritik sorumluluğun sahibi yok.', action: 'RESPONSIBILITY' });
    else if (!available.length) add({ key: `CRITICAL_HOLDER_AWAY:${c.kind}:${c.name}`, kind: 'CRITICAL_HOLDER_AWAY', severity: 'high', title: `${c.name} bugün yok`, detail: `${c.holders.map((h) => `${h.name} (${PRESENCE_LABEL[byId.get(h.id)?.status ?? 'NOT_PLANNED'].toLocaleLowerCase('tr-TR')})`).join(', ')}. Bugün için geçici sorumlu atayın.`, action: 'RESPONSIBILITY' });
    else if (available.every((h) => byId.get(h.id)?.status === 'LATE')) add({ key: `CRITICAL_HOLDER_AWAY:${c.kind}:${c.name}`, kind: 'CRITICAL_HOLDER_AWAY', severity: 'medium', title: `${c.name} henüz mesaiye başlamadı`, detail: `${available.map((h) => h.name).join(', ')} vardiyası başladığı hâlde giriş yapmadı.`, action: 'RESPONSIBILITY' });
  }
  for (const k of i.tasksOnLeave) add({ key: `TASK_ON_LEAVE:${k.id}`, kind: 'TASK_ON_LEAVE', severity: 'medium', title: `İzinli personele görev: ${k.title}`, detail: `${k.employeeName} bugün çalışmıyor. Görevi başka birine verin.`, action: 'TASKS' });
  if (!i.tomorrow.ready) add({ key: `TOMORROW_NOT_READY:${i.tomorrow.date}`, kind: 'TOMORROW_NOT_READY', severity: 'medium', title: 'Yarının vardiyası hazır değil', detail: 'Yarın için yayımlanmış vardiya yok. Programı hazırlayıp yayımlayın.', action: 'SCHEDULE' });
  if (!i.closerDefined) add({ key: 'NO_CLOSER', kind: 'NO_CLOSER', severity: 'medium', title: 'Kapanış sorumlusu belirlenmedi', detail: 'Bugün için kalıcı veya geçici kapanış sorumlusu yok.', action: 'RESPONSIBILITY' });
  for (const d of i.openDeliveries) add({ key: `DELIVERY_OPEN:${d.id}`, kind: 'DELIVERY_OPEN', severity: 'medium', title: `${d.no} teslimatı tamamlanmadı`, detail: 'Beklenen teslimat henüz teslim alınmadı.', action: 'DELIVERIES' });
  return [...out.values()].sort((a, b) => (a.severity === b.severity ? a.title.localeCompare(b.title, 'tr') : a.severity === 'high' ? -1 : 1));
}

/** Yalnız bugün için kalıcı veya bugüne ait geçici sorumluluk geçerlidir */
export function responsibilityActiveOn(r: { forDate: string | null; endedAt: string | null }, date: string): boolean {
  return !r.endedAt && (r.forDate === null || r.forDate === date);
}
