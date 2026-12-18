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
  ON_BREAK: 'Molada',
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
  /** Paket 09.33: açık gerçek mola başlangıcı (yalnız gerçek kayıt; planlanan mola durum değiştirmez) */
  breakOpenSince?: string | null;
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

/**
 * Kişinin seçilen andaki durumu. Planlanan (vardiya) ile gerçekleşen (mesai kaydı) ayrıdır: vardiya saatinin başlamış
 * olması kişinin çalıştığı anlamına gelmez. Paket 09.33: "Molada" yalnız gerçek açık mola kaydına göredir; planlanan
 * mola saatinin gelmesi kişiyi molada saymaz.
 */
export function presence(i: PresenceInput): Presence {
  const work = i.shifts.filter((s) => s.kind === 'WORK' && s.startsAt && s.endsAt).sort((a, b) => a.startsAt!.localeCompare(b.startsAt!));
  const leave = i.shifts.find((s) => s.kind !== 'WORK');
  const r = i.record;
  const plannedStart = work[0]?.startsAt ?? null;
  const plannedEnd = work.length ? work[work.length - 1].endsAt : null;
  const base = { plannedStart, plannedEnd };
  if (!work.length) {
    if (r && r.actualStart && (r.status === 'STARTED' || r.status === 'WORKED')) return { ...base, status: r.actualEnd ? 'DONE' : r.breakOpenSince ? 'ON_BREAK' : 'UNPLANNED_WORKING', late: false, lateMinutes: null };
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
    return { ...base, status: r.breakOpenSince ? 'ON_BREAK' : 'WORKING', late, lateMinutes: late ? lateMin : null };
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
  | 'FORGOT_CLOCK_OUT'
  // Paket 09.33
  | 'BREAK_OVER'
  | 'BREAK_FORGOTTEN'
  | 'BREAK_DEPT_SHORT'
  | 'MANY_ON_BREAK'
  | 'LEAVE_PENDING'
  | 'LEAVE_SHIFT_CONFLICT'
  | 'VISITOR_NO_CLOCK';

/** Önem: kritik (hemen müdahale), dikkat (bugün çözülmeli), bilgilendirme */
export type AlertSeverity = 'critical' | 'warning' | 'info';
export const ALERT_SEVERITY_LABEL: Record<AlertSeverity, string> = { critical: 'Kritik', warning: 'Dikkat', info: 'Bilgilendirme' };
const SEVERITY_ORDER: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };

export type AlertAction = 'PERSON' | 'SCHEDULE' | 'RESPONSIBILITY' | 'TASKS' | 'DELIVERIES' | 'RECORDS' | 'NEEDS' | 'LEAVES' | 'CORRECTION';
/** Eylemin kısa düğme metni */
export const ALERT_ACTION_LABEL: Record<AlertAction, string> = {
  PERSON: 'Personeli görüntüle',
  SCHEDULE: 'Vardiyayı düzenle',
  RESPONSIBILITY: 'Sorumlu ata',
  TASKS: 'Görevleri aç',
  DELIVERIES: 'Teslimatı aç',
  RECORDS: 'Mesai düzeltmesi oluştur',
  NEEDS: 'Personel ihtiyacı',
  LEAVES: 'İzin talebini incele',
  CORRECTION: 'Mesai düzeltmesi oluştur',
};

export interface TeamAlert {
  /** Kararlı anahtar: aynı durum aynı anahtarı üretir, uyarı tekrar tekrar oluşmaz */
  key: string;
  kind: TeamAlertKind;
  severity: AlertSeverity;
  title: string;
  detail: string;
  /** İlgili hızlı işlem */
  action: AlertAction | null;
  /** Eylem kişiye veya kayda gidiyorsa kimliği */
  refId?: string;
}

const UNAVAILABLE: PresenceStatus[] = ['ON_LEAVE', 'SICK', 'WEEKLY_OFF', 'ABSENT', 'NOT_PLANNED', 'AWAY'];

export interface AlertInput {
  now: string;
  people: { id: string; name: string; status: PresenceStatus; plannedEnd: string | null; recordOpen: boolean; visitingFrom?: string | null }[];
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
  /** Paket 09.33: açık gerçek molalar (kişi, başlangıç, şimdiye kadar dakika, planlanan mola dakikası, bugünkü toplam) */
  openBreaks?: { id: string; name: string; since: string; minutes: number; plannedMinutes: number; todayMinutes: number }[];
  /** Mola yüzünden şu an ihtiyacın altına düşen hedefler (molada olanlar sayılsa ihtiyaç karşılanıyordu) */
  breakShortages?: { targetKey: string; label: string; need: number; actual: number; onBreak: number }[];
  /** Aynı anda molada olabilecek kişi sayısı (aşılırsa uyarı) */
  maxConcurrentBreaks?: number;
  /** Planlanan mola yoksa veya çok aşıldıysa molanın "unutulmuş" sayılacağı dakika */
  forgottenBreakMinutes?: number;
  pendingLeaves?: { id: string; name: string; from: string; to: string }[];
  /** Onaylı izinle aynı güne yayımlanmış çalışma vardiyası */
  leaveConflicts?: { id: string; name: string; date: string }[];
}

/** Uyarıları anahtar tekilleştirmesiyle üretir; önce kritik, sonra dikkat, sonra bilgilendirme; aynı önemde başlığa göre */
export function buildTeamAlerts(i: AlertInput): TeamAlert[] {
  const out = new Map<string, TeamAlert>();
  const add = (a: TeamAlert) => {
    if (!out.has(a.key)) out.set(a.key, a);
  };
  const byId = new Map(i.people.map((p) => [p.id, p]));
  const hm = (s: string | null) => (s ? s.slice(11, 16) : '');
  const dm = (s: string) => `${s.slice(8, 10)}.${s.slice(5, 7)}`;
  for (const p of i.people) {
    if (p.status === 'LATE') {
      if (p.visitingFrom) add({ key: `VISITOR_NO_CLOCK:${p.id}`, kind: 'VISITOR_NO_CLOCK', severity: 'critical', title: `${p.name} (${p.visitingFrom} şubesinden geçici) giriş yapmadı`, detail: 'Görevlendirildiği bu şubede mesai girişi yok. Kişiyle ve ana şubesiyle görüşün.', action: 'PERSON', refId: p.id });
      else add({ key: `NO_SHOW:${p.id}`, kind: 'NO_SHOW', severity: 'critical', title: `${p.name} vardiyası başladı, giriş yapmadı`, detail: 'Kişiyle iletişime geçin veya yerine birini görevlendirin.', action: 'PERSON', refId: p.id });
    }
    if (p.recordOpen && p.plannedEnd && t(i.now) > t(p.plannedEnd) + (i.clockOutGraceMinutes ?? 60) * 60000)
      add({ key: `FORGOT_CLOCK_OUT:${p.id}`, kind: 'FORGOT_CLOCK_OUT', severity: 'warning', title: `${p.name} mesai çıkışı yapmadı`, detail: `Planlanan bitiş ${hm(p.plannedEnd)}. Çıkışı unuttuysa mesai düzeltme talebi oluşturun.`, action: 'CORRECTION', refId: p.id });
  }
  const forgot = i.forgottenBreakMinutes ?? 90;
  for (const b of i.openBreaks ?? []) {
    const limit = b.plannedMinutes > 0 ? Math.max(forgot, b.plannedMinutes * 2) : forgot;
    if (b.minutes >= limit) add({ key: `BREAK_FORGOTTEN:${b.id}:${b.since}`, kind: 'BREAK_FORGOTTEN', severity: 'warning', title: `${b.name} ${b.minutes} dakikadır molada`, detail: `Mola ${hm(b.since)} başladı ve bitirilmedi. Unutulduysa kişi mola düzeltmesi isteyebilir.`, action: 'PERSON', refId: b.id });
    else if (b.plannedMinutes > 0 && b.todayMinutes > b.plannedMinutes) add({ key: `BREAK_OVER:${b.id}:${b.since}`, kind: 'BREAK_OVER', severity: 'info', title: `${b.name} planlanan mola süresini aştı`, detail: `Bugün ${b.todayMinutes} dk mola, planlanan ${b.plannedMinutes} dk. Yalnız bilgi amaçlıdır; kesinti veya disiplin işlemi oluşturmaz.`, action: 'PERSON', refId: b.id });
  }
  for (const s of i.breakShortages ?? []) add({ key: `BREAK_DEPT_SHORT:${s.targetKey}`, kind: 'BREAK_DEPT_SHORT', severity: 'warning', title: `${s.label}: mola yüzünden ${s.need - s.actual} kişi eksik`, detail: `Şu an ${s.actual} kişi çalışıyor, ${s.onBreak} kişi molada; ihtiyaç ${s.need}.`, action: 'NEEDS' });
  const onBreak = (i.openBreaks ?? []).length;
  if (i.maxConcurrentBreaks && onBreak > i.maxConcurrentBreaks) add({ key: 'MANY_ON_BREAK', kind: 'MANY_ON_BREAK', severity: 'warning', title: `Aynı anda ${onBreak} kişi molada`, detail: `Şube için belirlenen eşik ${i.maxConcurrentBreaks} kişi. Molaları sıraya koyun.`, action: null });
  for (const s of i.shortages) add({ key: `DEPT_SHORT:${s.targetKey}:${s.start}`, kind: 'DEPT_SHORT', severity: 'critical', title: `${s.label}: ${s.gap} kişi eksik`, detail: `${s.start}–${s.end} arasında planlanan personel ihtiyacın altında.`, action: 'SCHEDULE' });
  for (const c of i.critical) {
    const available = c.holders.filter((h) => !UNAVAILABLE.includes(byId.get(h.id)?.status ?? 'NOT_PLANNED'));
    if (!c.holders.length) add({ key: `CRITICAL_UNOWNED:${c.kind}:${c.name}`, kind: 'CRITICAL_UNOWNED', severity: 'critical', title: `${c.name} belirlenmedi`, detail: 'Bugün için kritik sorumluluğun sahibi yok.', action: 'RESPONSIBILITY' });
    else if (!available.length) add({ key: `CRITICAL_HOLDER_AWAY:${c.kind}:${c.name}`, kind: 'CRITICAL_HOLDER_AWAY', severity: 'critical', title: `${c.name} bugün yok`, detail: `${c.holders.map((h) => `${h.name} (${PRESENCE_LABEL[byId.get(h.id)?.status ?? 'NOT_PLANNED'].toLocaleLowerCase('tr-TR')})`).join(', ')}. Bugün için geçici sorumlu atayın.`, action: 'RESPONSIBILITY' });
    else if (available.every((h) => byId.get(h.id)?.status === 'LATE')) add({ key: `CRITICAL_HOLDER_AWAY:${c.kind}:${c.name}`, kind: 'CRITICAL_HOLDER_AWAY', severity: 'warning', title: `${c.name} henüz mesaiye başlamadı`, detail: `${available.map((h) => h.name).join(', ')} vardiyası başladığı hâlde giriş yapmadı.`, action: 'RESPONSIBILITY' });
  }
  for (const k of i.tasksOnLeave) add({ key: `TASK_ON_LEAVE:${k.id}`, kind: 'TASK_ON_LEAVE', severity: 'warning', title: `İzinli personele görev: ${k.title}`, detail: `${k.employeeName} bugün çalışmıyor. Görevi başka birine verin.`, action: 'TASKS' });
  for (const l of i.leaveConflicts ?? []) add({ key: `LEAVE_SHIFT_CONFLICT:${l.id}:${l.date}`, kind: 'LEAVE_SHIFT_CONFLICT', severity: 'warning', title: `${l.name}: izinli olduğu gün vardiyası var`, detail: `${dm(l.date)} için onaylı izin ve çalışma vardiyası birlikte görünüyor. Vardiyayı düzenleyin.`, action: 'SCHEDULE', refId: l.id });
  for (const l of i.pendingLeaves ?? []) add({ key: `LEAVE_PENDING:${l.id}`, kind: 'LEAVE_PENDING', severity: 'info', title: `${l.name}: izin talebi bekliyor`, detail: `${dm(l.from)}${l.to !== l.from ? `–${dm(l.to)}` : ''} için karar bekleniyor.`, action: 'LEAVES', refId: l.id });
  if (!i.tomorrow.ready) add({ key: `TOMORROW_NOT_READY:${i.tomorrow.date}`, kind: 'TOMORROW_NOT_READY', severity: 'warning', title: 'Yarının vardiyası hazır değil', detail: 'Yarın için yayımlanmış vardiya yok. Programı hazırlayıp yayımlayın.', action: 'SCHEDULE' });
  if (!i.closerDefined) add({ key: 'NO_CLOSER', kind: 'NO_CLOSER', severity: 'warning', title: 'Kapanış sorumlusu belirlenmedi', detail: 'Bugün için kalıcı veya geçici kapanış sorumlusu yok.', action: 'RESPONSIBILITY' });
  for (const d of i.openDeliveries) add({ key: `DELIVERY_OPEN:${d.id}`, kind: 'DELIVERY_OPEN', severity: 'info', title: `${d.no} teslimatı tamamlanmadı`, detail: 'Beklenen teslimat henüz teslim alınmadı.', action: 'DELIVERIES', refId: d.id });
  return [...out.values()].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.title.localeCompare(b.title, 'tr'));
}

/** Yalnız bugün için kalıcı veya bugüne ait geçici sorumluluk geçerlidir */
export function responsibilityActiveOn(r: { forDate: string | null; endedAt: string | null }, date: string): boolean {
  return !r.endedAt && (r.forDate === null || r.forDate === date);
}

// ---------------------------------------------------------------- Paket 09.33: izin türleri ve durumları

export type LeaveRequestKind = 'ANNUAL_LEAVE' | 'WEEKLY_OFF' | 'EXCUSE_LEAVE' | 'UNPAID_LEAVE' | 'SICK_LEAVE' | 'OTHER_LEAVE';
export const LEAVE_REQUEST_KINDS: LeaveRequestKind[] = ['ANNUAL_LEAVE', 'WEEKLY_OFF', 'EXCUSE_LEAVE', 'UNPAID_LEAVE', 'SICK_LEAVE', 'OTHER_LEAVE'];
export const LEAVE_REQUEST_KIND_LABEL: Record<LeaveRequestKind, string> = {
  ANNUAL_LEAVE: 'Yıllık izin',
  WEEKLY_OFF: 'Haftalık izin',
  EXCUSE_LEAVE: 'Mazeret izni',
  UNPAID_LEAVE: 'Ücretsiz izin',
  SICK_LEAVE: 'Sağlık raporu',
  OTHER_LEAVE: 'Diğer',
};
/** Saatlik (tek gün, saat aralıklı) talep edilebilen türler */
export const HOURLY_LEAVE_KINDS: LeaveRequestKind[] = ['EXCUSE_LEAVE', 'UNPAID_LEAVE', 'OTHER_LEAVE'];
/** Açıklaması ve belgesi yalnız yetkiliye (merkez yöneticisi, bordro izni, talep sahibi) gösterilen türler */
export const SENSITIVE_LEAVE_KINDS: LeaveRequestKind[] = ['SICK_LEAVE'];
export type LeaveStatus = 'PENDING' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export const LEAVE_STATUS_LABEL: Record<LeaveStatus, string> = { PENDING: 'Bekliyor', IN_REVIEW: 'İnceleniyor', APPROVED: 'Onaylandı', REJECTED: 'Reddedildi', CANCELLED: 'Geri çekildi' };
/** Karar bekleyen (geri çekilebilir) durumlar */
export const LEAVE_OPEN_STATUSES: LeaveStatus[] = ['PENDING', 'IN_REVIEW'];

/**
 * Onaylanan iznin vardiya programındaki karşılığı. Vardiya türleri değişmez (geri dönüş uyumu): mazeret, ücretsiz ve
 * diğer izin programda "Diğer izin" olarak görünür; ayrıntılı tür talepte saklanır.
 */
export function leaveShiftKind(k: LeaveRequestKind): 'ANNUAL_LEAVE' | 'WEEKLY_OFF' | 'SICK_LEAVE' | 'OTHER_LEAVE' {
  return k === 'ANNUAL_LEAVE' ? 'ANNUAL_LEAVE' : k === 'WEEKLY_OFF' ? 'WEEKLY_OFF' : k === 'SICK_LEAVE' ? 'SICK_LEAVE' : 'OTHER_LEAVE';
}

/** Saatlik izin geçerliliği: tek gün, uygun tür, başlangıç bitişten önce */
export function hourlyLeaveError(k: LeaveRequestKind, from: string, to: string, start: string | null | undefined, end: string | null | undefined): string | null {
  if (!start && !end) return null;
  if (!start || !end) return 'Saatlik izin için başlangıç ve bitiş saatini girin';
  if (!HOURLY_LEAVE_KINDS.includes(k)) return `${LEAVE_REQUEST_KIND_LABEL[k]} saatlik alınamaz`;
  if (from !== to) return 'Saatlik izin tek gün için olur';
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || start >= end) return 'Bitiş saati başlangıçtan sonra olmalı';
  return null;
}
