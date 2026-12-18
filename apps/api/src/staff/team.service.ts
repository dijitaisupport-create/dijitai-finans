import { Injectable, NotFoundException } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthContext } from '../auth/context';
import { fromTs, StaffService } from './staff.service';
import { StaffWorkService } from '../mobile/staff-work.service';

/**
 * Paket 09.32: şube yöneticisi ekip merkezi ve merkez şube takibi. Mevcut vardiya (work_shift), gerçekleşen çalışma
 * (work_record), ihtiyaç (staffing_need), sorumluluk ve görev tablolarını okur; yeni bir personel sistemi değildir.
 * Hiçbir yanıtta maaş, SGK, banka veya kişisel iletişim bilgisi yoktur. Finans, stok ve bordro tablolarına yazmaz.
 */
const hm = (s: string | null) => (s ? s.slice(11, 16) : null);
const LEAVE_KINDS = ['ANNUAL_LEAVE', 'OTHER_LEAVE', 'SICK_LEAVE'] as const;
export type LeaveKind = (typeof LEAVE_KINDS)[number];
export const LEAVE_STATUS_LABEL: Record<string, string> = { PENDING: 'Bekliyor', APPROVED: 'Onaylandı', REJECTED: 'Reddedildi', CANCELLED: 'İptal edildi' };

export interface PersonView {
  id: string;
  name: string;
  title: string;
  jobRole: string | null;
  department: string | null;
  group: core.ShiftGroupKind | null;
  shiftName: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  status: core.PresenceStatus;
  statusLabel: string;
  tone: string;
  late: boolean;
  lateMinutes: number | null;
  /** Başka şubeden geçici olarak bu şubede */
  visitingFrom: string | null;
  /** Bu şubenin personeli, bugün başka şubede görevli */
  awayAt: string | null;
}

@Injectable()
export class TeamService {
  constructor(
    private readonly staff: StaffService,
    private readonly work: StaffWorkService,
  ) {}

  private async names(tx: Tx) {
    const [roles, deps, branches] = await Promise.all([
      tx.jobRole.findMany({ select: { id: true, name: true } }),
      tx.department.findMany({ select: { id: true, name: true } }),
      tx.branch.findMany({ select: { id: true, name: true } }),
    ]);
    return { role: new Map(roles.map((r) => [r.id, r.name])), dep: new Map(deps.map((r) => [r.id, r.name])), branch: new Map(branches.map((r) => [r.id, r.name])) };
  }

  /** Seçilen gün için "şimdi": bugün gerçek saat; geçmiş gün gün sonu; gelecek gün başlangıç (yalnız plan) */
  private nowFor(date: string, today: string, nowLocal: string) {
    if (date === today) return nowLocal;
    return date < today ? `${core.addDaysIso(date, 1)}T06:00:00` : `${date}T00:00:00`;
  }

  /**
   * Günün ekibi: kendi personeli (izinli, başka şubede görevli dahil) ve geçici gelenler. Planlanan (vardiya) ile
   * gerçekleşen (mesai kaydı) ayrı alanlardadır.
   */
  async dayTeam(tx: Tx, branchId: string, date: string, now: string, grace: number) {
    const n = await this.names(tx);
    const home = await this.staff.team(tx, branchId, date);
    const homeIds = home.map((e) => e.id);
    const shifts = await tx.workShift.findMany({ where: { workDate: dateOf(date), OR: [{ branchId }, { employeeId: { in: homeIds } }] }, orderBy: { startsAt: 'asc' } });
    const visitorIds = [...new Set(shifts.filter((s) => s.branchId === branchId && s.kind === 'WORK' && !homeIds.includes(s.employeeId)).map((s) => s.employeeId))];
    const visitors = visitorIds.length ? await tx.employee.findMany({ where: { id: { in: visitorIds } }, select: { id: true, fullName: true, title: true, jobRoleId: true, departmentId: true, branchId: true } }) : [];
    const emps = new Map<string, { id: string; fullName: string; title: string; jobRoleId: string | null; departmentId: string | null; branchId: string | null }>();
    const homeFull = await tx.employee.findMany({ where: { id: { in: homeIds } }, select: { id: true, fullName: true, title: true, jobRoleId: true, departmentId: true, branchId: true } });
    for (const e of [...homeFull, ...visitors]) emps.set(e.id, e);
    const records = await tx.workRecord.findMany({ where: { workDate: dateOf(date), employeeId: { in: [...emps.keys()] } }, orderBy: { createdAt: 'asc' } });
    const tplIds = [...new Set(shifts.map((s) => s.templateId).filter(Boolean))] as string[];
    const tpls = new Map((tplIds.length ? await tx.shiftTemplate.findMany({ where: { id: { in: tplIds } }, select: { id: true, name: true, groupKind: true } }) : []).map((t) => [t.id, t]));
    const people: (PersonView & { jobRoleId: string | null; departmentId: string | null; recordOpen: boolean; plannedEndTs: string | null; home: boolean; plannedHere: boolean })[] = [];
    for (const e of emps.values()) {
      const mine = shifts.filter((s) => s.employeeId === e.id);
      const here = mine.filter((s) => s.branchId === branchId || s.kind !== 'WORK');
      const elsewhere = mine.find((s) => s.kind === 'WORK' && s.branchId !== branchId);
      const rec = records.filter((r) => r.employeeId === e.id && r.branchId === branchId).pop();
      const isHome = e.branchId === branchId;
      let p = core.presence({
        now,
        graceMinutes: grace,
        shifts: here.map((s) => ({ kind: s.kind, startsAt: fromTs(s.startsAt), endsAt: fromTs(s.endsAt), breakMinutes: s.breakMinutes, breakStart: fromTs(s.breakStart) })),
        record: rec ? { status: rec.status, actualStart: fromTs(rec.actualStart), actualEnd: fromTs(rec.actualEnd) } : null,
      });
      const workHere = here.filter((s) => s.kind === 'WORK');
      if (isHome && !workHere.length && elsewhere && !rec) p = { ...p, status: 'AWAY' };
      const first = workHere[0] ?? null;
      const tpl = first?.templateId ? tpls.get(first.templateId) : null;
      const group = first ? ((tpl?.groupKind as core.ShiftGroupKind | null) ?? core.groupFromStart(hm(fromTs(first.startsAt)))) : null;
      const roleId = first?.jobRoleId ?? e.jobRoleId;
      const depId = first?.departmentId ?? e.departmentId;
      people.push({
        id: e.id,
        name: e.fullName,
        title: e.title,
        jobRole: roleId ? (n.role.get(roleId) ?? null) : null,
        department: depId ? (n.dep.get(depId) ?? null) : null,
        jobRoleId: roleId,
        departmentId: depId,
        group,
        shiftName: tpl?.name ?? null,
        plannedStart: hm(p.plannedStart),
        plannedEnd: hm(p.plannedEnd),
        plannedEndTs: p.plannedEnd,
        actualStart: hm(fromTs(rec?.actualStart ?? null)),
        actualEnd: hm(fromTs(rec?.actualEnd ?? null)),
        status: p.status,
        statusLabel: core.PRESENCE_LABEL[p.status],
        tone: core.PRESENCE_TONE[p.status],
        late: p.late,
        lateMinutes: p.lateMinutes,
        visitingFrom: !isHome ? (e.branchId ? (n.branch.get(e.branchId) ?? 'Başka şube') : 'Merkez') : null,
        awayAt: p.status === 'AWAY' && elsewhere ? (n.branch.get(elsewhere.branchId) ?? 'Başka şube') : null,
        recordOpen: !!rec?.actualStart && !rec.actualEnd && rec.status === 'STARTED',
        home: isHome,
        plannedHere: workHere.length > 0,
      });
    }
    people.sort((a, b) => (a.plannedStart ?? '99').localeCompare(b.plannedStart ?? '99') || a.name.localeCompare(b.name, 'tr'));
    return { people, names: n };
  }

  /** Vardiya grupları: grup başına kişiler (planlanan saat, gerçekleşen giriş, durum) */
  groups(people: PersonView[]) {
    return core.SHIFT_GROUPS.map((g) => {
      const list = people.filter((p) => p.group === g);
      const shiftNames = [...new Set(list.map((p) => (p.shiftName ? `${p.shiftName} ${p.plannedStart}–${p.plannedEnd}` : `${p.plannedStart}–${p.plannedEnd}`)))];
      return { group: g, label: core.SHIFT_GROUP_LABEL[g], shifts: shiftNames, people: list.map(({ id, name, title, jobRole, department, plannedStart, plannedEnd, actualStart, actualEnd, status, statusLabel, tone, late, lateMinutes, visitingFrom }) => ({ id, name, title, jobRole, department, plannedStart, plannedEnd, actualStart, actualEnd, status, statusLabel, tone, late, lateMinutes, visitingFrom })) };
    }).filter((g) => g.people.length);
  }

  /** Bugün geçerli sorumluluklar (kalıcı + bu güne ait geçici) ve kritik şablonlar */
  async dayResponsibilities(tx: Tx, branchId: string, date: string) {
    const tenantId = (await tx.branch.findUniqueOrThrow({ where: { id: branchId }, select: { tenantId: true } })).tenantId;
    await this.staff.ensureDefaults(tx, tenantId);
    const rows = await tx.employeeResponsibility.findMany({ where: { branchId, endedAt: null, OR: [{ forDate: null }, { forDate: dateOf(date) }] }, orderBy: [{ createdAt: 'asc' }] });
    const emps = new Map((await tx.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, fullName: true, active: true } })).map((e) => [e.id, e]));
    const templates = (await this.work.templates(tx, { branchId })).filter((t) => !t.jobRoleId);
    const live = rows.filter((r) => emps.get(r.employeeId)?.active);
    return {
      assignments: live.map((r) => ({ id: r.id, employeeId: r.employeeId, employeeName: emps.get(r.employeeId)?.fullName ?? '—', name: r.name, kind: r.kind, kindLabel: core.RESPONSIBILITY_KIND_LABEL[r.kind as core.ResponsibilityKind], templateId: r.templateId, temporary: !!r.forDate, forDate: fmtDate(r.forDate), shiftGroup: r.shiftGroup as core.ShiftGroupKind | null, shiftGroupLabel: r.shiftGroup ? core.SHIFT_GROUP_LABEL[r.shiftGroup as core.ShiftGroupKind] : null, critical: r.critical })),
      templates,
    };
  }

  /**
   * Ekip merkezi özeti (şube yöneticisi ve merkezin şube ayrıntısı aynı hesabı kullanır). Yalnız sayılar ve kişi
   * adı/görevi/durumu; maaş, SGK, banka ve iletişim bilgisi yoktur.
   */
  async overview(tx: Tx, branchId: string, date: string, today: string, nowLocal: string) {
    const setting = await tx.branchSetting.findFirst({ where: { branchId }, select: { lateGraceMinutes: true, tasksEnabled: true } });
    const grace = setting?.lateGraceMinutes ?? 10;
    const now = this.nowFor(date, today, nowLocal);
    const { people } = await this.dayTeam(tx, branchId, date, now, grace);
    const counters = core.teamCounters(people.filter((p) => p.home).map((p) => ({ status: p.status, late: p.late, plannedHere: p.plannedHere })), people.filter((p) => !p.home).map((p) => ({ status: p.status, late: p.late })));
    // İhtiyaç: planlanan (vardiya) ve gerçekleşen (şu an mesaide) ayrı
    const cov = (await this.staff.coverage(tx, branchId, [date])).days[0] as { ranges: { targetKey: string; jobRole: string; start: string; end: string; need: number; planned: number; gap: number; status: string; jobRoleId: string | null; departmentId: string | null }[] };
    const time = now.slice(11, 16);
    const present = people.filter((p) => p.status === 'WORKING' || p.status === 'UNPLANNED_WORKING');
    const nowRanges = date === today ? cov.ranges.filter((r) => r.start <= time && time < r.end) : [];
    const needsNow = nowRanges.map((r) => {
      const actual = present.filter((p) => (r.jobRoleId ? p.jobRoleId === r.jobRoleId : p.departmentId === r.departmentId)).length;
      return { targetKey: r.targetKey, label: r.jobRole, target: r.jobRoleId ? 'Görev' : 'Departman', start: r.start, end: r.end, need: r.need, planned: r.planned, actual, plannedGap: Math.max(0, r.need - r.planned), actualGap: Math.max(0, r.need - actual) };
    });
    // Bugünün kalan saatlerindeki plan açıkları (hedef başına ilk açık; uyarı tekrarı yok)
    const seen = new Set<string>();
    const shortages = cov.ranges
      .filter((r) => (r.status === 'SHORT' || r.status === 'UNPLANNED') && (date !== today || r.end > time))
      .filter((r) => (seen.has(r.targetKey) ? false : (seen.add(r.targetKey), true)))
      .map((r) => ({ targetKey: r.targetKey, label: r.jobRole, start: r.start, end: r.end, gap: r.gap }));
    const resp = await this.dayResponsibilities(tx, branchId, date);
    const critical = resp.templates.filter((t) => t.critical).map((t) => ({ name: t.name, kind: t.kind, holders: resp.assignments.filter((a) => a.templateId === t.id || (a.kind === t.kind && a.name.toLocaleLowerCase('tr-TR') === t.name.toLocaleLowerCase('tr-TR'))).map((a) => ({ id: a.employeeId, name: a.employeeName })) }));
    const tasks = setting?.tasksEnabled ? await tx.staffTask.findMany({ where: { branchId, date: dateOf(date), status: { not: 'CANCELLED' } }, select: { id: true, title: true, status: true, employeeId: true } }) : [];
    const byId = new Map(people.map((p) => [p.id, p]));
    const unavailable: core.PresenceStatus[] = ['ON_LEAVE', 'SICK', 'WEEKLY_OFF', 'AWAY'];
    const tasksOnLeave = tasks.filter((k) => k.status === 'OPEN' && k.employeeId && unavailable.includes(byId.get(k.employeeId)?.status ?? 'NOT_PLANNED')).map((k) => ({ id: k.id, title: k.title, employeeName: byId.get(k.employeeId!)?.name ?? '—' }));
    const tomorrow = core.addDaysIso(date, 1);
    const tw = await tx.scheduleWeek.findFirst({ where: { branchId, weekStart: dateOf(core.weekStartOf(tomorrow)) }, select: { id: true, status: true } });
    const tomorrowShifts = tw ? await tx.workShift.count({ where: { weekId: tw.id, workDate: dateOf(tomorrow) } }) : 0;
    const tomorrowReady = tw?.status === 'PUBLISHED' && tomorrowShifts > 0;
    const closerDefined = resp.assignments.some((a) => a.kind === 'CLOSING');
    const deliveries = await tx.expectedDelivery.findMany({ where: { branchId, status: { in: ['EXPECTED', 'PARTIAL'] }, expectedDate: { lte: dateOf(date) } }, select: { id: true, shipmentNo: true }, orderBy: { expectedDate: 'asc' }, take: 20 });
    const acked = new Set((await tx.staffAlertAck.findMany({ where: { branchId, forDate: dateOf(date) }, select: { alertKey: true } })).map((a) => a.alertKey));
    const alerts = core
      .buildTeamAlerts({
        now,
        people: people.map((p) => ({ id: p.id, name: p.name, status: p.status, plannedEnd: p.plannedEndTs, recordOpen: p.recordOpen })),
        shortages,
        critical,
        tasksOnLeave,
        tomorrow: { date: tomorrow, ready: tomorrowReady },
        closerDefined,
        openDeliveries: deliveries.map((d) => ({ id: d.id, no: d.shipmentNo })),
      })
      .filter((a) => !acked.has(a.key));
    const pending = {
      leaveRequests: await tx.leaveRequest.count({ where: { branchId, status: 'PENDING' } }),
      corrections: await tx.workCorrection.count({ where: { branchId, status: 'PENDING' } }),
      deliveries: deliveries.length,
      expenses: await tx.branchExpense.count({ where: { branchId, status: 'PENDING' } }),
      staffingReports: await tx.staffingReport.count({ where: { branchId, status: 'OPEN' } }),
    };
    const week = await tx.scheduleWeek.findFirst({ where: { branchId, weekStart: dateOf(core.weekStartOf(date)) }, select: { status: true } });
    return {
      date,
      today,
      time: date === today ? time : null,
      graceMinutes: grace,
      weekStatus: week?.status ?? 'NONE',
      counters,
      groups: this.groups(people),
      people: people.map(({ jobRoleId: _r, departmentId: _d, plannedEndTs: _p, home: _h, plannedHere: _ph, recordOpen: _o, ...p }) => p),
      needs: { defined: cov.ranges.length > 0, now: needsNow, shortages },
      responsibilities: resp.assignments,
      criticalOpen: critical.filter((c) => !c.holders.length).map((c) => c.name),
      tasks: setting?.tasksEnabled ? { enabled: true, total: tasks.length, done: tasks.filter((k) => k.status === 'DONE').length, open: tasks.filter((k) => k.status === 'OPEN').length, problem: tasks.filter((k) => k.status === 'PROBLEM').length } : { enabled: false, total: 0, done: 0, open: 0, problem: 0 },
      tomorrow: { date: tomorrow, ready: tomorrowReady, status: !tw || !tomorrowShifts ? 'NONE' : tw.status },
      pending,
      alerts,
    };
  }

  /** Hafta görünümü: gün × vardiya grubu kişi sayıları ve kişiler (yalnız plan) */
  async weekGroups(tx: Tx, branchId: string, weekStart: string) {
    const dates = core.weekDates(weekStart);
    const n = await this.names(tx);
    const shifts = await tx.workShift.findMany({ where: { branchId, kind: 'WORK', workDate: { gte: dateOf(dates[0]), lte: dateOf(dates[6]) } }, orderBy: { startsAt: 'asc' } });
    const emps = new Map((await tx.employee.findMany({ where: { id: { in: [...new Set(shifts.map((s) => s.employeeId))] } }, select: { id: true, fullName: true, jobRoleId: true, branchId: true } })).map((e) => [e.id, e]));
    const tpls = new Map((await tx.shiftTemplate.findMany({ where: { id: { in: [...new Set(shifts.map((s) => s.templateId).filter(Boolean))] as string[] } }, select: { id: true, groupKind: true } })).map((t) => [t.id, t.groupKind]));
    const week = await tx.scheduleWeek.findFirst({ where: { branchId, weekStart: dateOf(weekStart) }, select: { status: true } });
    return {
      weekStart,
      status: week?.status ?? 'NONE',
      days: dates.map((date) => {
        const day = shifts.filter((s) => fmtDate(s.workDate) === date);
        return {
          date,
          groups: core.SHIFT_GROUPS.map((g) => {
            const list = day.filter((s) => ((s.templateId ? tpls.get(s.templateId) : null) ?? core.groupFromStart(hm(fromTs(s.startsAt)))) === g);
            return { group: g, label: core.SHIFT_GROUP_LABEL[g], people: list.map((s) => ({ id: s.employeeId, name: emps.get(s.employeeId)?.fullName ?? '—', jobRole: (s.jobRoleId ?? emps.get(s.employeeId)?.jobRoleId) ? (n.role.get((s.jobRoleId ?? emps.get(s.employeeId)?.jobRoleId)!) ?? null) : null, start: hm(fromTs(s.startsAt)), end: hm(fromTs(s.endsAt)), visiting: emps.get(s.employeeId)?.branchId !== branchId })) };
          }).filter((g) => g.people.length),
        };
      }),
    };
  }

  /**
   * Personel detayı (yönetici kendi ekibi veya bugün şubesine gelen kişi). Maaş, SGK, banka, iletişim yok.
   */
  async person(tx: Tx, branchId: string, id: string, date: string) {
    const e = await tx.employee.findUnique({ where: { id }, select: { id: true, fullName: true, title: true, jobRoleId: true, departmentId: true, department: true, branchId: true, active: true, userId: true } });
    const weekStart = core.weekStartOf(date);
    const dates = core.weekDates(weekStart);
    const visiting = e && e.branchId !== branchId ? await tx.workShift.count({ where: { employeeId: id, branchId, workDate: { gte: dateOf(dates[0]), lte: dateOf(dates[6]) } } }) : 0;
    if (!e || !e.active || (e.branchId !== branchId && !visiting)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
    const n = await this.names(tx);
    const shifts = await tx.workShift.findMany({ where: { employeeId: id, workDate: { gte: dateOf(dates[0]), lte: dateOf(core.addDaysIso(dates[6], 21)) } }, orderBy: [{ workDate: 'asc' }, { startsAt: 'asc' }] });
    const records = await tx.workRecord.findMany({ where: { employeeId: id, workDate: { gte: dateOf(dates[0]), lte: dateOf(dates[6]) } }, orderBy: { workDate: 'asc' } });
    const resp = await this.work.responsibilitiesOf(tx, { id: e.id, branchId: e.branchId, userId: e.userId, jobRoleId: e.jobRoleId });
    const tasks = await tx.staffTask.findMany({ where: { employeeId: id, date: { gte: dateOf(dates[0]), lte: dateOf(dates[6]) }, status: { not: 'CANCELLED' } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], select: { id: true, title: true, date: true, status: true } });
    const leaves = await tx.leaveRequest.findMany({ where: { employeeId: id, dateTo: { gte: dateOf(dates[0]) }, status: { in: ['PENDING', 'APPROVED'] } }, orderBy: { dateFrom: 'asc' }, take: 10 });
    return {
      id: e.id,
      name: e.fullName,
      title: e.title,
      jobRole: e.jobRoleId ? (n.role.get(e.jobRoleId) ?? null) : null,
      department: e.departmentId ? (n.dep.get(e.departmentId) ?? e.department) : e.department,
      homeBranch: e.branchId ? (n.branch.get(e.branchId) ?? '—') : 'Merkez',
      visiting: e.branchId !== branchId,
      weekStart,
      schedule: dates.map((d) => ({ date: d, shifts: shifts.filter((s) => fmtDate(s.workDate) === d).map((s) => ({ kind: s.kind, kindLabel: core.SHIFT_KIND_LABEL[s.kind as core.ShiftKind], start: hm(fromTs(s.startsAt)), end: hm(fromTs(s.endsAt)), branchName: n.branch.get(s.branchId) ?? '—', elsewhere: s.branchId !== branchId })) })),
      records: records.map((r) => ({ date: fmtDate(r.workDate), status: r.status, statusLabel: core.WORK_STATUS_LABEL[r.status as core.WorkStatus], start: hm(fromTs(r.actualStart)), end: hm(fromTs(r.actualEnd)), branchName: n.branch.get(r.branchId) ?? '—', source: r.source })),
      leaveDays: shifts.filter((s) => s.kind !== 'WORK').map((s) => ({ date: fmtDate(s.workDate), kindLabel: core.SHIFT_KIND_LABEL[s.kind as core.ShiftKind] })),
      leaveRequests: leaves.map((l) => ({ id: l.id, kindLabel: core.SHIFT_KIND_LABEL[l.kind as core.ShiftKind], from: fmtDate(l.dateFrom), to: fmtDate(l.dateTo), status: l.status, statusLabel: LEAVE_STATUS_LABEL[l.status] })),
      responsibilities: resp.responsibilities,
      tasks: tasks.map((k) => ({ id: k.id, title: k.title, date: fmtDate(k.date), status: k.status, done: k.status === 'DONE' })),
      tasksDone: tasks.filter((k) => k.status === 'DONE').length,
      custody: resp.custody,
    };
  }

  // ------------------------------------------------------------ izin talepleri

  async requestLeave(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null }, d: { kind: LeaveKind; from: string; to: string; note?: string | null }) {
    if (!e.branchId) throw new DomainError('Personelin şubesi yok', 'NO_BRANCH');
    if (d.to < d.from) throw new DomainError('Bitiş tarihi başlangıçtan önce olamaz', 'DATES');
    if (core.addDaysIso(d.from, 30) < d.to) throw new DomainError('Bir talep en çok 31 gün olabilir', 'DATES');
    const overlap = await tx.leaveRequest.findFirst({ where: { employeeId: e.id, status: { in: ['PENDING', 'APPROVED'] }, dateFrom: { lte: dateOf(d.to) }, dateTo: { gte: dateOf(d.from) } } });
    if (overlap) throw new DomainError('Bu tarihlerde bekleyen veya onaylı izin talebi var', 'LEAVE_OVERLAP', 409);
    const r = await tx.leaveRequest.create({ data: { tenantId: ctx.tenantId, employeeId: e.id, branchId: e.branchId, kind: d.kind, dateFrom: dateOf(d.from), dateTo: dateOf(d.to), note: d.note?.trim() || null, requestedById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'leave_request.create', entity: 'leave_request', entityId: r.id, data: { kind: d.kind, from: d.from, to: d.to } } });
    return { id: r.id };
  }

  async leaveList(tx: Tx, where: { branchId?: string; status?: string }) {
    const rows = await tx.leaveRequest.findMany({ where: { ...(where.branchId ? { branchId: where.branchId } : {}), ...(where.status ? { status: where.status } : {}) }, orderBy: [{ status: 'asc' }, { dateFrom: 'asc' }], take: 200 });
    const emps = new Map((await tx.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, fullName: true, userId: true } })).map((e) => [e.id, e]));
    const n = await this.names(tx);
    return rows.map((r) => ({ id: r.id, employeeId: r.employeeId, employeeName: emps.get(r.employeeId)?.fullName ?? '—', branchId: r.branchId, branchName: n.branch.get(r.branchId) ?? '—', kind: r.kind, kindLabel: core.SHIFT_KIND_LABEL[r.kind as core.ShiftKind], from: fmtDate(r.dateFrom), to: fmtDate(r.dateTo), note: r.note, status: r.status, statusLabel: LEAVE_STATUS_LABEL[r.status], ownRequest: r.requestedById, decisionNote: r.decisionNote }));
  }

  /**
   * İzin talebine karar. Talep eden ve izni alan kişi karar veremez (veritabanı da engeller). Onay, personelin ana
   * şubesinin vardiya programına izin satırı yazar (mevcut program akışıyla; o günlerin vardiyaları izinle değişir).
   * Gerçekleşen çalışma kaydı olan güne onay verilmez.
   */
  async decideLeave(tx: Tx, ctx: AuthContext, id: string, branchId: string | null, d: { approve: boolean; note?: string | null }) {
    const r = await tx.leaveRequest.findUnique({ where: { id } });
    if (!r || (branchId && r.branchId !== branchId)) throw new NotFoundException({ message: 'İzin talebi bulunamadı', code: 'NOT_FOUND' });
    if (r.status !== 'PENDING') throw new DomainError('Bu talebe zaten karar verilmiş', 'ALREADY_DECIDED', 409);
    if (r.requestedById === ctx.userId) throw new DomainError('Kendi açtığınız talebe karar veremezsiniz', 'SELF_DECISION', 403);
    const emp = await tx.employee.findUnique({ where: { id: r.employeeId }, select: { userId: true, branchId: true, fullName: true } });
    if (emp?.userId && emp.userId === ctx.userId) throw new DomainError('Kendi izninize karar veremezsiniz', 'SELF_DECISION', 403);
    if (d.approve) {
      const from = fmtDate(r.dateFrom)!;
      const to = fmtDate(r.dateTo)!;
      const recs = await tx.workRecord.count({ where: { employeeId: r.employeeId, workDate: { gte: r.dateFrom, lte: r.dateTo }, status: { in: ['STARTED', 'WORKED'] } } });
      if (recs) throw new DomainError('Bu tarihlerde gerçekleşen çalışma kaydı var. Önce çalışma kaydını düzeltin.', 'LEAVE_HAS_WORK', 409);
      const plan = emp?.branchId;
      if (!plan) throw new DomainError('Personelin şubesi yok', 'NO_BRANCH');
      const byWeek = new Map<string, string[]>();
      for (let x = from; x <= to; x = core.addDaysIso(x, 1)) {
        const ws = core.weekStartOf(x);
        byWeek.set(ws, [...(byWeek.get(ws) ?? []), x]);
      }
      // Başka şubenin programında o günlere çalışma varsa (geçici görevlendirme) karar o şubeyle netleşmeli
      const foreign = await tx.workShift.findFirst({ where: { employeeId: r.employeeId, kind: 'WORK', workDate: { gte: r.dateFrom, lte: r.dateTo }, NOT: { weekId: { in: (await tx.scheduleWeek.findMany({ where: { branchId: plan }, select: { id: true } })).map((w) => w.id) } } } });
      if (foreign) throw new DomainError('Bu tarihlerde başka bir şubenin programında vardiyası var. Önce o vardiyayı kaldırın.', 'LEAVE_FOREIGN_SHIFT', 409);
      for (const [ws, dates] of byWeek) await this.staff.assign(tx, ctx, plan, ws, { employeeIds: [r.employeeId], dates, kind: r.kind as core.ShiftKind, note: 'İzin talebi onayı' });
    }
    await tx.leaveRequest.update({ where: { id }, data: { status: d.approve ? 'APPROVED' : 'REJECTED', decidedById: ctx.userId, decidedAt: new Date(), decisionNote: d.note?.trim() || null } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: d.approve ? 'leave_request.approve' : 'leave_request.reject', entity: 'leave_request', entityId: id, data: {} } });
    if (emp?.userId) await tx.notification.create({ data: { tenantId: ctx.tenantId, userId: emp.userId, kind: 'SCHEDULE', dedupKey: `leave:${id}`, title: d.approve ? 'İzin talebiniz onaylandı' : 'İzin talebiniz reddedildi', body: `${fmtDate(r.dateFrom)!.split('-').reverse().join('.')} – ${fmtDate(r.dateTo)!.split('-').reverse().join('.')}` } });
    return { ok: true };
  }

  // ------------------------------------------------------------ eksik personel bildirimi ve uyarı onayı

  async reportShortage(tx: Tx, ctx: AuthContext, branchId: string, d: { date: string; departmentId?: string | null; jobRoleId?: string | null; count: number; start?: string | null; end?: string | null; note?: string | null }) {
    if (d.departmentId && !(await tx.department.findFirst({ where: { id: d.departmentId, active: true } }))) throw new DomainError('Departmanı listeden seçin', 'INVALID_REFERENCE');
    if (d.jobRoleId && !(await tx.jobRole.findFirst({ where: { id: d.jobRoleId, active: true } }))) throw new DomainError('Görevi listeden seçin', 'INVALID_REFERENCE');
    const r = await tx.staffingReport.create({ data: { tenantId: ctx.tenantId, branchId, forDate: dateOf(d.date), departmentId: d.departmentId ?? null, jobRoleId: d.jobRoleId ?? null, count: d.count, startTime: d.start ?? null, endTime: d.end ?? null, note: d.note?.trim() || null, createdById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'staffing_report.create', entity: 'staffing_report', entityId: r.id, data: { branchId, count: d.count } } });
    return { id: r.id };
  }

  async shortageReports(tx: Tx, f: { branchId?: string; status?: string }) {
    const rows = await tx.staffingReport.findMany({ where: { ...(f.branchId ? { branchId: f.branchId } : {}), ...(f.status ? { status: f.status } : {}) }, orderBy: [{ status: 'asc' }, { forDate: 'desc' }], take: 100 });
    const n = await this.names(tx);
    return rows.map((r) => ({ id: r.id, branchId: r.branchId, branchName: n.branch.get(r.branchId) ?? '—', date: fmtDate(r.forDate), target: r.departmentId ? (n.dep.get(r.departmentId) ?? '—') : r.jobRoleId ? (n.role.get(r.jobRoleId) ?? '—') : 'Genel', count: r.count, start: r.startTime, end: r.endTime, note: r.note, status: r.status, statusLabel: r.status === 'OPEN' ? 'Açık' : 'Çözüldü' }));
  }

  async ackAlert(tx: Tx, ctx: AuthContext, branchId: string, key: string, date: string) {
    await tx.staffAlertAck.upsert({ where: { tenantId_branchId_alertKey_forDate: { tenantId: ctx.tenantId, branchId, alertKey: key, forDate: dateOf(date) } }, create: { tenantId: ctx.tenantId, branchId, alertKey: key, forDate: dateOf(date), ackById: ctx.userId }, update: {} });
    return { ok: true };
  }

  // ------------------------------------------------------------ merkez: bütün şubeler

  async board(tx: Tx, branches: { id: string; name: string }[], date: string, today: string, nowLocal: string) {
    const out = [];
    for (const b of branches) {
      const o = await this.overview(tx, b.id, date, today, nowLocal);
      if (!o.counters.headcount && !o.counters.plannedToday) continue;
      out.push({
        branchId: b.id,
        branchName: b.name,
        planned: o.counters.plannedToday,
        actual: o.counters.working + o.counters.onBreak + o.counters.done,
        working: o.counters.working + o.counters.onBreak,
        late: o.counters.late,
        absent: o.counters.absent,
        onLeave: o.counters.onLeave + o.counters.sick,
        missingNow: o.needs.now.reduce((a, r) => a + r.actualGap, 0),
        plannedShortages: o.needs.shortages.length,
        openResponsibilities: o.criticalOpen.length,
        openTasks: o.tasks.open + o.tasks.problem,
        pendingLeave: o.pending.leaveRequests,
        weekStatus: o.weekStatus,
        tomorrow: o.tomorrow.status,
        alerts: o.alerts.length,
        highAlerts: o.alerts.filter((a) => a.severity === 'high').length,
      });
    }
    return out;
  }
}
