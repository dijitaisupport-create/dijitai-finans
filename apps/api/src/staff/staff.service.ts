import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthContext } from '../auth/context';

/** Yerel duvar saati (İstanbul) "YYYY-MM-DDTHH:MM:SS" ↔ veritabanı TIMESTAMP (saat dilimsiz) */
export const toTs = (local: string) => new Date(`${local.length === 16 ? `${local}:00` : local}.000Z`);
export const fromTs = (d: Date | null) => (d ? d.toISOString().slice(0, 19) : null);

export interface ShiftRowView {
  id: string;
  employeeId: string;
  employeeName: string;
  branchId: string;
  branchName: string;
  homeBranchId: string | null;
  /** Ana şubesi dışındaki şubede çalışma (geçici görevlendirme; ana işveren değişmez) */
  temporary: boolean;
  workDate: string;
  kind: core.ShiftKind;
  kindLabel: string;
  startsAt: string | null;
  endsAt: string | null;
  breakMinutes: number;
  breakStart: string | null;
  netMinutes: number | null;
  jobRoleId: string | null;
  jobRole: string | null;
  templateId: string | null;
  note: string | null;
  /** 09.33: geçerli vardiya grubu, elle seçildiyse true; öneri başlangıç saatinden */
  group: core.ShiftGroupKind | null;
  groupLabel: string | null;
  groupManual: boolean;
  groupSuggested: core.ShiftGroupKind | null;
  /** Bu satırı düzenleyebilir mi (yalnız kendi şubesinin programındaki satırlar) */
  editable: boolean;
}

export interface AssignInput {
  employeeIds: string[];
  dates: string[];
  templateId?: string | null;
  kind?: core.ShiftKind;
  start?: string;
  end?: string;
  breakMinutes?: number;
  jobRoleId?: string | null;
  /** Çalışılacak şube (verilmezse programın şubesi). Başka şube = geçici görevlendirme. */
  workBranchId?: string | null;
  note?: string | null;
  /** Bölünmüş vardiya: aynı güne ikinci satır eklenir (mevcut satırlar silinmez) */
  addSegment?: boolean;
  /** İzinli güne çalışma: yönetici izni kaldırıp vardiya verdiğini açıkça onaylar (yoksa reddedilir) */
  replaceLeave?: boolean;
  /** Mola başlangıcı "SS:DD" (isteğe bağlı; personel ihtiyacı hesabında mola saatleri çalışmıyor sayılır) */
  breakStart?: string | null;
  /** 09.33: vardiya grubu elle seçimi (boşsa şablon grubu, o da yoksa başlangıç saatinden öneri) */
  groupKind?: core.ShiftGroupKind | null;
}

/** Mola başlangıcını vardiya içine yerleştirir (gece yarısını geçen vardiyada ertesi gün olabilir); geçersizse hata */
export function breakStartTs(startsAt: string | null, endsAt: string | null, breakMinutes: number, hhmm: string | null | undefined): string | null {
  if (!hhmm) return null;
  if (!startsAt || !endsAt || !breakMinutes) throw new DomainError('Mola saati yalnız molası olan çalışma vardiyasında girilir', 'BREAK_START_INVALID');
  let t = `${startsAt.slice(0, 10)}T${hhmm}:00`;
  if (t < startsAt) t = `${core.addDaysIso(startsAt.slice(0, 10), 1)}T${hhmm}:00`;
  const end = new Date(toTs(t).getTime() + breakMinutes * 60_000).toISOString().slice(0, 19);
  if (end > endsAt) throw new DomainError('Mola vardiya saatleri içinde olmalı', 'BREAK_START_INVALID');
  return t;
}

/** 09.33: vardiya grubu: elle seçim → şablon grubu → başlangıç saatinden öneri (yalnız çalışma vardiyası) */
export function shiftGroupOf(r: { kind: string; groupKind?: string | null; startsAt: Date | null }, tplGroup?: string | null) {
  if (r.kind !== 'WORK') return { group: null, groupLabel: null, groupManual: false, groupSuggested: null };
  const suggested = core.groupFromStart(fromTs(r.startsAt)?.slice(11, 16) ?? null) as core.ShiftGroupKind;
  const group = ((r.groupKind as core.ShiftGroupKind | null) ?? (tplGroup as core.ShiftGroupKind | null) ?? suggested) as core.ShiftGroupKind;
  return { group, groupLabel: core.SHIFT_GROUP_LABEL[group], groupManual: !!r.groupKind, groupSuggested: suggested };
}

/**
 * Personel, görev, vardiya ve puantaj iş kuralları. Şube yöneticisi ve merkez aynı servisi kullanır; kapsam
 * denetimi denetleyicide (şube: oturum şubesi; merkez: kullanıcı kapsamı). Maaş bilgisi bu servisten hiç dönmez.
 */
@Injectable()
export class StaffService {
  /** Varsayılan görevler ve şablonlar ilk kullanımda (müşteri başına bir kez) eklenir */
  async ensureDefaults(tx: Tx, tenantId: string) {
    if (!(await tx.jobRole.count())) {
      await tx.jobRole.createMany({ data: core.DEFAULT_JOB_ROLES.map((name, i) => ({ tenantId, name, sortOrder: (i + 1) * 10 })) });
    }
    if (!(await tx.shiftTemplate.count({ where: { branchId: null } }))) {
      await tx.shiftTemplate.createMany({ data: core.DEFAULT_SHIFT_TEMPLATES.map((t, i) => ({ tenantId, branchId: null, name: t.name, kind: t.kind, startTime: t.startTime, endTime: t.endTime, breakMinutes: 0, sortOrder: (i + 1) * 10, groupKind: t.kind === 'WORK' ? core.groupFromStart(t.startTime) : null })) });
    }
    // Paket 09.32: Raporlu izin türü mevcut müşterilere bir kez eklenir
    if (!(await tx.shiftTemplate.count({ where: { branchId: null, kind: 'SICK_LEAVE' } }))) {
      await tx.shiftTemplate.create({ data: { tenantId, branchId: null, name: 'Raporlu', kind: 'SICK_LEAVE', sortOrder: 80 } });
    }
    // Paket 09.32: merkezden genişletilebilir varsayılan sorumluluklar (şubesiz, görevsiz şablon)
    if (!(await tx.responsibilityTemplate.count({ where: { branchId: null, jobRoleId: null, kind: { in: ['OPENING', 'CLOSING'] } } }))) {
      const have = new Set((await tx.responsibilityTemplate.findMany({ where: { branchId: null, jobRoleId: null }, select: { name: true } })).map((r) => r.name.toLocaleLowerCase('tr-TR')));
      const rows = core.DEFAULT_RESPONSIBILITIES.filter((r) => !have.has(r.name.toLocaleLowerCase('tr-TR')));
      if (rows.length) await tx.responsibilityTemplate.createMany({ data: rows.map((r, i) => ({ tenantId, name: r.name, kind: r.kind, critical: r.critical, sortOrder: (i + 1) * 10 })) });
    }
  }

  /** Paket 09.32: departman çözümü. Katalogdan seçim veya (eski ekranlardan) metin; metin kataloğa eklenir. */
  async resolveDepartment(tx: Tx, tenantId: string, d: { departmentId?: string | null; department?: string | null }): Promise<{ departmentId: string | null; department: string | null } | null> {
    if (d.departmentId !== undefined) {
      if (d.departmentId === null) return { departmentId: null, department: null };
      const dep = await tx.department.findFirst({ where: { id: d.departmentId, active: true } });
      if (!dep) throw new DomainError('Departmanı listeden seçin', 'INVALID_REFERENCE');
      return { departmentId: dep.id, department: dep.name };
    }
    if (d.department === undefined) return null;
    const name = d.department?.trim();
    if (!name) return { departmentId: null, department: null };
    if (name.length < 2) throw new DomainError('Departman adı en az 2 karakter', 'DEPARTMENT_NAME');
    const all = await tx.department.findMany({ select: { id: true, name: true, active: true } });
    const found = all.find((x) => x.name.toLocaleLowerCase('tr-TR') === name.toLocaleLowerCase('tr-TR'));
    if (found) {
      if (!found.active) await tx.department.update({ where: { id: found.id }, data: { active: true } });
      return { departmentId: found.id, department: found.name };
    }
    const c = await tx.department.create({ data: { tenantId, name } });
    return { departmentId: c.id, department: c.name };
  }

  async jobRoles(tx: Tx, tenantId: string, includeInactive = false) {
    await this.ensureDefaults(tx, tenantId);
    return tx.jobRole.findMany({ where: includeInactive ? {} : { active: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, active: true, sortOrder: true } });
  }

  /** Şubenin şablonları: şubeye özel varsa onlar, yoksa müşteri varsayılanı (şube düzenleyince kopyalanır) */
  async templates(tx: Tx, tenantId: string, branchId: string) {
    await this.ensureDefaults(tx, tenantId);
    const own = await tx.shiftTemplate.findMany({ where: { branchId, active: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
    const list = own.length ? own : await tx.shiftTemplate.findMany({ where: { branchId: null, active: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
    return list.map((t) => ({ id: t.id, name: t.name, kind: t.kind as core.ShiftKind, kindLabel: core.SHIFT_KIND_LABEL[t.kind as core.ShiftKind], startTime: t.startTime, endTime: t.endTime, breakMinutes: t.breakMinutes, groupKind: (t.groupKind ?? (t.kind === 'WORK' ? core.groupFromStart(t.startTime) : null)) as core.ShiftGroupKind | null, own: t.branchId === branchId, netMinutes: t.startTime && t.endTime ? core.netMinutes(...Object.values(core.shiftTimes('2026-01-05', t.startTime, t.endTime)) as [string, string], t.breakMinutes) : null }));
  }

  /** Şablon kaydı. Şube ilk kez düzenlerken varsayılanlar şubeye kopyalanır (müşteri varsayılanı değişmez). */
  async saveTemplate(tx: Tx, tenantId: string, branchId: string, d: { id?: string; name: string; kind: core.ShiftKind; startTime?: string | null; endTime?: string | null; breakMinutes?: number; active?: boolean; groupKind?: core.ShiftGroupKind | null }) {
    await this.ensureDefaults(tx, tenantId);
    if (!(await tx.shiftTemplate.count({ where: { branchId } }))) {
      const defs = await tx.shiftTemplate.findMany({ where: { branchId: null, active: true } });
      for (const t of defs) await tx.shiftTemplate.create({ data: { tenantId, branchId, name: t.name, kind: t.kind, startTime: t.startTime, endTime: t.endTime, breakMinutes: t.breakMinutes, sortOrder: t.sortOrder, groupKind: t.groupKind } });
      if (d.id) {
        const src = defs.find((t) => t.id === d.id);
        if (src) d.id = (await tx.shiftTemplate.findFirstOrThrow({ where: { branchId, name: src.name } })).id;
      }
    }
    const work = d.kind === 'WORK';
    if (work && (!!d.startTime !== !!d.endTime)) throw new DomainError('Başlangıç ve bitiş saatini birlikte girin', 'TEMPLATE_TIMES');
    if (work && d.startTime && d.endTime) core.shiftTimes('2026-01-05', d.startTime, d.endTime);
    const data = { name: d.name.trim(), kind: d.kind, startTime: work ? (d.startTime ?? null) : null, endTime: work ? (d.endTime ?? null) : null, breakMinutes: work ? (d.breakMinutes ?? 0) : 0, groupKind: work ? (d.groupKind ?? core.groupFromStart(d.startTime)) : null, ...(d.active === undefined ? {} : { active: d.active }) };
    try {
      if (d.id) {
        const t = await tx.shiftTemplate.findUnique({ where: { id: d.id } });
        if (!t || t.branchId !== branchId) throw new NotFoundException({ message: 'Şablon bulunamadı', code: 'NOT_FOUND' });
        return await tx.shiftTemplate.update({ where: { id: d.id }, data });
      }
      return await tx.shiftTemplate.create({ data: { tenantId, branchId, ...data, sortOrder: 500 } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new DomainError('Bu adla bir şablon zaten var', 'TEMPLATE_EXISTS', 409);
      throw e;
    }
  }

  /** Haftanın programı (yoksa taslak oluşturulur) */
  async week(tx: Tx, tenantId: string, branchId: string, weekStart: string, create = true) {
    if (core.weekStartOf(weekStart) !== weekStart) throw new DomainError('Hafta pazartesi günüyle başlar', 'WEEK_START');
    const w = await tx.scheduleWeek.findFirst({ where: { branchId, weekStart: dateOf(weekStart) } });
    if (w || !create) return w;
    try {
      return await tx.scheduleWeek.create({ data: { tenantId, branchId, weekStart: dateOf(weekStart) } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return tx.scheduleWeek.findFirstOrThrow({ where: { branchId, weekStart: dateOf(weekStart) } });
      throw e;
    }
  }

  /** Şubenin ekibi: ana şubesi bu şube olan etkin personel (maaş YOK). Ana şubesi başka olup bu hafta burada görevli olanlar ayrıca. */
  async team(tx: Tx, branchId: string, date: string) {
    const emps = await tx.employee.findMany({
      where: { branchId, active: true, OR: [{ endDate: null }, { endDate: { gte: dateOf(date) } }] },
      select: { id: true, fullName: true, jobRoleId: true, extraRoleIds: true, department: true, weeklyTargetMinutes: true, defaultTemplateId: true, offDayPrefs: true, managerId: true, userId: true, startDate: true, businessId: true, branchId: true },
      orderBy: { fullName: 'asc' },
    });
    return emps;
  }

  private async shiftView(tx: Tx, rows: Awaited<ReturnType<Tx['workShift']['findMany']>>, editableWeekIds: Set<string>): Promise<ShiftRowView[]> {
    const emps = await tx.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, fullName: true, branchId: true } });
    const brs = await tx.branch.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.branchId))] } }, select: { id: true, name: true } });
    const roles = await tx.jobRole.findMany({ where: { id: { in: rows.map((r) => r.jobRoleId).filter(Boolean) as string[] } }, select: { id: true, name: true } });
    const tplIds = [...new Set(rows.map((r) => r.templateId).filter(Boolean))] as string[];
    const tplGroup = new Map((tplIds.length ? await tx.shiftTemplate.findMany({ where: { id: { in: tplIds } }, select: { id: true, groupKind: true } }) : []).map((t) => [t.id, t.groupKind]));
    return rows.map((r) => {
      const e = emps.find((x) => x.id === r.employeeId);
      const s = fromTs(r.startsAt);
      const en = fromTs(r.endsAt);
      return {
        id: r.id,
        employeeId: r.employeeId,
        employeeName: e?.fullName ?? '—',
        branchId: r.branchId,
        branchName: brs.find((b) => b.id === r.branchId)?.name ?? '—',
        homeBranchId: e?.branchId ?? null,
        temporary: !!e?.branchId && e.branchId !== r.branchId,
        workDate: fmtDate(r.workDate)!,
        kind: r.kind as core.ShiftKind,
        kindLabel: core.SHIFT_KIND_LABEL[r.kind as core.ShiftKind],
        startsAt: s,
        endsAt: en,
        breakMinutes: r.breakMinutes,
        netMinutes: s && en ? core.netMinutes(s, en, r.breakMinutes) : null,
        breakStart: fromTs(r.breakStart)?.slice(11, 16) ?? null,
        jobRoleId: r.jobRoleId,
        jobRole: roles.find((x) => x.id === r.jobRoleId)?.name ?? null,
        templateId: r.templateId,
        note: r.note,
        ...shiftGroupOf(r, r.templateId ? tplGroup.get(r.templateId) : null),
        editable: editableWeekIds.has(r.weekId),
      };
    });
  }

  /**
   * Haftalık program görünümü: bu şubenin programındaki satırlar + başka şubenin programından bu şubeye geçici gelen
   * personel (yalnız okunur). Personel, gün, toplam süre ve hedef farkı.
   */
  async weekView(tx: Tx, tenantId: string, branchId: string, weekStart: string) {
    const w = await this.week(tx, tenantId, branchId, weekStart);
    const dates = core.weekDates(weekStart);
    const rows = await tx.workShift.findMany({ where: { OR: [{ weekId: w!.id }, { branchId, workDate: { gte: dateOf(dates[0]), lte: dateOf(dates[6]) } }] }, orderBy: [{ workDate: 'asc' }, { startsAt: 'asc' }] });
    const shifts = await this.shiftView(tx, rows, new Set([w!.id]));
    const team = await this.team(tx, branchId, dates[6]);
    const guests = [...new Set(shifts.filter((s) => !team.some((t) => t.id === s.employeeId)).map((s) => s.employeeId))];
    const guestRows = guests.length ? await tx.employee.findMany({ where: { id: { in: guests } }, select: { id: true, fullName: true, jobRoleId: true, weeklyTargetMinutes: true, branchId: true } }) : [];
    const roles = await tx.jobRole.findMany({ select: { id: true, name: true } });
    const totals = core.weeklyTotals(shifts.map((s) => ({ ...s })), Object.fromEntries([...team, ...guestRows].map((e) => [e.id, e.weeklyTargetMinutes])));
    const brName = new Map((await tx.branch.findMany({ where: { id: { in: guestRows.map((g) => g.branchId).filter(Boolean) as string[] } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    const people = [
      ...team.map((e) => ({ id: e.id, name: e.fullName, jobRole: roles.find((r) => r.id === e.jobRoleId)?.name ?? null, jobRoleId: e.jobRoleId, guest: false, homeBranch: null as string | null, targetMinutes: e.weeklyTargetMinutes, offDayPrefs: e.offDayPrefs, defaultTemplateId: e.defaultTemplateId })),
      ...guestRows.map((e) => ({ id: e.id, name: e.fullName, jobRole: roles.find((r) => r.id === e.jobRoleId)?.name ?? null, jobRoleId: e.jobRoleId, guest: true, homeBranch: e.branchId ? (brName.get(e.branchId) ?? null) : null, targetMinutes: e.weeklyTargetMinutes, offDayPrefs: [] as number[], defaultTemplateId: null as string | null })),
    ].map((p) => ({ ...p, week: totals[p.id] ?? { minutes: 0, days: 0, leaveDays: 0, target: p.targetMinutes ?? null, overTarget: null } }));
    const planned = new Set(shifts.map((s) => s.employeeId));
    return {
      weekId: w!.id,
      weekStart,
      dates,
      status: w!.status as 'DRAFT' | 'PUBLISHED',
      statusLabel: w!.status === 'PUBLISHED' ? 'Yayımlandı' : 'Taslak',
      version: w!.version,
      publishedAt: w!.publishedAt?.toISOString() ?? null,
      people,
      shifts,
      unplanned: people.filter((p) => !p.guest && !planned.has(p.id)).map((p) => p.id),
      coverage: await this.coverage(tx, branchId, dates),
    };
  }

  private async lockWeek(tx: Tx, weekId: string) {
    await tx.$queryRaw`SELECT id FROM schedule_week WHERE id = ${weekId}::uuid FOR UPDATE`;
  }

  /** Bir değişiklik yayımlanmış programı yeniden "taslak değişiklik var" yapmaz; sürüm artar, personel yeni hâli görür. */
  private async touch(tx: Tx, weekId: string) {
    await tx.scheduleWeek.update({ where: { id: weekId }, data: { version: { increment: 1 } } });
  }

  private async existingFor(tx: Tx, employeeIds: string[], from: string, to: string) {
    const rows = await tx.workShift.findMany({ where: { employeeId: { in: employeeIds }, workDate: { gte: dateOf(core.addDaysIso(from, -1)), lte: dateOf(core.addDaysIso(to, 1)) } } });
    return rows.map((r) => ({ id: r.id, weekId: r.weekId, employeeId: r.employeeId, branchId: r.branchId, workDate: fmtDate(r.workDate)!, kind: r.kind as core.ShiftKind, startsAt: fromTs(r.startsAt), endsAt: fromTs(r.endsAt), breakMinutes: r.breakMinutes }));
  }

  /** Çatışma iletisini şube adıyla (başka şubenin yalnız adı; ayrıntısı gösterilmez) */
  private async conflictError(tx: Tx, name: string, date: string, c: core.Conflict[]) {
    const other = c.find((x) => x.otherBranchId)?.otherBranchId;
    const bn = other ? (await tx.branch.findUnique({ where: { id: other }, select: { name: true } }))?.name : null;
    const msg = c[0].message.replace('başka şube', bn ? `${bn} şubesinde` : 'başka şubede');
    return new DomainError(`${name}, ${core.WEEKDAY_LONG[core.isoDow(date) - 1]} ${date.split('-').reverse().join('.')}: ${msg}`, `SHIFT_${c[0].code}`, 409, { date, code: c[0].code });
  }

  /**
   * Toplu atama: seçilen kişiler × günler. İzin şablonu izin satırı, çalışma şablonu (veya özel saat) çalışma satırı
   * yazar. Varsayılan olarak o günün mevcut satırının yerine geçer; bölünmüş vardiyada ikinci satır eklenir.
   * Çatışma (çakışan saat, izinli gün, başka şubedeki vardiya) tüm işlemi reddeder: yarım kayıt olmaz.
   */
  async assign(tx: Tx, ctx: AuthContext, planBranchId: string, weekStart: string, d: AssignInput) {
    const w = (await this.week(tx, ctx.tenantId, planBranchId, weekStart))!;
    await this.lockWeek(tx, w.id);
    const dates = core.weekDates(weekStart);
    if (d.dates.some((x) => !dates.includes(x))) throw new DomainError('Günler seçilen haftada olmalı', 'DATE_OUT_OF_WEEK');
    const team = await this.team(tx, planBranchId, dates[6]);
    const names = new Map(team.map((e) => [e.id, e.fullName]));
    if (d.employeeIds.some((id) => !names.has(id))) throw new ForbiddenException({ message: 'Yalnız kendi şubenizin personeline vardiya verebilirsiniz', code: 'NOT_TEAM_MEMBER' });
    const workBranchId = d.workBranchId ?? planBranchId;
    if (workBranchId !== planBranchId) {
      const b = await tx.branch.findUnique({ where: { id: workBranchId }, select: { active: true } });
      if (!b?.active) throw new DomainError('Görevlendirilecek şube bulunamadı', 'INVALID_REFERENCE');
    }
    let tpl: { kind: core.ShiftKind; startTime: string | null; endTime: string | null; breakMinutes: number; id: string | null } = { kind: d.kind ?? 'WORK', startTime: null, endTime: null, breakMinutes: 0, id: null };
    if (d.templateId) {
      const t = await tx.shiftTemplate.findUnique({ where: { id: d.templateId } });
      if (!t || !t.active || (t.branchId && t.branchId !== planBranchId)) throw new DomainError('Vardiya şablonunu listeden seçin', 'INVALID_REFERENCE');
      tpl = { kind: t.kind as core.ShiftKind, startTime: t.startTime, endTime: t.endTime, breakMinutes: t.breakMinutes, id: t.id };
    }
    if (d.jobRoleId && !(await tx.jobRole.findFirst({ where: { id: d.jobRoleId, active: true } }))) throw new DomainError('Görevi listeden seçin', 'INVALID_REFERENCE');
    const existing = await this.existingFor(tx, d.employeeIds, dates[0], dates[6]);
    const created: string[] = [];
    for (const empId of d.employeeIds) {
      for (const date of d.dates) {
        const base = core.fromTemplate(tpl, date, d.start && d.end ? { start: d.start, end: d.end, breakMinutes: d.breakMinutes } : d.breakMinutes !== undefined && tpl.startTime ? { start: tpl.startTime, end: tpl.endTime!, breakMinutes: d.breakMinutes } : undefined);
        // Aynı günün bu programdaki satırları: yeni atama yerine geçer (bölünmüş vardiyada çalışma satırları korunur)
        // İzin satırının yerine çalışma ancak açık onayla (replaceLeave) yazılır; aksi halde "izinli" çatışması döner
        const replace = d.addSegment ? [] : existing.filter((x) => x.employeeId === empId && x.workDate === date && x.weekId === w.id && !(base.kind === 'WORK' && x.kind !== 'WORK' && !d.replaceLeave));
        const others = existing.filter((x) => !replace.includes(x));
        const row: core.PlannedShift = { employeeId: empId, branchId: workBranchId, workDate: date, ...base };
        const c = core.conflictsFor(row, others);
        if (c.length) throw await this.conflictError(tx, names.get(empId)!, date, c);
        if (replace.length) await tx.workShift.deleteMany({ where: { id: { in: replace.map((x) => x.id!) }, weekId: w.id } });
        try {
          const bs = base.kind === 'WORK' ? breakStartTs(base.startsAt, base.endsAt, base.breakMinutes, d.breakStart) : null;
          const r = await tx.workShift.create({ data: { tenantId: ctx.tenantId, weekId: w.id, branchId: workBranchId, employeeId: empId, workDate: dateOf(date), kind: base.kind, startsAt: base.startsAt ? toTs(base.startsAt) : null, endsAt: base.endsAt ? toTs(base.endsAt) : null, breakMinutes: base.breakMinutes, breakStart: bs ? toTs(bs) : null, jobRoleId: d.jobRoleId ?? null, templateId: tpl.id, groupKind: base.kind === 'WORK' ? (d.groupKind ?? null) : null, note: d.note?.trim() || null, createdById: ctx.userId } });
          if (w.status === 'PUBLISHED') await this.notifyShiftChange(tx, ctx.tenantId, w.id, planBranchId, empId, date);
          created.push(r.id);
          // Bellekteki liste güncellenir (aynı istekte sonraki günlerin çatışma kontrolü için)
          for (const x of replace) existing.splice(existing.indexOf(x), 1);
          existing.push({ id: r.id, weekId: w.id, ...row, startsAt: base.startsAt, endsAt: base.endsAt } as (typeof existing)[number]);
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError || (e instanceof Error && /ws_no_overlap|ws_leave_once|exclusion/i.test(e.message))) throw new DomainError(`${names.get(empId)}: ${date.split('-').reverse().join('.')} için çakışan vardiya veya izin var`, 'SHIFT_OVERLAP', 409);
          throw e;
        }
      }
    }
    await this.touch(tx, w.id);
    return { created: created.length, ids: created };
  }

  /** Tek satırı değiştir (saat, mola, görev, not) veya sil. Yalnız bu şubenin programındaki satır. */
  async changeShift(tx: Tx, planBranchId: string, id: string, d: { start?: string; end?: string; breakMinutes?: number; breakStart?: string | null; jobRoleId?: string | null; note?: string | null; groupKind?: core.ShiftGroupKind | null } | 'DELETE') {
    const r = await tx.workShift.findUnique({ where: { id } });
    const w = r ? await tx.scheduleWeek.findUnique({ where: { id: r.weekId } }) : null;
    if (!r || !w || w.branchId !== planBranchId) throw new NotFoundException({ message: 'Vardiya bulunamadı', code: 'NOT_FOUND' });
    await this.lockWeek(tx, w.id);
    if (d === 'DELETE') {
      const rec = await tx.workRecord.findFirst({ where: { shiftId: id } });
      if (rec) throw new DomainError('Bu vardiya için gerçekleşen çalışma girilmiş; silinemez. Gerekirse çalışma kaydını düzeltin.', 'SHIFT_HAS_RECORD', 409);
      await tx.workShift.delete({ where: { id } });
      await this.touch(tx, w.id);
      if (w.status === 'PUBLISHED') await this.notifyShiftChange(tx, r.tenantId, w.id, planBranchId, r.employeeId, fmtDate(r.workDate)!);
      return { ok: true };
    }
    if (d.jobRoleId && !(await tx.jobRole.findFirst({ where: { id: d.jobRoleId, active: true } }))) throw new DomainError('Görevi listeden seçin', 'INVALID_REFERENCE');
    const date = fmtDate(r.workDate)!;
    let times: { startsAt: string | null; endsAt: string | null } = { startsAt: fromTs(r.startsAt), endsAt: fromTs(r.endsAt) };
    if (r.kind === 'WORK' && (d.start || d.end)) times = core.shiftTimes(date, d.start ?? times.startsAt!.slice(11, 16), d.end ?? times.endsAt!.slice(11, 16));
    const brk = r.kind === 'WORK' ? (d.breakMinutes ?? r.breakMinutes) : 0;
    if (times.startsAt && times.endsAt) core.netMinutes(times.startsAt, times.endsAt, brk);
    const existing = await this.existingFor(tx, [r.employeeId], date, date);
    const c = core.conflictsFor({ id, employeeId: r.employeeId, branchId: r.branchId, workDate: date, kind: r.kind as core.ShiftKind, ...times, breakMinutes: brk }, existing);
    if (c.length) {
      const e = await tx.employee.findUniqueOrThrow({ where: { id: r.employeeId }, select: { fullName: true } });
      throw await this.conflictError(tx, e.fullName, date, c);
    }
    // Mola saati: verilmişse yeniden yerleştirilir; saat/mola değişip eski mola dışarıda kalırsa temizlenir
    const oldBs = fromTs(r.breakStart)?.slice(11, 16) ?? null;
    let bs: string | null = null;
    if (d.breakStart !== undefined) bs = breakStartTs(times.startsAt, times.endsAt, brk, d.breakStart);
    else if (oldBs && brk) {
      try {
        bs = breakStartTs(times.startsAt, times.endsAt, brk, oldBs);
      } catch {
        bs = null;
      }
    }
    await tx.workShift.update({ where: { id }, data: { startsAt: times.startsAt ? toTs(times.startsAt) : null, endsAt: times.endsAt ? toTs(times.endsAt) : null, breakMinutes: brk, breakStart: bs ? toTs(bs) : null, ...(d.jobRoleId !== undefined ? { jobRoleId: d.jobRoleId } : {}), ...(d.note !== undefined ? { note: d.note?.trim() || null } : {}), ...(d.groupKind !== undefined && r.kind === 'WORK' ? { groupKind: d.groupKind } : {}) } });
    await this.touch(tx, w.id);
    if (w.status === 'PUBLISHED') await this.notifyShiftChange(tx, r.tenantId, w.id, planBranchId, r.employeeId, date);
    if (d.groupKind !== undefined) await tx.auditLog.create({ data: { tenantId: r.tenantId, action: 'work_shift.group', entity: 'work_shift', entityId: id, data: { from: r.groupKind, to: d.groupKind } } });
    return { ok: true };
  }

  /**
   * 09.33: yayımlanmış programdaki değişiklik ilgili personele bildirilir. Anahtar, kişinin o günkü programının yeni
   * hâlinden üretilir: aynı değişiklik (yeniden kaydetme, tekrar istek) ikinci bildirim üretmez; farklı değişiklik üretir.
   */
  async notifyShiftChange(tx: Tx, tenantId: string, weekId: string, branchId: string, employeeId: string, date: string) {
    const e = await tx.employee.findUnique({ where: { id: employeeId }, select: { userId: true } });
    if (!e?.userId) return;
    const rows = await tx.workShift.findMany({ where: { employeeId, workDate: dateOf(date) }, orderBy: { startsAt: 'asc' }, select: { kind: true, startsAt: true, endsAt: true, branchId: true, breakMinutes: true } });
    const state = rows.map((r) => `${r.kind}|${fromTs(r.startsAt) ?? ''}|${fromTs(r.endsAt) ?? ''}|${r.branchId}|${r.breakMinutes}`).join(';') || 'EMPTY';
    const hash = createHash('sha256').update(state).digest('hex').slice(0, 16);
    const dedupKey = `shiftchg:${weekId}:${employeeId}:${date}:${hash}`;
    const work = rows.filter((r) => r.kind === 'WORK');
    const day = `${core.WEEKDAY_LONG[core.isoDow(date) - 1]} ${date.split('-').reverse().join('.')}`;
    const body = !rows.length ? `${day}: vardiyanız kaldırıldı.` : work.length ? `${day}: ${work.map((r) => `${fromTs(r.startsAt)!.slice(11, 16)}–${fromTs(r.endsAt)!.slice(11, 16)}`).join(', ')}` : `${day}: ${core.SHIFT_KIND_LABEL[rows[0].kind as core.ShiftKind]}`;
    await tx.notification.upsert({ where: { tenantId_userId_dedupKey: { tenantId, userId: e.userId, dedupKey } }, create: { tenantId, userId: e.userId, kind: 'SCHEDULE', dedupKey, refKey: `schedule:${weekId}`, title: 'Vardiyanız değişti', body, href: '/sube?b=vardiyam' }, update: {} });
    void branchId;
  }

  /**
   * 09.33: iki personelin vardiyasını değiştir (yalnız bu şubenin programında, gerçekleşen kaydı olmayan çalışma
   * satırları). Çatışma kontrolü her iki kişi için yapılır; ya ikisi de değişir ya hiçbiri.
   */
  async swapShifts(tx: Tx, ctx: AuthContext, planBranchId: string, aId: string, bId: string) {
    if (aId === bId) throw new DomainError('İki farklı vardiya seçin', 'SAME_SHIFT');
    const rows = await tx.workShift.findMany({ where: { id: { in: [aId, bId] } } });
    const a = rows.find((r) => r.id === aId);
    const b = rows.find((r) => r.id === bId);
    const weeks = await tx.scheduleWeek.findMany({ where: { id: { in: rows.map((r) => r.weekId) } } });
    if (!a || !b || weeks.some((w) => w.branchId !== planBranchId)) throw new NotFoundException({ message: 'Vardiya bulunamadı', code: 'NOT_FOUND' });
    if (a.kind !== 'WORK' || b.kind !== 'WORK') throw new DomainError('Yalnız çalışma vardiyaları değiştirilebilir', 'SWAP_KIND');
    if (a.employeeId === b.employeeId) throw new DomainError('Aynı kişinin iki vardiyası değiştirilemez', 'SWAP_SAME_PERSON');
    for (const w of weeks) await this.lockWeek(tx, w.id);
    if (await tx.workRecord.findFirst({ where: { shiftId: { in: [aId, bId] } }, select: { id: true } })) throw new DomainError('Gerçekleşen çalışması girilmiş vardiya değiştirilemez', 'SHIFT_HAS_RECORD', 409);
    const dA = fmtDate(a.workDate)!;
    const dB = fmtDate(b.workDate)!;
    const from = dA < dB ? dA : dB;
    const to = dA < dB ? dB : dA;
    const existing = (await this.existingFor(tx, [a.employeeId, b.employeeId], from, to)).filter((x) => x.id !== aId && x.id !== bId);
    const names = new Map((await tx.employee.findMany({ where: { id: { in: [a.employeeId, b.employeeId] } }, select: { id: true, fullName: true } })).map((e) => [e.id, e.fullName]));
    const plan = (x: typeof a, emp: string): core.PlannedShift => ({ employeeId: emp, branchId: x.branchId, workDate: fmtDate(x.workDate)!, kind: 'WORK', startsAt: fromTs(x.startsAt), endsAt: fromTs(x.endsAt), breakMinutes: x.breakMinutes });
    for (const [x, emp] of [[a, b.employeeId], [b, a.employeeId]] as const) {
      const c = core.conflictsFor(plan(x, emp), existing);
      if (c.length) throw await this.conflictError(tx, names.get(emp)!, fmtDate(x.workDate)!, c);
    }
    // Hariç tutma kısıtı ara durumda çakışmasın diye satırlar silinip aynı alanlarla yeniden yazılır
    await tx.workShift.deleteMany({ where: { id: { in: [aId, bId] } } });
    const copy = (x: typeof a, emp: string) => tx.workShift.create({ data: { tenantId: x.tenantId, weekId: x.weekId, branchId: x.branchId, employeeId: emp, workDate: x.workDate, kind: 'WORK', startsAt: x.startsAt, endsAt: x.endsAt, breakMinutes: x.breakMinutes, breakStart: x.breakStart, jobRoleId: x.jobRoleId, templateId: x.templateId, groupKind: x.groupKind, note: x.note, createdById: ctx.userId } });
    try {
      const na = await copy(a, b.employeeId);
      const nb = await copy(b, a.employeeId);
      for (const w of weeks) await this.touch(tx, w.id);
      for (const w of weeks.filter((x) => x.status === 'PUBLISHED')) {
        for (const [emp, d] of [[a.employeeId, dA], [a.employeeId, dB], [b.employeeId, dA], [b.employeeId, dB]] as const) if (rows.some((r) => r.weekId === w.id && fmtDate(r.workDate) === d)) await this.notifyShiftChange(tx, ctx.tenantId, w.id, planBranchId, emp, d);
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'work_shift.swap', entity: 'work_shift', entityId: na.id, data: { from: [aId, bId], to: [na.id, nb.id], employees: [a.employeeId, b.employeeId] } } });
      return { ok: true, ids: [na.id, nb.id] };
    } catch (e) {
      if (e instanceof Error && /ws_no_overlap|exclusion|23P01/.test(e.message)) throw new DomainError('Vardiyalar değiştirilemedi: çakışan vardiya var', 'SHIFT_OVERLAP', 409);
      throw e;
    }
  }

  /**
   * Geçen haftayı kopyala: yalnız bu programın satırları, ekipte hâlâ etkin personel için. Hedef haftada satırı olan
   * kişi-gün atlanır (üzerine yazılmaz); çatışan satır atlanır ve raporlanır.
   */
  async copyLastWeek(tx: Tx, ctx: AuthContext, planBranchId: string, weekStart: string) {
    const w = (await this.week(tx, ctx.tenantId, planBranchId, weekStart))!;
    await this.lockWeek(tx, w.id);
    const prev = await this.week(tx, ctx.tenantId, planBranchId, core.addDaysIso(weekStart, -7), false);
    if (!prev) throw new DomainError('Geçen hafta için program yok', 'NO_PREVIOUS_WEEK', 404);
    const src = await tx.workShift.findMany({ where: { weekId: prev.id } });
    const dates = core.weekDates(weekStart);
    const team = new Set((await this.team(tx, planBranchId, dates[6])).map((e) => e.id));
    const rows = core.copyWeek(src.filter((r) => team.has(r.employeeId)).map((r) => ({ id: r.id, employeeId: r.employeeId, branchId: r.branchId, workDate: fmtDate(r.workDate)!, kind: r.kind as core.ShiftKind, startsAt: fromTs(r.startsAt), endsAt: fromTs(r.endsAt), breakMinutes: r.breakMinutes, jobRoleId: r.jobRoleId, templateId: r.templateId, note: r.note })));
    const existing = await this.existingFor(tx, [...team], dates[0], dates[6]);
    const taken = new Set(existing.filter((x) => dates.includes(x.workDate)).map((x) => `${x.employeeId}|${x.workDate}`));
    let copied = 0;
    const skipped: { employeeId: string; date: string; reason: string }[] = [];
    for (const r of rows) {
      if (taken.has(`${r.employeeId}|${r.workDate}`)) {
        skipped.push({ employeeId: r.employeeId, date: r.workDate, reason: 'Bu güne zaten vardiya girilmiş' });
        continue;
      }
      const c = core.conflictsFor(r, existing);
      if (c.length) {
        skipped.push({ employeeId: r.employeeId, date: r.workDate, reason: c[0].message });
        continue;
      }
      const n = await tx.workShift.create({ data: { tenantId: ctx.tenantId, weekId: w.id, branchId: r.branchId, employeeId: r.employeeId, workDate: dateOf(r.workDate), kind: r.kind, startsAt: r.startsAt ? toTs(r.startsAt) : null, endsAt: r.endsAt ? toTs(r.endsAt) : null, breakMinutes: r.breakMinutes, jobRoleId: r.jobRoleId, templateId: r.templateId, note: r.note, createdById: ctx.userId } });
      existing.push({ ...r, id: n.id, weekId: w.id });
      copied++;
    }
    if (copied) await this.touch(tx, w.id);
    return { copied, skipped };
  }

  /** Yayımla: personel kendi vardiyasını görür; sistem erişimi olan personele uygulama içi bildirim gider. */
  async publish(tx: Tx, ctx: AuthContext, planBranchId: string, weekStart: string) {
    const w = (await this.week(tx, ctx.tenantId, planBranchId, weekStart))!;
    await this.lockWeek(tx, w.id);
    const rows = await tx.workShift.findMany({ where: { weekId: w.id }, select: { employeeId: true } });
    if (!rows.length) throw new DomainError('Boş program yayımlanamaz; önce vardiya ekleyin', 'EMPTY_SCHEDULE');
    const again = w.status === 'PUBLISHED';
    await tx.scheduleWeek.update({ where: { id: w.id }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedById: ctx.userId, version: { increment: 1 } } });
    const users = await tx.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] }, userId: { not: null } }, select: { userId: true } });
    const branch = await tx.branch.findUniqueOrThrow({ where: { id: planBranchId }, select: { name: true } });
    const range = `${weekStart.split('-').reverse().join('.')} haftası`;
    let notified = 0;
    for (const u of users) {
      const dedupKey = `schedule:${w.id}:${w.version + 1}`;
      await tx.notification.upsert({
        where: { tenantId_userId_dedupKey: { tenantId: ctx.tenantId, userId: u.userId!, dedupKey } },
        create: { tenantId: ctx.tenantId, userId: u.userId!, kind: 'SCHEDULE', dedupKey, refKey: `schedule:${w.id}`, title: again ? `${branch.name}: ${range} programı güncellendi` : `${branch.name}: ${range} programı yayımlandı`, body: 'Vardiyanızı "Vardiyam" bölümünde görebilirsiniz.', href: '/sube?b=vardiyam' },
        update: {},
      });
      notified++;
    }
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: again ? 'schedule.republish' : 'schedule.publish', entity: 'schedule_week', entityId: w.id, data: { shifts: rows.length, notified } } });
    return { status: 'PUBLISHED', notified, republished: again };
  }

  // ------------------------------------------------------------ gerçekleşen çalışma (puantaj)

  /** Günün çalışma listesi: planlanan vardiya + gerçekleşen kayıt (ayrı). Teyit edilmeyen "teyit edilmedi" görünür. */
  async dayRecords(tx: Tx, branchId: string, date: string) {
    const shifts = await tx.workShift.findMany({ where: { branchId, workDate: dateOf(date) }, orderBy: { startsAt: 'asc' } });
    const weekIds = [...new Set(shifts.map((s) => s.weekId))];
    const weeks = await tx.scheduleWeek.findMany({ where: { id: { in: weekIds } }, select: { id: true, status: true } });
    const view = await this.shiftView(tx, shifts, new Set());
    const recs = await tx.workRecord.findMany({ where: { branchId, workDate: dateOf(date) } });
    const extra = recs.filter((r) => !r.shiftId);
    const names = new Map((await tx.employee.findMany({ where: { id: { in: extra.map((r) => r.employeeId) } }, select: { id: true, fullName: true } })).map((e) => [e.id, e.fullName]));
    const recView = (r: (typeof recs)[number] | undefined, planned: { startsAt: string | null; endsAt: string | null; breakMinutes: number } | null) => {
      if (!r) return null;
      const m = core.workMetrics(planned, { status: r.status as core.WorkStatus, start: fromTs(r.actualStart), end: fromTs(r.actualEnd), breakMinutes: r.breakMinutes });
      return { id: r.id, status: r.status as core.WorkStatus, statusLabel: core.WORK_STATUS_LABEL[r.status as core.WorkStatus], actualStart: fromTs(r.actualStart), actualEnd: fromTs(r.actualEnd), breakMinutes: r.breakMinutes, note: r.note, confirmed: !!r.managerConfirmedAt, centerChecked: !!r.centerCheckedAt, ...m };
    };
    return {
      date,
      rows: view.map((s) => ({ shift: { ...s, published: weeks.find((w) => w.id === shifts.find((x) => x.id === s.id)!.weekId)?.status === 'PUBLISHED' }, record: recView(recs.find((r) => r.shiftId === s.id), s) })),
      unplanned: extra.map((r) => ({ employeeId: r.employeeId, employeeName: names.get(r.employeeId) ?? '—', record: recView(r, null) })),
    };
  }

  /**
   * Gerçekleşen çalışmayı gir/düzelt (şube yöneticisi: kendi şubesi; merkez: kapsam). Başladı → çalıştı; gelmedi;
   * izinli. Yönetici girdiğinde teyit edilmiş sayılır. Merkez kontrol ettiyse şube değiştiremez. Bordro hareketi YOK.
   */
  async saveRecord(tx: Tx, ctx: AuthContext, branchId: string, d: { shiftId?: string | null; employeeId?: string; date?: string; status: core.WorkStatus; start?: string | null; end?: string | null; breakMinutes?: number; note?: string | null }) {
    let shift: Awaited<ReturnType<Tx['workShift']['findUnique']>> = null;
    if (d.shiftId) {
      shift = await tx.workShift.findUnique({ where: { id: d.shiftId } });
      if (!shift || shift.branchId !== branchId) throw new NotFoundException({ message: 'Vardiya bulunamadı', code: 'NOT_FOUND' });
      if (shift.kind !== 'WORK') throw new DomainError('İzin satırına çalışma girilmez', 'SHIFT_IS_LEAVE');
    }
    const employeeId = shift?.employeeId ?? d.employeeId;
    const date = shift ? fmtDate(shift.workDate)! : d.date;
    if (!employeeId || !date) throw new DomainError('Personel ve tarih seçin', 'RECORD_TARGET');
    if (!shift) {
      const e = await tx.employee.findUnique({ where: { id: employeeId }, select: { branchId: true, active: true } });
      if (!e?.active || e.branchId !== branchId) throw new ForbiddenException({ message: 'Yalnız kendi şubenizin personeli için plansız çalışma girebilirsiniz', code: 'NOT_TEAM_MEMBER' });
    }
    const today = core.todayInTz();
    if (date > today) throw new DomainError('Gelecek gün için çalışma girilmez', 'FUTURE_DATE');
    const at = (t: string | null | undefined, base: string) => {
      if (!t) return null;
      if (/^\d{4}-\d{2}-\d{2}T/.test(t)) return t.length === 16 ? `${t}:00` : t;
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new DomainError('Saat SS:DD biçiminde olmalı', 'TIME_FORMAT');
      return `${base}T${t}:00`;
    };
    const start = d.status === 'STARTED' || d.status === 'WORKED' ? at(d.start, date) : null;
    let end = d.status === 'WORKED' ? at(d.end, date) : null;
    if ((d.status === 'STARTED' || d.status === 'WORKED') && !start) throw new DomainError('Başlangıç saatini girin', 'START_REQUIRED');
    if (d.status === 'WORKED' && !end) throw new DomainError('Bitiş saatini girin', 'END_REQUIRED');
    if (start && end && end <= start) end = `${core.addDaysIso(end.slice(0, 10), 1)}${end.slice(10)}`; // gece yarısını geçen
    if (start && end) core.netMinutes(start, end, d.breakMinutes ?? 0);
    const prev = shift ? await tx.workRecord.findFirst({ where: { shiftId: shift.id } }) : null;
    if (prev?.centerCheckedAt && ctx.role === 'BRANCH_STAFF') throw new DomainError('Merkez bu kaydı kontrol etti; değişiklik için merkeze bildirin', 'RECORD_CHECKED', 409);
    const data = { status: d.status, actualStart: start ? toTs(start) : null, actualEnd: end ? toTs(end) : null, breakMinutes: start ? (d.breakMinutes ?? 0) : 0, note: d.note?.trim() || null, managerConfirmedById: ctx.userId, managerConfirmedAt: new Date(), centerCheckedById: null, centerCheckedAt: null };
    try {
      const r = prev
        ? await tx.workRecord.update({ where: { id: prev.id }, data })
        : await tx.workRecord.create({ data: { tenantId: ctx.tenantId, employeeId, branchId, workDate: dateOf(date), shiftId: shift?.id ?? null, createdById: ctx.userId, ...data } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: prev ? 'work_record.update' : 'work_record.create', entity: 'work_record', entityId: r.id, data: { status: d.status } } });
      return { id: r.id };
    } catch (e) {
      if (e instanceof Error && /wr_no_overlap|wr_open_overlap|exclusion|23P01/.test(e.message)) throw new DomainError('Bu kişinin aynı saatlerde başka çalışma kaydı var', 'RECORD_OVERLAP', 409);
      throw e;
    }
  }

  // ------------------------------------------------------------ personelin kendi vardiyası

  /** Personelin kendi yayımlanmış vardiyaları (bu ve gelecek hafta). Taslak program personele görünmez. */
  // ------------------------------------------------------------ 09.18 personel ihtiyacı

  async needs(tx: Tx, branchId: string) {
    const rows = await tx.staffingNeed.findMany({ where: { branchId, active: true }, orderBy: [{ scope: 'asc' }, { weekday: 'asc' }, { date: 'asc' }, { startTime: 'asc' }] });
    const roles = new Map((await tx.jobRole.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
    const deps = new Map((await tx.department.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
    return rows.map((r) => ({ id: r.id, scope: r.scope as core.NeedScope, weekday: r.weekday, date: fmtDate(r.date), label: r.label, jobRoleId: r.jobRoleId, departmentId: r.departmentId, jobRole: r.jobRoleId ? (roles.get(r.jobRoleId) ?? '—') : (deps.get(r.departmentId!) ?? '—'), target: r.jobRoleId ? 'ROLE' : 'DEPARTMENT', start: r.startTime, end: r.endTime, count: r.count }));
  }

  async saveNeed(tx: Tx, ctx: AuthContext, branchId: string, d: { id?: string; scope: core.NeedScope; weekday?: number | null; date?: string | null; label?: string | null; jobRoleId?: string | null; departmentId?: string | null; start: string; end: string; count: number }) {
    const rule = { scope: d.scope, weekday: d.scope === 'DOW' ? (d.weekday ?? null) : null, date: d.scope === 'DATE' ? (d.date ?? null) : null, jobRoleId: d.jobRoleId ?? null, departmentId: d.departmentId ?? null, start: d.start, end: d.end, count: d.count };
    const err = core.validateNeed(rule);
    if (err) throw new DomainError(err, 'NEED_INVALID');
    if (rule.jobRoleId && !(await tx.jobRole.findFirst({ where: { id: rule.jobRoleId, active: true } }))) throw new DomainError('Görevi listeden seçin', 'INVALID_REFERENCE');
    if (rule.departmentId && !(await tx.department.findFirst({ where: { id: rule.departmentId, active: true } }))) throw new DomainError('Departmanı listeden seçin', 'INVALID_REFERENCE');
    const data = { scope: rule.scope, weekday: rule.weekday, date: rule.date ? dateOf(rule.date) : null, label: d.scope === 'DATE' ? d.label?.trim() || null : null, jobRoleId: rule.jobRoleId, departmentId: rule.departmentId, startTime: d.start, endTime: d.end, count: d.count };
    if (d.id) {
      const old = await tx.staffingNeed.findUnique({ where: { id: d.id } });
      if (!old || old.branchId !== branchId || !old.active) throw new NotFoundException({ message: 'İhtiyaç tanımı bulunamadı', code: 'NOT_FOUND' });
      await tx.staffingNeed.update({ where: { id: d.id }, data });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'staffing_need.update', entity: 'staffing_need', entityId: d.id, data: { branchId } } });
      return { id: d.id };
    }
    const r = await tx.staffingNeed.create({ data: { tenantId: ctx.tenantId, branchId, ...data, createdById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'staffing_need.create', entity: 'staffing_need', entityId: r.id, data: { branchId } } });
    return { id: r.id };
  }

  async removeNeed(tx: Tx, ctx: AuthContext, branchId: string, id: string) {
    const old = await tx.staffingNeed.findUnique({ where: { id } });
    if (!old || old.branchId !== branchId || !old.active) throw new NotFoundException({ message: 'İhtiyaç tanımı bulunamadı', code: 'NOT_FOUND' });
    await tx.staffingNeed.update({ where: { id }, data: { active: false } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'staffing_need.remove', entity: 'staffing_need', entityId: id, data: { branchId } } });
    return { ok: true };
  }

  /**
   * Günlerin görev bazlı personel karşılaması. Vardiyanın görevi yoksa personelin ana görevi kullanılır. Bir kişi bir
   * dilimde yalnız bir görevi karşılar; mola saatleri çalışmıyor sayılır. İhtiyaç tanımlı değilse uyarı üretilmez.
   */
  async coverage(tx: Tx, branchId: string, dates: string[]) {
    const rules = (await this.needs(tx, branchId)).map((r) => ({ id: r.id, scope: r.scope, weekday: r.weekday, date: r.date, jobRoleId: r.jobRoleId, departmentId: r.departmentId, start: r.start, end: r.end, count: r.count }));
    const roles = new Map((await tx.jobRole.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
    const deps = new Map((await tx.department.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
    if (!rules.length) return { defined: false, days: dates.map((date) => ({ date, scope: null, shortages: [], overstaffed: [], unplanned: [], ranges: [], estimatedBreaks: 0, missingTotal: 0 })) };
    const rows = await tx.workShift.findMany({ where: { branchId, kind: 'WORK', workDate: { gte: dateOf(core.addDaysIso(dates[0], -1)), lte: dateOf(dates[dates.length - 1]) } } });
    const empRows = await tx.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, jobRoleId: true, departmentId: true } });
    const emps = new Map(empRows.map((e) => [e.id, e.jobRoleId]));
    const empDep = new Map(empRows.map((e) => [e.id, e.departmentId]));
    const fmt = (x: core.CoverageRange) => ({ jobRoleId: x.jobRoleId, departmentId: x.departmentId, targetKey: x.jobRoleId ? `R:${x.jobRoleId}` : `D:${x.departmentId}`, jobRole: x.jobRoleId ? (roles.get(x.jobRoleId) ?? '—') : (deps.get(x.departmentId!) ?? '—'), start: core.fmtMin(x.start), end: x.end % 1440 === 0 && x.end > 0 ? '24:00' : core.fmtMin(x.end), need: x.need, planned: x.planned, gap: x.gap, status: x.status, breakCaused: x.breakCaused });
    const days = dates.map((date) => {
      const base = toTs(`${date}T00:00:00`).getTime();
      const shifts = rows.map((r) => ({
        employeeId: r.employeeId,
        jobRoleId: r.jobRoleId ?? emps.get(r.employeeId) ?? null,
        departmentId: r.departmentId ?? empDep.get(r.employeeId) ?? null,
        start: Math.round((r.startsAt!.getTime() - base) / 60000),
        end: Math.round((r.endsAt!.getTime() - base) / 60000),
        breakMinutes: r.breakMinutes,
        breakStart: r.breakStart ? Math.round((r.breakStart.getTime() - base) / 60000) : null,
      })).filter((x) => x.end > 0 && x.start < 2880);
      const c = core.dayCoverage(date, rules, shifts);
      // Eksik kişi sayısı: görev başına günün en büyük açığı (aynı kişi iki kez sayılmaz)
      const missing = new Map<string, number>();
      const k = (r: core.CoverageRange) => r.jobRoleId ?? `D:${r.departmentId}`;
      for (const r of c.shortages) missing.set(k(r), Math.max(missing.get(k(r)) ?? 0, r.gap));
      return { date, scope: c.scope, ranges: c.ranges.map(fmt), shortages: c.shortages.map(fmt), overstaffed: c.overstaffed.map(fmt), unplanned: c.unplanned.map(fmt), estimatedBreaks: c.estimatedBreaks, missingTotal: [...missing.values()].reduce((a, b) => a + b, 0) };
    });
    return { defined: true, days };
  }

  /** Belirli bir anda görev bazında açık (Kim Nerede için) */
  shortageAt(day: { ranges: { start: string; end: string; gap: number; status: string }[] }, time: string | null) {
    if (!time) return null;
    return day.ranges.filter((r) => r.start <= time && time < r.end && (r.status === 'SHORT' || r.status === 'UNPLANNED')).reduce((a, r) => a + r.gap, 0);
  }

  async myShifts(tx: Tx, ctx: AuthContext, today: string) {
    const emp = await tx.employee.findFirst({ where: { userId: ctx.userId, active: true }, select: { id: true, fullName: true, branchId: true } });
    if (!emp) return { linked: false as const, today, shifts: [], unread: 0 };
    const from = core.weekStartOf(today);
    const to = core.addDaysIso(from, 13);
    const rows = await tx.workShift.findMany({ where: { employeeId: emp.id, workDate: { gte: dateOf(from), lte: dateOf(to) } }, orderBy: [{ workDate: 'asc' }, { startsAt: 'asc' }] });
    const pub = new Set((await tx.scheduleWeek.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.weekId))] }, status: 'PUBLISHED' }, select: { id: true } })).map((w) => w.id));
    const view = await this.shiftView(tx, rows.filter((r) => pub.has(r.weekId)), new Set());
    const unread = await tx.notification.count({ where: { userId: ctx.userId, kind: 'SCHEDULE', readAt: null } });
    return { linked: true as const, today, employeeName: emp.fullName, shifts: view.map(({ editable: _e, homeBranchId: _h, ...v }) => v), unread };
  }

  // ------------------------------------------------------------ merkez: kim nerede, puantaj

  /**
   * Kim Nerede: seçilen gün ve saat için planlanan çalışma ile teyit edilen çalışma ayrı. Vardiya saatinin başlamış
   * olması fiilen çalışıldığı anlamına gelmez: kayıt yoksa "Teyit edilmedi". Maaş bilgisi yok.
   */
  async whoIsWhere(tx: Tx, ctx: AuthContext, f: { date: string; time: string | null; businessId?: string; branchId?: string; employeeId?: string; jobRoleId?: string; department?: string; status?: string }, hoursOf: (branchId: string) => Promise<core.DayHours[]>) {
    const at = f.time ? `${f.date}T${f.time}:00` : null;
    const emps = (await tx.employee.findMany({
      where: { active: true, ...(f.businessId ? { businessId: f.businessId } : {}), ...(f.employeeId ? { id: f.employeeId } : {}), ...(f.jobRoleId ? { OR: [{ jobRoleId: f.jobRoleId }, { extraRoleIds: { has: f.jobRoleId } }] } : {}), ...(f.department ? { department: f.department } : {}), AND: [{ OR: [{ endDate: null }, { endDate: { gte: dateOf(f.date) } }] }] },
      select: { id: true, fullName: true, businessId: true, branchId: true, jobRoleId: true, department: true, weeklyTargetMinutes: true },
      orderBy: { fullName: 'asc' },
    })).filter((e) => (ctx.scope.all || ctx.scope.businessIds.includes(e.businessId) || (!!e.branchId && ctx.scope.branchIds.includes(e.branchId))));
    const ws = core.weekStartOf(f.date);
    const weekRows = emps.length ? await tx.workShift.findMany({ where: { employeeId: { in: emps.map((e) => e.id) }, workDate: { gte: dateOf(core.addDaysIso(ws, -1)), lte: dateOf(core.addDaysIso(ws, 6)) } } }) : [];
    const recs = emps.length ? await tx.workRecord.findMany({ where: { employeeId: { in: emps.map((e) => e.id) }, workDate: { gte: dateOf(core.addDaysIso(f.date, -1)), lte: dateOf(f.date) } } }) : [];
    const branches = await tx.branch.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    const brName = new Map(branches.map((b) => [b.id, b.name]));
    const roles = new Map((await tx.jobRole.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
    const weeks = await tx.scheduleWeek.findMany({ where: { weekStart: dateOf(ws) }, select: { id: true, branchId: true, status: true } });
    const nonEmpty = new Set((await tx.workShift.groupBy({ by: ['weekId'], where: { weekId: { in: weeks.map((w) => w.id) } } })).map((g) => g.weekId));
    const weekStatus = new Map(weeks.filter((w) => nonEmpty.has(w.id)).map((w) => [w.branchId, w.status]));
    const totals = core.weeklyTotals(weekRows.filter((r) => fmtDate(r.workDate)! >= ws).map((r) => ({ id: r.id, employeeId: r.employeeId, branchId: r.branchId, workDate: fmtDate(r.workDate)!, kind: r.kind as core.ShiftKind, startsAt: fromTs(r.startsAt), endsAt: fromTs(r.endsAt), breakMinutes: r.breakMinutes })), Object.fromEntries(emps.map((e) => [e.id, e.weeklyTargetMinutes])));
    const people = emps.map((e) => {
      // Bugünün satırları + dünden gece yarısını geçen satır
      const day = weekRows.filter((r) => r.employeeId === e.id && (fmtDate(r.workDate) === f.date || (fmtDate(r.workDate) === core.addDaysIso(f.date, -1) && r.kind === 'WORK' && r.endsAt && fromTs(r.endsAt)!.slice(0, 10) === f.date && (!at || fromTs(r.endsAt)! > at))));
      const leave = day.find((r) => r.kind !== 'WORK');
      const work = day.filter((r) => r.kind === 'WORK').sort((a, b) => +a.startsAt! - +b.startsAt!);
      const nowRow = at ? work.find((r) => fromTs(r.startsAt)! <= at && at < fromTs(r.endsAt)!) : null;
      const rec = recs.find((r) => work.some((w) => w.id === r.shiftId)) ?? recs.find((r) => r.employeeId === e.id && fmtDate(r.workDate) === f.date && !r.shiftId);
      const workBranch = (nowRow ?? work[0])?.branchId ?? null;
      let status: 'LEAVE' | 'NOT_PLANNED' | 'PLANNED_LATER' | 'PLANNED_DONE' | 'PLANNED_NOW' = 'NOT_PLANNED';
      if (leave && !work.length) status = 'LEAVE';
      else if (work.length) {
        if (!at) status = 'PLANNED_LATER';
        else if (nowRow) status = 'PLANNED_NOW';
        else status = work.some((r) => fromTs(r.startsAt)! > at) ? 'PLANNED_LATER' : 'PLANNED_DONE';
      }
      const confirmation = !work.length ? null : !rec ? 'UNCONFIRMED' : (rec.status as core.WorkStatus);
      return {
        id: e.id,
        name: e.fullName,
        jobRole: e.jobRoleId ? (roles.get(e.jobRoleId) ?? null) : null,
        department: e.department,
        homeBranchId: e.branchId,
        homeBranch: e.branchId ? (brName.get(e.branchId) ?? null) : null,
        workBranchId: workBranch,
        workBranch: workBranch ? (brName.get(workBranch) ?? null) : null,
        temporary: !!workBranch && !!e.branchId && workBranch !== e.branchId,
        status,
        statusLabel: { LEAVE: leave ? core.SHIFT_KIND_LABEL[leave.kind as core.ShiftKind] : 'İzinli', NOT_PLANNED: 'Planlanmadı', PLANNED_LATER: 'Planlı (henüz başlamadı)', PLANNED_DONE: 'Vardiyası bitti', PLANNED_NOW: 'Şu an planlı' }[status],
        shifts: work.map((r) => ({ start: fromTs(r.startsAt)!.slice(11, 16), end: fromTs(r.endsAt)!.slice(11, 16), branch: brName.get(r.branchId) ?? '—' })),
        confirmation,
        confirmationLabel: confirmation === null ? null : confirmation === 'UNCONFIRMED' ? 'Teyit edilmedi' : core.WORK_STATUS_LABEL[confirmation],
        week: totals[e.id] ?? { minutes: 0, days: 0, leaveDays: 0, target: e.weeklyTargetMinutes, overTarget: null },
      };
    });
    const filtered = people.filter((p) => (!f.branchId || p.homeBranchId === f.branchId || p.workBranchId === f.branchId) && (!f.status || (f.status === 'UNCONFIRMED' ? p.confirmation === 'UNCONFIRMED' : f.status === 'TEMPORARY' ? p.temporary : p.status === f.status)));
    const visibleBranches = branches.filter((b) => (ctx.scope.all || ctx.scope.branchIds.includes(b.id) || emps.some((e) => e.branchId === b.id)) && (!f.branchId || b.id === f.branchId));
    const dow = core.isoDow(f.date);
    const byBranch = [];
    for (const b of visibleBranches) {
      const home = people.filter((p) => p.homeBranchId === b.id);
      const here = people.filter((p) => p.workBranchId === b.id && p.status !== 'LEAVE' && p.status !== 'NOT_PLANNED');
      const hours = (await hoursOf(b.id)).find((h) => h.weekday === dow);
      const openNow = !!at && !!hours && !hours.closed && !!hours.opensAt && !!hours.closesAt && hours.opensAt <= f.time! && (hours.closesAt <= hours.opensAt || f.time! < hours.closesAt);
      const nowCount = here.filter((p) => p.status === 'PLANNED_NOW').length;
      const ws2 = weekStatus.get(b.id) ?? null;
      // Personeli ve planlı çalışanı olmayan şube listede kalabalık yapmaz (şube filtrelenmişse gösterilir)
      if (!home.length && !here.length && !f.branchId) continue;
      const cov = await this.coverage(tx, b.id, [f.date]);
      const today = cov.days[0];
      const shortNow = cov.defined ? this.shortageAt(today, f.time) : null;
      byBranch.push({
        branchId: b.id,
        branch: b.name,
        headcount: home.length,
        plannedToday: here.length,
        plannedNow: at ? nowCount : null,
        confirmed: here.filter((p) => p.confirmation && p.confirmation !== 'UNCONFIRMED').length,
        unconfirmed: here.filter((p) => p.confirmation === 'UNCONFIRMED').length,
        onLeave: home.filter((p) => p.status === 'LEAVE').length,
        notPlanned: home.filter((p) => p.status === 'NOT_PLANNED').length,
        fromOtherBranches: here.filter((p) => p.temporary).length,
        atOtherBranches: home.filter((p) => p.temporary).length,
        weekStatus: ws2 === 'PUBLISHED' ? 'PUBLISHED' : ws2 === 'DRAFT' ? 'DRAFT' : 'NONE',
        weekStatusLabel: ws2 === 'PUBLISHED' ? 'Yayımlandı' : ws2 === 'DRAFT' ? 'Taslak (yayımlanmadı)' : 'Hazırlanmadı',
        /** Eksik personel yalnız tanımlı ihtiyaca göre (tanım yoksa uyarı üretilmez) */
        needsDefined: cov.defined,
        missingToday: cov.defined ? today.missingTotal : null,
        missingNow: shortNow,
        shortageRanges: cov.defined ? today.shortages.length : null,
        unplannedRanges: cov.defined ? today.unplanned.length : null,
        understaffed: cov.defined && (f.time ? (shortNow ?? 0) > 0 : today.missingTotal > 0),
        /** Bugün planlı kimse olmayan, personeli olan şube (ihtiyaç tanımından bağımsız bilgi) */
        nobodyPlanned: home.length > 0 && here.length === 0,
        openNow: at ? openNow : null,
      });
    }
    return { date: f.date, time: f.time, weekStart: ws, people: filtered, byBranch, totals: { people: filtered.length, plannedNow: filtered.filter((p) => p.status === 'PLANNED_NOW').length, unconfirmed: filtered.filter((p) => p.confirmation === 'UNCONFIRMED').length, onLeave: filtered.filter((p) => p.status === 'LEAVE').length, temporary: filtered.filter((p) => p.temporary).length, notPrepared: byBranch.filter((b) => b.weekStatus !== 'PUBLISHED' && b.headcount > 0).length } };
  }

  /** Puantaj: planlanan, gerçekleşen, geç kalma, erken çıkış, devamsızlık, izin. Bordro hareketi ve yasal fazla mesai hesabı YOK. */
  async timesheetReport(tx: Tx, from: string, to: string, employeeIds: string[]) {
    if (!employeeIds.length) return { from, to, rows: [], details: [] };
    const shifts = await tx.workShift.findMany({ where: { employeeId: { in: employeeIds }, workDate: { gte: dateOf(from), lte: dateOf(to) } } });
    const recs = await tx.workRecord.findMany({ where: { employeeId: { in: employeeIds }, workDate: { gte: dateOf(from), lte: dateOf(to) } } });
    const emps = await tx.employee.findMany({ where: { id: { in: employeeIds } }, select: { id: true, fullName: true, weeklyTargetMinutes: true, branchId: true } });
    const input = [
      ...shifts.map((s) => {
        const r = recs.find((x) => x.shiftId === s.id);
        return { employeeId: s.employeeId, leaveKind: s.kind !== 'WORK', planned: s.kind === 'WORK' ? { startsAt: fromTs(s.startsAt), endsAt: fromTs(s.endsAt), breakMinutes: s.breakMinutes } : null, actual: r ? { status: r.status as core.WorkStatus, start: fromTs(r.actualStart), end: fromTs(r.actualEnd), breakMinutes: r.breakMinutes } : null };
      }),
      ...recs.filter((r) => !r.shiftId).map((r) => ({ employeeId: r.employeeId, leaveKind: false, planned: null, actual: { status: r.status as core.WorkStatus, start: fromTs(r.actualStart), end: fromTs(r.actualEnd), breakMinutes: r.breakMinutes } })),
    ];
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    const rows = core.timesheet(input, Object.fromEntries(emps.map((e) => [e.id, e.weeklyTargetMinutes])), days / 7);
    const name = new Map(emps.map((e) => [e.id, e.fullName]));
    const pendingCheck = recs.filter((r) => !r.centerCheckedAt).length;
    return { from, to, weeks: Math.round((days / 7) * 10) / 10, pendingCheck, rows: rows.map((r) => ({ ...r, name: name.get(r.employeeId) ?? '—' })).sort((a, b) => a.name.localeCompare(b.name, 'tr')) };
  }
}
