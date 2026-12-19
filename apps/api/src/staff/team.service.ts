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
export type LeaveKind = core.LeaveRequestKind;

type Names = { role: Map<string, string>; dep: Map<string, string>; branch: Map<string, string> };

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
  /** 09.33 gerçek mola: açık molanın başlangıcı (SS:DD), bugünkü toplam gerçek mola ve planlanan mola (dk) */
  breakSince: string | null;
  breakMinutes: number;
  plannedBreak: number;
  breakOver: boolean;
}

@Injectable()
export class TeamService {
  constructor(
    private readonly staff: StaffService,
    private readonly work: StaffWorkService,
  ) {}

  private async names(tx: Tx, cached?: Names) {
    if (cached) return cached;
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
  async dayTeam(tx: Tx, branchId: string, date: string, now: string, grace: number, cached?: Names) {
    const n = await this.names(tx, cached);
    const home = await this.staff.team(tx, branchId, date);
    const homeIds = home.map((e) => e.id);
    // Paket 10.1: gece yarısını geçen vardiya — dün başlayıp şu an süren vardiya bugünün ekibinde görünür
    const prev = core.addDaysIso(date, -1);
    const isToday = now.slice(0, 10) === date;
    const shifts = (await tx.workShift.findMany({ where: { workDate: { in: isToday ? [dateOf(prev), dateOf(date)] : [dateOf(date)] }, OR: [{ branchId }, { employeeId: { in: homeIds } }] }, orderBy: { startsAt: 'asc' } })).filter(
      (s) => fmtDate(s.workDate) === date || (s.kind === 'WORK' && (fromTs(s.endsAt) ?? '') > now),
    );
    const visitorIds = [...new Set(shifts.filter((s) => s.branchId === branchId && s.kind === 'WORK' && !homeIds.includes(s.employeeId)).map((s) => s.employeeId))];
    const visitors = visitorIds.length ? await tx.employee.findMany({ where: { id: { in: visitorIds } }, select: { id: true, fullName: true, title: true, jobRoleId: true, departmentId: true, branchId: true } }) : [];
    const emps = new Map<string, { id: string; fullName: string; title: string; jobRoleId: string | null; departmentId: string | null; branchId: string | null }>();
    const homeFull = await tx.employee.findMany({ where: { id: { in: homeIds } }, select: { id: true, fullName: true, title: true, jobRoleId: true, departmentId: true, branchId: true } });
    for (const e of [...homeFull, ...visitors]) emps.set(e.id, e);
    const records = (await tx.workRecord.findMany({ where: { workDate: { in: isToday ? [dateOf(prev), dateOf(date)] : [dateOf(date)] }, employeeId: { in: [...emps.keys()] } }, orderBy: { createdAt: 'asc' } })).filter(
      (r) => fmtDate(r.workDate) === date || (r.status === 'STARTED' && !!r.actualStart && !r.actualEnd),
    );
    const tplIds = [...new Set(shifts.map((s) => s.templateId).filter(Boolean))] as string[];
    const tpls = new Map((tplIds.length ? await tx.shiftTemplate.findMany({ where: { id: { in: tplIds } }, select: { id: true, name: true, groupKind: true } }) : []).map((t) => [t.id, t]));
    // 09.33: gerçek molalar (mesai kaydına bağlı; planlanan mola durum değiştirmez)
    const breaks = records.length ? await tx.workBreak.findMany({ where: { workRecordId: { in: records.map((r) => r.id) } }, select: { workRecordId: true, startedAt: true, endedAt: true } }) : [];
    const people: (PersonView & { jobRoleId: string | null; departmentId: string | null; recordOpen: boolean; plannedEndTs: string | null; home: boolean; plannedHere: boolean; breakSinceTs: string | null; breakCurrent: number })[] = [];
    for (const e of emps.values()) {
      const mine = shifts.filter((s) => s.employeeId === e.id);
      const here = mine.filter((s) => s.branchId === branchId || s.kind !== 'WORK');
      const elsewhere = mine.find((s) => s.kind === 'WORK' && s.branchId !== branchId);
      const rec = records.filter((r) => r.employeeId === e.id && r.branchId === branchId).pop();
      const isHome = e.branchId === branchId;
      const recBreaks = rec ? breaks.filter((b) => b.workRecordId === rec.id).map((b) => ({ startedAt: fromTs(b.startedAt)!, endedAt: fromTs(b.endedAt) })) : [];
      const bs = core.breakSummary(recBreaks, now, core.plannedBreakMinutes(here.map((s) => ({ kind: s.kind, breakMinutes: s.breakMinutes ?? 0 }))));
      let p = core.presence({
        now,
        graceMinutes: grace,
        shifts: here.map((s) => ({ kind: s.kind, startsAt: fromTs(s.startsAt), endsAt: fromTs(s.endsAt), breakMinutes: s.breakMinutes, breakStart: fromTs(s.breakStart) })),
        record: rec ? { status: rec.status, actualStart: fromTs(rec.actualStart), actualEnd: fromTs(rec.actualEnd), breakOpenSince: rec.actualEnd ? null : bs.openSince } : null,
      });
      const workHere = here.filter((s) => s.kind === 'WORK');
      if (isHome && !workHere.length && elsewhere && !rec) p = { ...p, status: 'AWAY' };
      const first = workHere[0] ?? null;
      const tpl = first?.templateId ? tpls.get(first.templateId) : null;
      const group = first ? this.groupOf(first, tpl?.groupKind) : null;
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
        breakSince: p.status === 'ON_BREAK' ? hm(bs.openSince) : null,
        breakMinutes: bs.totalMinutes,
        plannedBreak: bs.plannedMinutes,
        breakOver: bs.overMinutes > 0,
        breakSinceTs: p.status === 'ON_BREAK' ? bs.openSince : null,
        breakCurrent: bs.currentMinutes,
        recordOpen: !!rec?.actualStart && !rec.actualEnd && rec.status === 'STARTED',
        home: isHome,
        plannedHere: workHere.length > 0,
      });
    }
    people.sort((a, b) => (a.plannedStart ?? '99').localeCompare(b.plannedStart ?? '99') || a.name.localeCompare(b.name, 'tr'));
    return { people, names: n };
  }

  /** 09.33: vardiya grubu önceliği: vardiyada elle seçilen grup → şablon grubu → başlangıç saatinden öneri */
  groupOf(s: { groupKind?: string | null; startsAt: Date | null }, tplGroup?: string | null): core.ShiftGroupKind {
    return ((s.groupKind as core.ShiftGroupKind | null) ?? (tplGroup as core.ShiftGroupKind | null) ?? core.groupFromStart(hm(fromTs(s.startsAt)))) as core.ShiftGroupKind;
  }

  /** Vardiya grupları: grup başına kişiler (planlanan saat, gerçekleşen giriş, durum) */
  groups(people: PersonView[]) {
    return core.SHIFT_GROUPS.map((g) => {
      const list = people.filter((p) => p.group === g);
      const shiftNames = [...new Set(list.map((p) => (p.shiftName ? `${p.shiftName} ${p.plannedStart}–${p.plannedEnd}` : `${p.plannedStart}–${p.plannedEnd}`)))];
      return { group: g, label: core.SHIFT_GROUP_LABEL[g], shifts: shiftNames, people: list.map(({ id, name, title, jobRole, department, plannedStart, plannedEnd, actualStart, actualEnd, status, statusLabel, tone, late, lateMinutes, visitingFrom, breakSince, breakMinutes, plannedBreak, breakOver }) => ({ id, name, title, jobRole, department, plannedStart, plannedEnd, actualStart, actualEnd, status, statusLabel, tone, late, lateMinutes, visitingFrom, breakSince, breakMinutes, plannedBreak, breakOver })) };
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
  async overview(tx: Tx, branchId: string, date: string, today: string, nowLocal: string, cached?: Names) {
    const setting = await tx.branchSetting.findFirst({ where: { branchId }, select: { lateGraceMinutes: true, tasksEnabled: true, maxConcurrentBreaks: true } });
    const grace = setting?.lateGraceMinutes ?? 10;
    const now = this.nowFor(date, today, nowLocal);
    const n = await this.names(tx, cached);
    const { people } = await this.dayTeam(tx, branchId, date, now, grace, n);
    const counters = core.teamCounters(people.filter((p) => p.home).map((p) => ({ status: p.status, late: p.late, plannedHere: p.plannedHere })), people.filter((p) => !p.home).map((p) => ({ status: p.status, late: p.late })));
    // İhtiyaç: planlanan (vardiya) ve gerçekleşen (şu an mesaide) ayrı
    const cov = (await this.staff.coverage(tx, branchId, [date])).days[0] as { ranges: { targetKey: string; jobRole: string; start: string; end: string; need: number; planned: number; gap: number; status: string; jobRoleId: string | null; departmentId: string | null }[] };
    const time = now.slice(11, 16);
    const present = people.filter((p) => p.status === 'WORKING' || p.status === 'UNPLANNED_WORKING');
    const nowRanges = date === today ? cov.ranges.filter((r) => core.inNeedRange(r, time)) : [];
    const resting = people.filter((p) => p.status === 'ON_BREAK');
    const match = (r: { jobRoleId: string | null; departmentId: string | null }) => (p: { jobRoleId: string | null; departmentId: string | null }) => (r.jobRoleId ? p.jobRoleId === r.jobRoleId : p.departmentId === r.departmentId);
    // Bir kişi yalnız kendi görevi/departmanı için sayılır (coverage ile aynı kural; tam kapasite iki yerde sayılmaz)
    const needsNow = nowRanges.map((r) => {
      const actual = present.filter(match(r)).length;
      const onBreak = resting.filter(match(r)).length;
      return { targetKey: r.targetKey, label: r.jobRole, target: r.jobRoleId ? 'Görev' : 'Departman', start: r.start, end: r.end, need: r.need, planned: r.planned, actual, onBreak, plannedGap: Math.max(0, r.need - r.planned), actualGap: Math.max(0, r.need - actual), breakGap: actual < r.need && onBreak > 0 };
    });
    const breakShortages = needsNow.filter((r) => r.breakGap).map((r) => ({ targetKey: r.targetKey, label: r.label, need: r.need, actual: r.actual, onBreak: r.onBreak }));
    // Bugünün kalan saatlerindeki plan açıkları (hedef başına ilk açık; uyarı tekrarı yok)
    const seen = new Set<string>();
    const shortages = cov.ranges
      .filter((r) => (r.status === 'SHORT' || r.status === 'UNPLANNED') && (date !== today || core.needRangeNotEnded(r, time)))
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
    // 09.33: bekleyen izin talepleri ve onaylı izinle çakışan çalışma vardiyaları (bu gün ve sonraki 6 gün)
    const pendingLeaveRows = await tx.leaveRequest.findMany({ where: { branchId, status: { in: core.LEAVE_OPEN_STATUSES } }, select: { id: true, employeeId: true, dateFrom: true, dateTo: true }, orderBy: { dateFrom: 'asc' }, take: 50 });
    const horizon = core.addDaysIso(date, 6);
    const approved = await tx.leaveRequest.findMany({ where: { branchId, status: 'APPROVED', startTime: null, dateFrom: { lte: dateOf(horizon) }, dateTo: { gte: dateOf(date) } }, select: { id: true, employeeId: true, dateFrom: true, dateTo: true } });
    const conflictShifts = approved.length ? await tx.workShift.findMany({ where: { kind: 'WORK', employeeId: { in: [...new Set(approved.map((a) => a.employeeId))] }, workDate: { gte: dateOf(date), lte: dateOf(horizon) } }, select: { employeeId: true, workDate: true } }) : [];
    const leaveEmpIds = [...new Set([...pendingLeaveRows, ...approved].map((l) => l.employeeId))];
    const leaveNames = new Map((leaveEmpIds.length ? await tx.employee.findMany({ where: { id: { in: leaveEmpIds } }, select: { id: true, fullName: true } }) : []).map((e) => [e.id, e.fullName]));
    const leaveConflicts = approved.flatMap((a) => conflictShifts.filter((s) => s.employeeId === a.employeeId && s.workDate >= a.dateFrom && s.workDate <= a.dateTo).map((s) => ({ id: a.employeeId, name: leaveNames.get(a.employeeId) ?? '—', date: fmtDate(s.workDate)! })));
    const openBreaks = people.filter((p) => p.breakSinceTs).map((p) => ({ id: p.id, name: p.name, since: p.breakSinceTs!, minutes: p.breakCurrent, plannedMinutes: p.plannedBreak, todayMinutes: p.breakMinutes }));
    const alerts = core
      .buildTeamAlerts({
        now,
        people: people.map((p) => ({ id: p.id, name: p.name, status: p.status, plannedEnd: p.plannedEndTs, recordOpen: p.recordOpen, visitingFrom: p.visitingFrom })),
        shortages,
        critical,
        tasksOnLeave,
        tomorrow: { date: tomorrow, ready: tomorrowReady },
        closerDefined,
        openDeliveries: deliveries.map((d) => ({ id: d.id, no: d.shipmentNo })),
        openBreaks: date === today ? openBreaks : [],
        breakShortages,
        maxConcurrentBreaks: setting?.maxConcurrentBreaks ?? undefined,
        pendingLeaves: pendingLeaveRows.map((l) => ({ id: l.id, name: leaveNames.get(l.employeeId) ?? '—', from: fmtDate(l.dateFrom)!, to: fmtDate(l.dateTo)! })),
        leaveConflicts,
      })
      .filter((a) => !acked.has(a.key));
    const pending = {
      leaveRequests: pendingLeaveRows.length,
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
      people: people.map(({ jobRoleId: _r, departmentId: _d, plannedEndTs: _p, home: _h, plannedHere: _ph, recordOpen: _o, breakSinceTs: _b, breakCurrent: _c, ...p }) => ({ ...p, home: _h, plannedHere: _ph })),
      breaks: {
        onBreak: openBreaks.map((b) => ({ id: b.id, name: b.name, since: hm(b.since), minutes: b.minutes, todayMinutes: b.todayMinutes, plannedMinutes: b.plannedMinutes, over: b.plannedMinutes > 0 && b.todayMinutes > b.plannedMinutes, department: people.find((p) => p.id === b.id)?.department ?? null })),
        overToday: people.filter((p) => p.breakOver).length,
        maxConcurrent: setting?.maxConcurrentBreaks ?? null,
        shortages: breakShortages,
      },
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
            const list = day.filter((s) => this.groupOf(s, s.templateId ? tpls.get(s.templateId) : null) === g);
            return { group: g, label: core.SHIFT_GROUP_LABEL[g], people: list.map((s) => ({ id: s.employeeId, name: emps.get(s.employeeId)?.fullName ?? '—', jobRole: (s.jobRoleId ?? emps.get(s.employeeId)?.jobRoleId) ? (n.role.get((s.jobRoleId ?? emps.get(s.employeeId)?.jobRoleId)!) ?? null) : null, start: hm(fromTs(s.startsAt)), end: hm(fromTs(s.endsAt)), visiting: emps.get(s.employeeId)?.branchId !== branchId })) };
          }).filter((g) => g.people.length),
        };
      }),
    };
  }

  /**
   * Personel detayı (yönetici kendi ekibi veya bu hafta şubesine görevlendirilen kişi). Yalnız operasyon bilgisi: ad,
   * unvan, departman, program, mesai/mola, sorumluluk, görev, izin tarihleri, zimmet adı. Maaş, SGK, banka, kimlik,
   * iletişim ve izin açıklaması/belgesi bu yanıtta hiç yoktur (alanlar sorguda seçilmez).
   */
  async person(tx: Tx, branchId: string, id: string, date: string, nowLocal?: string) {
    const e = await tx.employee.findUnique({ where: { id }, select: { id: true, fullName: true, title: true, jobRoleId: true, departmentId: true, department: true, branchId: true, active: true, userId: true } });
    const weekStart = core.weekStartOf(date);
    const dates = core.weekDates(weekStart);
    const visiting = e && e.branchId !== branchId ? await tx.workShift.count({ where: { employeeId: id, branchId, workDate: { gte: dateOf(dates[0]), lte: dateOf(dates[6]) } } }) : 0;
    if (!e || !e.active || (e.branchId !== branchId && !visiting)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
    const n = await this.names(tx);
    const setting = await tx.branchSetting.findFirst({ where: { branchId }, select: { lateGraceMinutes: true } });
    const grace = setting?.lateGraceMinutes ?? 10;
    const today = (nowLocal ?? `${date}T12:00:00`).slice(0, 10);
    const now = nowLocal ?? `${date}T12:00:00`;
    const shifts = await tx.workShift.findMany({ where: { employeeId: id, workDate: { gte: dateOf(dates[0]), lte: dateOf(core.addDaysIso(dates[6], 21)) } }, orderBy: [{ workDate: 'asc' }, { startsAt: 'asc' }] });
    const pubWeeks = new Set((await tx.scheduleWeek.findMany({ where: { id: { in: [...new Set(shifts.map((s) => s.weekId))] }, status: 'PUBLISHED' }, select: { id: true } })).map((w) => w.id));
    const records = await tx.workRecord.findMany({ where: { employeeId: id, workDate: { gte: dateOf(dates[0]), lte: dateOf(dates[6]) } }, orderBy: [{ workDate: 'asc' }, { actualStart: 'asc' }] });
    const breaks = records.length ? await tx.workBreak.findMany({ where: { workRecordId: { in: records.map((r) => r.id) } }, orderBy: { startedAt: 'asc' }, select: { workRecordId: true, startedAt: true, endedAt: true, source: true } }) : [];
    const resp = await this.work.responsibilitiesOf(tx, { id: e.id, branchId: e.branchId, userId: e.userId, jobRoleId: e.jobRoleId });
    const tasks = await tx.staffTask.findMany({ where: { employeeId: id, date: { gte: dateOf(dates[0]), lte: dateOf(dates[6]) }, status: { not: 'CANCELLED' } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], select: { id: true, title: true, date: true, status: true } });
    const leaves = await tx.leaveRequest.findMany({ where: { employeeId: id, dateTo: { gte: dateOf(dates[0]) }, status: { in: ['PENDING', 'IN_REVIEW', 'APPROVED'] } }, orderBy: { dateFrom: 'asc' }, take: 10, select: { id: true, kind: true, dateFrom: true, dateTo: true, startTime: true, endTime: true, status: true } });
    const custodyLog = await tx.auditLog.findMany({ where: { entity: 'employee', entityId: id, action: { in: ['custody.add', 'custody.remove'] } }, orderBy: { createdAt: 'desc' }, take: 20, select: { action: true, data: true, createdAt: true } });
    const shiftView = (s: (typeof shifts)[number]) => ({ id: s.id, date: fmtDate(s.workDate), kind: s.kind, kindLabel: core.SHIFT_KIND_LABEL[s.kind as core.ShiftKind], start: hm(fromTs(s.startsAt)), end: hm(fromTs(s.endsAt)), plannedBreak: s.kind === 'WORK' ? (s.breakMinutes ?? 0) : 0, group: s.kind === 'WORK' ? this.groupOf(s) : null, groupLabel: s.kind === 'WORK' ? core.SHIFT_GROUP_LABEL[this.groupOf(s)] : null, branchName: n.branch.get(s.branchId) ?? '—', elsewhere: s.branchId !== branchId, temporary: s.kind === 'WORK' && s.branchId !== e.branchId, published: pubWeeks.has(s.weekId) });
    // Mesai ve mola: planlanan (bağlı vardiya) ve gerçekleşen ayrı; geç kalma ve eksik mesai yalnız bilgi
    const recordRows = records.map((r) => {
      const sh = r.shiftId ? shifts.find((s) => s.id === r.shiftId) : shifts.find((s) => s.kind === 'WORK' && s.branchId === r.branchId && fmtDate(s.workDate) === fmtDate(r.workDate));
      const rb = breaks.filter((b) => b.workRecordId === r.id).map((b) => ({ startedAt: fromTs(b.startedAt)!, endedAt: fromTs(b.endedAt) }));
      const end = fromTs(r.actualEnd);
      const sum = core.breakSummary(rb, end ?? now, sh?.breakMinutes ?? 0);
      const start = fromTs(r.actualStart);
      const lateMinutes = sh && start ? core.spanMinutes(fromTs(sh.startsAt)!, start) : 0;
      const shortMinutes = sh?.endsAt && end ? core.spanMinutes(end, fromTs(sh.endsAt)!) : 0;
      const worked = start && end ? Math.max(0, core.spanMinutes(start, end) - sum.closedMinutes) : 0;
      return { id: r.id, date: fmtDate(r.workDate), status: r.status, statusLabel: core.WORK_STATUS_LABEL[r.status as core.WorkStatus], plannedStart: sh ? hm(fromTs(sh.startsAt)) : null, plannedEnd: sh ? hm(fromTs(sh.endsAt)) : null, start: hm(start), end: hm(end), plannedBreak: sh?.breakMinutes ?? 0, breakMinutes: sum.totalMinutes, breakCount: sum.count, breaks: rb.map((b) => ({ start: hm(b.startedAt), end: hm(b.endedAt) })), late: lateMinutes > grace, lateMinutes: lateMinutes > grace ? lateMinutes : 0, shortMinutes: shortMinutes > 0 ? shortMinutes : 0, workedMinutes: worked, branchName: n.branch.get(r.branchId) ?? '—', source: r.source };
    });
    // Bugünkü durum ve bugün çalıştığı şube (her şubedeki vardiya ve kayıt birlikte)
    // Paket 10.1: dün başlayıp şu an süren vardiya ve açık mesai bugünün durumuna dahil (gece yarısını geçen vardiya)
    const prevDay = core.addDaysIso(today, -1);
    const carryShifts = (await tx.workShift.findMany({ where: { employeeId: id, workDate: dateOf(prevDay), kind: 'WORK' }, orderBy: { startsAt: 'asc' } })).filter((s) => (fromTs(s.endsAt) ?? '') > now);
    const carryPub = new Set((carryShifts.length ? await tx.scheduleWeek.findMany({ where: { id: { in: [...new Set(carryShifts.map((s) => s.weekId))] }, status: 'PUBLISHED' }, select: { id: true } }) : []).map((w) => w.id));
    const todays = [...carryShifts.filter((s) => carryPub.has(s.weekId)), ...shifts.filter((s) => fmtDate(s.workDate) === today && pubWeeks.has(s.weekId))];
    const carryRec = await tx.workRecord.findFirst({ where: { employeeId: id, workDate: dateOf(prevDay), status: 'STARTED', actualEnd: null, actualStart: { not: null } }, orderBy: { createdAt: 'desc' } });
    const todayRec = records.filter((r) => fmtDate(r.workDate) === today).pop() ?? carryRec ?? null;
    const recBreakRows = todayRec && !records.some((r) => r.id === todayRec.id) ? await tx.workBreak.findMany({ where: { workRecordId: todayRec.id }, orderBy: { startedAt: 'asc' }, select: { workRecordId: true, startedAt: true, endedAt: true } }) : breaks;
    const todayBreaks = todayRec ? recBreakRows.filter((b) => b.workRecordId === todayRec.id).map((b) => ({ startedAt: fromTs(b.startedAt)!, endedAt: fromTs(b.endedAt) })) : [];
    const tsum = core.breakSummary(todayBreaks, now, core.plannedBreakMinutes(todays.map((s) => ({ kind: s.kind, breakMinutes: s.breakMinutes ?? 0 }))));
    const pres = core.presence({ now, graceMinutes: grace, shifts: todays.map((s) => ({ kind: s.kind, startsAt: fromTs(s.startsAt), endsAt: fromTs(s.endsAt), breakMinutes: s.breakMinutes, breakStart: fromTs(s.breakStart) })), record: todayRec ? { status: todayRec.status, actualStart: fromTs(todayRec.actualStart), actualEnd: fromTs(todayRec.actualEnd), breakOpenSince: todayRec.actualEnd ? null : tsum.openSince } : null });
    const workToday = todays.find((s) => s.kind === 'WORK');
    const todayBranchId = todayRec?.branchId ?? workToday?.branchId ?? null;
    const resps = resp.responsibilities;
    return {
      id: e.id,
      name: e.fullName,
      title: e.title,
      jobRole: e.jobRoleId ? (n.role.get(e.jobRoleId) ?? null) : null,
      department: e.departmentId ? (n.dep.get(e.departmentId) ?? e.department) : e.department,
      homeBranch: e.branchId ? (n.branch.get(e.branchId) ?? '—') : 'Merkez',
      todayBranch: todayBranchId ? (n.branch.get(todayBranchId) ?? '—') : null,
      visiting: e.branchId !== branchId,
      status: pres.status,
      statusLabel: core.PRESENCE_LABEL[pres.status],
      tone: core.PRESENCE_TONE[pres.status],
      today: {
        date: today,
        plannedStart: hm(pres.plannedStart),
        plannedEnd: hm(pres.plannedEnd),
        actualStart: hm(fromTs(todayRec?.actualStart ?? null)),
        actualEnd: hm(fromTs(todayRec?.actualEnd ?? null)),
        plannedBreak: tsum.plannedMinutes,
        breakMinutes: tsum.totalMinutes,
        breakSince: hm(tsum.openSince),
        shifts: todays.map(shiftView),
      },
      weekStart,
      weekMinutes: recordRows.reduce((a, r) => a + r.workedMinutes, 0),
      schedule: dates.map((d) => ({ date: d, shifts: shifts.filter((s) => fmtDate(s.workDate) === d).map(shiftView) })),
      upcoming: shifts.filter((s) => s.kind === 'WORK' && fmtDate(s.workDate)! > today && pubWeeks.has(s.weekId)).slice(0, 10).map(shiftView),
      temporary: shifts.filter((s) => s.kind === 'WORK' && s.branchId !== e.branchId && fmtDate(s.workDate)! >= dates[0]).map(shiftView),
      records: recordRows,
      lateCount: recordRows.filter((r) => r.late).length,
      shortCount: recordRows.filter((r) => r.shortMinutes > 0).length,
      leaveDays: shifts.filter((s) => s.kind !== 'WORK').map((s) => ({ date: fmtDate(s.workDate), kindLabel: core.SHIFT_KIND_LABEL[s.kind as core.ShiftKind] })),
      leaveRequests: leaves.map((l) => ({ id: l.id, kindLabel: core.LEAVE_REQUEST_KIND_LABEL[l.kind as core.LeaveRequestKind] ?? l.kind, from: fmtDate(l.dateFrom), to: fmtDate(l.dateTo), hours: l.startTime ? `${l.startTime}–${l.endTime}` : null, status: l.status, statusLabel: core.LEAVE_STATUS_LABEL[l.status as core.LeaveStatus] })),
      responsibilities: resps,
      responsibilityGroups: {
        permanent: resps.filter((r) => !r.forDate && !r.shiftGroup),
        daily: resps.filter((r) => r.forDate && !r.shiftGroup),
        shift: resps.filter((r) => !!r.shiftGroup),
      },
      tasks: tasks.map((k) => ({ id: k.id, title: k.title, date: fmtDate(k.date), status: k.status, done: k.status === 'DONE' })),
      tasksDone: tasks.filter((k) => k.status === 'DONE').length,
      tasksPending: tasks.filter((k) => k.status !== 'DONE').length,
      custody: resp.custody,
      custodyHistory: custodyLog.map((c) => ({ action: c.action === 'custody.add' ? 'Teslim edildi' : 'İade alındı', name: String((c.data as { name?: string } | null)?.name ?? '—'), at: c.createdAt.toISOString() })),
    };
  }

  // ------------------------------------------------------------ izin talepleri (09.32 + 09.33 mobil izin merkezi)

  /**
   * İzin talebi (personelin kendisi veya yöneticisi adına). Eşzamanlı iki gönderim aynı kişi için danışma kilidiyle
   * sıraya girer; açık veya onaylı talep ile çakışan tarih (saatlik izinde saat) reddedilir.
   */
  async requestLeave(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null; fullName?: string }, d: { kind: core.LeaveRequestKind; from: string; to: string; startTime?: string | null; endTime?: string | null; note?: string | null }, opts: { byManager?: boolean; today?: string } = {}) {
    if (!e.branchId) throw new DomainError('Personelin şubesi yok', 'NO_BRANCH');
    if (d.to < d.from) throw new DomainError('Bitiş tarihi başlangıçtan önce olamaz', 'DATES');
    if (core.addDaysIso(d.from, 30) < d.to) throw new DomainError('Bir talep en çok 31 gün olabilir', 'DATES');
    if (opts.today && d.from < core.addDaysIso(opts.today, -30)) throw new DomainError('30 günden eski tarih için merkeze başvurun', 'TOO_OLD');
    const hourly = core.hourlyLeaveError(d.kind, d.from, d.to, d.startTime, d.endTime);
    if (hourly) throw new DomainError(hourly, 'LEAVE_HOURS');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lr:${e.id}`}))`;
    const overlaps = await tx.leaveRequest.findMany({ where: { employeeId: e.id, status: { in: ['PENDING', 'IN_REVIEW', 'APPROVED'] }, dateFrom: { lte: dateOf(d.to) }, dateTo: { gte: dateOf(d.from) } }, select: { startTime: true, endTime: true } });
    const clash = overlaps.some((o) => !(d.startTime && o.startTime && (d.endTime! <= o.startTime || o.endTime! <= d.startTime)));
    if (clash) throw new DomainError('Bu tarihlerde bekleyen veya onaylı izin talebi var', 'LEAVE_OVERLAP', 409);
    const r = await tx.leaveRequest.create({ data: { tenantId: ctx.tenantId, employeeId: e.id, branchId: e.branchId, kind: d.kind, dateFrom: dateOf(d.from), dateTo: dateOf(d.to), startTime: d.startTime ?? null, endTime: d.endTime ?? null, note: d.note?.trim() || null, requestedById: ctx.userId } });
    // Denetim kaydında açıklama yok (sağlık bilgisi içerebilir)
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: opts.byManager ? 'leave_request.create_for' : 'leave_request.create', entity: 'leave_request', entityId: r.id, data: { kind: d.kind, from: d.from, to: d.to, hourly: !!d.startTime } } });
    const who = e.fullName ?? (await tx.employee.findUnique({ where: { id: e.id }, select: { fullName: true } }))?.fullName ?? 'Personel';
    const title = `${who}: izin talebi`;
    if (!opts.byManager) await this.notifyLeave(tx, ctx.tenantId, e.branchId, `leave:${r.id}:new`, title, ctx.userId);
    else await this.notifyLeaveCenter(tx, ctx.tenantId, e.branchId, `leave:${r.id}:new`, `${title} (yönetici açtı, merkez karar verir)`);
    return { id: r.id, status: 'PENDING', statusLabel: core.LEAVE_STATUS_LABEL.PENDING };
  }

  private async notifyLeave(tx: Tx, tenantId: string, branchId: string, key: string, title: string, exceptUserId: string) {
    const users = await tx.user.findMany({ where: { role: 'BRANCH_STAFF', status: 'ACTIVE', permissions: { has: 'branch_manager' } }, select: { id: true } });
    const scoped = await tx.userScope.findMany({ where: { userId: { in: users.map((u) => u.id) }, branchId }, select: { userId: true } });
    for (const u of new Set(scoped.map((x) => x.userId))) {
      if (u === exceptUserId) continue;
      await tx.notification.upsert({ where: { tenantId_userId_dedupKey: { tenantId, userId: u, dedupKey: key } }, create: { tenantId, userId: u, kind: 'STAFF', dedupKey: key, refKey: key, title, body: 'Ekip merkezi › İzin talepleri bölümünden inceleyin.', href: '/sube?b=izin' }, update: {} });
    }
  }

  private async notifyLeaveCenter(tx: Tx, tenantId: string, branchId: string, key: string, title: string) {
    const admins = await tx.user.findMany({ where: { role: 'CENTER_ADMIN', status: 'ACTIVE' }, select: { id: true } });
    for (const a of admins) await tx.notification.upsert({ where: { tenantId_userId_dedupKey: { tenantId, userId: a.id, dedupKey: key } }, create: { tenantId, userId: a.id, kind: 'STAFF', dedupKey: key, refKey: key, title, body: 'Personel › Kim nerede › İzin talepleri.', href: '/personel/kim-nerede' }, update: {} });
    void branchId;
  }

  /**
   * Liste. Hassas izin (sağlık raporu) açıklaması ve tüm izin belgeleri yalnız `canSeeSensitive` (merkez yöneticisi,
   * bordro izni) için döner; şube yöneticisi yalnız tür, tarih, durum ve "belge var" bilgisini görür.
   */
  async leaveList(tx: Tx, where: { branchId?: string; status?: string; branchIds?: string[] }, canSeeSensitive = false) {
    const rows = await tx.leaveRequest.findMany({ where: { ...(where.branchId ? { branchId: where.branchId } : {}), ...(where.branchIds ? { branchId: { in: where.branchIds } } : {}), ...(where.status === 'OPEN' ? { status: { in: core.LEAVE_OPEN_STATUSES } } : where.status ? { status: where.status } : {}) }, orderBy: [{ status: 'asc' }, { dateFrom: 'asc' }], take: 200 });
    const emps = new Map((await tx.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, fullName: true, userId: true } })).map((e) => [e.id, e]));
    const files = new Set((rows.length ? await tx.leaveAttachment.findMany({ where: { leaveRequestId: { in: rows.map((r) => r.id) } }, select: { leaveRequestId: true } }) : []).map((f) => f.leaveRequestId));
    const n = await this.names(tx);
    return rows.map((r) => {
      const sensitive = core.SENSITIVE_LEAVE_KINDS.includes(r.kind as core.LeaveRequestKind);
      return { id: r.id, employeeId: r.employeeId, employeeName: emps.get(r.employeeId)?.fullName ?? '—', employeeUserId: emps.get(r.employeeId)?.userId ?? null, branchId: r.branchId, branchName: n.branch.get(r.branchId) ?? '—', kind: r.kind, kindLabel: core.LEAVE_REQUEST_KIND_LABEL[r.kind as core.LeaveRequestKind] ?? r.kind, from: fmtDate(r.dateFrom), to: fmtDate(r.dateTo), hours: r.startTime ? `${r.startTime}–${r.endTime}` : null, note: sensitive && !canSeeSensitive ? null : r.note, noteHidden: sensitive && !canSeeSensitive && !!r.note, hasAttachment: files.has(r.id), attachmentVisible: canSeeSensitive && files.has(r.id), status: r.status, statusLabel: core.LEAVE_STATUS_LABEL[r.status as core.LeaveStatus] ?? r.status, ownRequest: r.requestedById, byManager: r.requestedById !== (emps.get(r.employeeId)?.userId ?? null), decisionNote: r.decisionNote, resolution: r.resolution };
    });
  }

  /** Karar verebilir mi: talep eden, iznin sahibi ve (şube tarafında) başka bir yöneticinin izni/yönetici açtığı talep hariç */
  private async decisionGuard(tx: Tx, ctx: AuthContext, r: { requestedById: string; employeeId: string }, branchSide: boolean) {
    if (r.requestedById === ctx.userId) throw new DomainError('Kendi açtığınız talebe karar veremezsiniz', 'SELF_DECISION', 403);
    const emp = await tx.employee.findUnique({ where: { id: r.employeeId }, select: { userId: true, branchId: true, fullName: true } });
    if (emp?.userId && emp.userId === ctx.userId) throw new DomainError('Kendi izninize karar veremezsiniz', 'SELF_DECISION', 403);
    if (branchSide) {
      // Yönetici adına açılan talep ve yönetici izni merkezde kesinleşir
      const ids = [r.requestedById, emp?.userId].filter(Boolean) as string[];
      const users = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, role: true, permissions: true } });
      const reqUser = users.find((u) => u.id === r.requestedById);
      if (r.requestedById !== emp?.userId && reqUser) throw new DomainError('Yönetici tarafından açılan talebe merkez karar verir', 'CENTER_DECIDES', 403);
      const owner = users.find((u) => u.id === emp?.userId);
      if (owner && (owner.permissions as string[]).includes('branch_manager')) throw new DomainError('Şube yöneticisinin iznine merkez karar verir', 'CENTER_DECIDES', 403);
    }
    return emp;
  }

  /** "İnceleniyor" işareti: karar verebilecek kişi talebi incelemeye alır (karar değildir) */
  async reviewLeave(tx: Tx, ctx: AuthContext, id: string, branchId: string | null) {
    const r = await tx.leaveRequest.findUnique({ where: { id } });
    if (!r || (branchId && r.branchId !== branchId)) throw new NotFoundException({ message: 'İzin talebi bulunamadı', code: 'NOT_FOUND' });
    await this.decisionGuard(tx, ctx, r, !!branchId);
    if (r.status === 'IN_REVIEW') return { ok: true, status: 'IN_REVIEW' };
    if (r.status !== 'PENDING') throw new DomainError('Bu talebe zaten karar verilmiş', 'ALREADY_DECIDED', 409);
    await tx.leaveRequest.update({ where: { id }, data: { status: 'IN_REVIEW', reviewedById: ctx.userId, reviewedAt: new Date() } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'leave_request.review', entity: 'leave_request', entityId: id, data: {} } });
    return { ok: true, status: 'IN_REVIEW' };
  }

  /** Geri çekme: yalnız talep sahibi veya talebi açan; karar verilmemiş talepte */
  async withdrawLeave(tx: Tx, ctx: AuthContext, id: string, employeeId: string | null) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lrw:${id}`}))`;
    const r = await tx.leaveRequest.findUnique({ where: { id } });
    if (!r || (r.employeeId !== employeeId && r.requestedById !== ctx.userId)) throw new NotFoundException({ message: 'İzin talebi bulunamadı', code: 'NOT_FOUND' });
    if (r.status === 'CANCELLED') return { ok: true, status: 'CANCELLED', repeat: true };
    if (!core.LEAVE_OPEN_STATUSES.includes(r.status as core.LeaveStatus)) throw new DomainError('Karara bağlanmış talep geri çekilemez', 'ALREADY_DECIDED', 409);
    await tx.leaveRequest.update({ where: { id }, data: { status: 'CANCELLED', withdrawnAt: new Date() } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'leave_request.withdraw', entity: 'leave_request', entityId: id, data: {} } });
    return { ok: true, status: 'CANCELLED', statusLabel: core.LEAVE_STATUS_LABEL.CANCELLED };
  }

  /** İznin vardiya programıyla çakışmaları (çalışma vardiyaları ve gerçekleşen kayıtlar) */
  async leaveConflicts(tx: Tx, id: string) {
    const r = await tx.leaveRequest.findUnique({ where: { id } });
    if (!r) return null;
    const n = await this.names(tx);
    const shifts = r.startTime ? [] : await tx.workShift.findMany({ where: { employeeId: r.employeeId, kind: 'WORK', workDate: { gte: r.dateFrom, lte: r.dateTo } }, orderBy: [{ workDate: 'asc' }, { startsAt: 'asc' }], select: { id: true, workDate: true, startsAt: true, endsAt: true, branchId: true } });
    const records = r.startTime ? 0 : await tx.workRecord.count({ where: { employeeId: r.employeeId, workDate: { gte: r.dateFrom, lte: r.dateTo }, status: { in: ['STARTED', 'WORKED'] } } });
    return { request: r, records, shifts: shifts.map((s) => ({ id: s.id, date: fmtDate(s.workDate), start: hm(fromTs(s.startsAt)), end: hm(fromTs(s.endsAt)), branchId: s.branchId, branchName: n.branch.get(s.branchId) ?? '—' })) };
  }

  /**
   * İzin talebine karar. Talep eden ve izni alan kişi karar veremez. Onayda: saatlik izin programı değiştirmez; gün
   * izninde o günlerdeki çalışma vardiyaları SESSİZCE silinmez: çakışma varsa kullanıcıya listelenir ve ancak açık
   * "vardiyaları izinle değiştir" seçimiyle (resolve=REPLACE_SHIFTS) mevcut program akışıyla izin satırına çevrilir.
   * Gerçekleşen çalışma kaydı olan güne onay verilmez.
   */
  async decideLeave(tx: Tx, ctx: AuthContext, id: string, branchId: string | null, d: { approve: boolean; note?: string | null; resolve?: 'REPLACE_SHIFTS' | null }) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lrw:${id}`}))`;
    const r = await tx.leaveRequest.findUnique({ where: { id } });
    if (!r || (branchId && r.branchId !== branchId)) throw new NotFoundException({ message: 'İzin talebi bulunamadı', code: 'NOT_FOUND' });
    if (!core.LEAVE_OPEN_STATUSES.includes(r.status as core.LeaveStatus)) throw new DomainError(r.status === 'CANCELLED' ? 'Talep geri çekildi' : 'Bu talebe zaten karar verilmiş', 'ALREADY_DECIDED', 409);
    const emp = await this.decisionGuard(tx, ctx, r, !!branchId);
    let resolution: string | null = null;
    let replaced = 0;
    if (d.approve) {
      const from = fmtDate(r.dateFrom)!;
      const to = fmtDate(r.dateTo)!;
      if (r.startTime) resolution = 'HOURLY';
      else {
        const c = (await this.leaveConflicts(tx, id))!;
        if (c.records) throw new DomainError('Bu tarihlerde gerçekleşen çalışma kaydı var. Önce çalışma kaydını düzeltin.', 'LEAVE_HAS_WORK', 409);
        const plan = emp?.branchId;
        if (!plan) throw new DomainError('Personelin şubesi yok', 'NO_BRANCH');
        const foreign = c.shifts.filter((s) => s.branchId !== plan);
        if (foreign.length) throw new DomainError('Bu tarihlerde başka bir şubenin programında vardiyası var. Önce o vardiyayı kaldırın.', 'LEAVE_FOREIGN_SHIFT', 409, { conflicts: foreign });
        if (c.shifts.length && d.resolve !== 'REPLACE_SHIFTS') throw new DomainError(`İzin günlerinde ${c.shifts.length} çalışma vardiyası var. Vardiyaları izinle değiştirmeyi seçin veya önce programı düzenleyin.`, 'LEAVE_SHIFT_CONFLICT', 409, { conflicts: c.shifts });
        const byWeek = new Map<string, string[]>();
        for (let x = from; x <= to; x = core.addDaysIso(x, 1)) {
          const ws = core.weekStartOf(x);
          byWeek.set(ws, [...(byWeek.get(ws) ?? []), x]);
        }
        const kind = core.leaveShiftKind(r.kind as core.LeaveRequestKind) as core.ShiftKind;
        for (const [ws, dates] of byWeek) await this.staff.assign(tx, ctx, plan, ws, { employeeIds: [r.employeeId], dates, kind, note: 'İzin talebi onayı' });
        replaced = c.shifts.length;
        resolution = replaced ? 'REPLACED_SHIFTS' : 'NO_CONFLICT';
      }
    }
    await tx.leaveRequest.update({ where: { id }, data: { status: d.approve ? 'APPROVED' : 'REJECTED', decidedById: ctx.userId, decidedAt: new Date(), decisionNote: d.note?.trim() || null, resolution } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: d.approve ? 'leave_request.approve' : 'leave_request.reject', entity: 'leave_request', entityId: id, data: { resolution, replacedShifts: replaced } } });
    if (emp?.userId) {
      const key = `leave:${id}:decision`;
      await tx.notification.upsert({ where: { tenantId_userId_dedupKey: { tenantId: ctx.tenantId, userId: emp.userId, dedupKey: key } }, create: { tenantId: ctx.tenantId, userId: emp.userId, kind: 'SCHEDULE', dedupKey: key, refKey: key, title: d.approve ? 'İzin talebiniz onaylandı' : 'İzin talebiniz reddedildi', body: `${fmtDate(r.dateFrom)!.split('-').reverse().join('.')} – ${fmtDate(r.dateTo)!.split('-').reverse().join('.')}${replaced ? `. ${replaced} vardiyanız izinle değişti.` : ''}`, href: '/sube/izin' }, update: {} });
    }
    return { ok: true, status: d.approve ? 'APPROVED' : 'REJECTED', resolution, replacedShifts: replaced };
  }

  /** İzin belgesi: PDF, JPEG veya PNG, en çok 2 MB, talep başına bir; yalnız talep sahibi yükler (karar öncesi) */
  async attachLeave(tx: Tx, ctx: AuthContext, id: string, employeeId: string, f: { buffer: Buffer; originalname: string; size: number }) {
    const r = await tx.leaveRequest.findUnique({ where: { id } });
    if (!r || r.employeeId !== employeeId) throw new NotFoundException({ message: 'İzin talebi bulunamadı', code: 'NOT_FOUND' });
    if (!core.LEAVE_OPEN_STATUSES.includes(r.status as core.LeaveStatus)) throw new DomainError('Karara bağlanmış talebe belge eklenemez', 'ALREADY_DECIDED', 409);
    const b = f.buffer;
    const mime = b.subarray(0, 4).toString('latin1') === '%PDF' ? 'application/pdf' : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : null;
    if (!mime) throw new DomainError('Belge PDF, JPEG veya PNG olmalı', 'FILE_TYPE');
    if (!b.length || b.length > 2 * 1024 * 1024) throw new DomainError('Belge en çok 2 MB olabilir', 'FILE_SIZE');
    if (await tx.leaveAttachment.findFirst({ where: { leaveRequestId: id }, select: { id: true } })) throw new DomainError('Bu talebe zaten belge eklendi', 'ATTACHMENT_EXISTS', 409);
    const name = (f.originalname || 'belge').replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || 'belge';
    const sha256 = (await import('node:crypto')).createHash('sha256').update(b).digest('hex');
    const a = await tx.leaveAttachment.create({ data: { tenantId: ctx.tenantId, leaveRequestId: id, fileName: name, mimeType: mime, size: b.length, sha256, content: new Uint8Array(b), createdById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'leave_attachment.add', entity: 'leave_request', entityId: id, data: { size: b.length, mimeType: mime } } });
    return { id: a.id, fileName: name, size: b.length };
  }

  async leaveFile(tx: Tx, id: string) {
    return tx.leaveAttachment.findFirst({ where: { leaveRequestId: id } });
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
    const n = await this.names(tx);
    for (const b of branches) {
      const o = await this.overview(tx, b.id, date, today, nowLocal, n);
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
        highAlerts: o.alerts.filter((a) => a.severity === 'critical').length,
        onBreak: o.counters.onBreak,
        visiting: o.counters.visiting,
        away: o.counters.away,
        needsDefined: o.needs.defined,
        needNow: o.needs.now.reduce((a, r) => a + r.need, 0),
        actualNow: o.needs.now.reduce((a, r) => a + r.actual, 0),
        criticalOpen: o.criticalOpen,
      });
    }
    return out;
  }
}
