import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthContext, isBranchManager } from '../auth/context';
import { branchPostingCtx } from '../branchops/common';
import { createGoodsReceipt, receiptBranchOf } from '../receipts/receipts.controller';
import { MobileService } from './mobile.service';

/**
 * Ara paket 09.27–09.29: sorumluluk şablonları ve kişinin sorumlulukları, zimmet adı listesi, günlük görevler ve
 * beklenen teslimatın mevcut mal kabulü akışına bağlanması.
 *
 * - Sorumluluk alan bilgisidir, yetki VERMEZ (finans, kullanıcı yönetimi, stok yetkisi ayrıdır).
 * - Zimmet yalnız isim listesidir: adet, maliyet, seri no, durum, imza veya iade takibi yok.
 * - Görev kuralı aynı gün için bir kez üretilir; izinli kişiye atanmış görev sessizce başkasına taşınmaz.
 * - Teslimata bağlı görev yalnız teslim kaydı gerçekten kaydedilince tamamlanır; teslim kabulü tek mal kabulü üretir.
 */
@Injectable()
export class StaffWorkService {
  constructor(private readonly mobile: MobileService) {}

  // ------------------------------------------------------------ sorumluluk ve zimmet (09.27)

  async templates(tx: Tx, f: { jobRoleId?: string; branchId?: string } = {}) {
    const rows = await tx.responsibilityTemplate.findMany({ where: { active: true, ...(f.jobRoleId ? { jobRoleId: f.jobRoleId } : {}), ...(f.branchId ? { OR: [{ branchId: null }, { branchId: f.branchId }] } : {}) }, orderBy: [{ name: 'asc' }] });
    return rows.map((r) => ({ id: r.id, jobRoleId: r.jobRoleId, branchId: r.branchId, name: r.name, kind: r.kind as core.ResponsibilityKind, kindLabel: core.RESPONSIBILITY_KIND_LABEL[r.kind as core.ResponsibilityKind] }));
  }

  async saveTemplate(tx: Tx, ctx: AuthContext, d: { id?: string; jobRoleId?: string | null; branchId?: string | null; name: string; kind: core.ResponsibilityKind; active?: boolean }) {
    if (d.jobRoleId && !(await tx.jobRole.findUnique({ where: { id: d.jobRoleId } }))) throw new DomainError('Görev tanımını listeden seçin', 'INVALID_REFERENCE');
    if (d.branchId && !(await tx.branch.findUnique({ where: { id: d.branchId } }))) throw new DomainError('Şubeyi listeden seçin', 'INVALID_REFERENCE');
    const data = { jobRoleId: d.jobRoleId ?? null, branchId: d.branchId ?? null, name: d.name, kind: d.kind, active: d.active ?? true };
    try {
      const r = d.id ? await tx.responsibilityTemplate.update({ where: { id: d.id }, data }) : await tx.responsibilityTemplate.create({ data: { tenantId: ctx.tenantId, ...data, createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: d.id ? 'responsibility_template.update' : 'responsibility_template.create', entity: 'responsibility_template', entityId: r.id, data: { name: d.name, kind: d.kind } } });
      return { id: r.id };
    } catch (e) {
      if (e instanceof Error && /rt_unique|23505|Unique/.test(e.message)) throw new DomainError('Bu görev tanımında aynı adlı sorumluluk var', 'DUPLICATE', 409);
      throw e;
    }
  }

  /** Kişinin sorumlulukları, zimmet adları ve merkeze gösterilen eksik yetki notları */
  async responsibilitiesOf(tx: Tx, e: { id: string; branchId: string | null; userId: string | null; jobRoleId: string | null }) {
    const rows = await tx.employeeResponsibility.findMany({ where: { employeeId: e.id, endedAt: null }, orderBy: { createdAt: 'asc' } });
    const custody = await tx.custodyItem.findMany({ where: { employeeId: e.id }, orderBy: [{ createdAt: 'asc' }] });
    const branches = new Map((await tx.branch.findMany({ where: { id: { in: rows.map((r) => r.branchId) } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    const missing: string[] = [];
    const kinds = new Set(rows.map((r) => r.kind as core.ResponsibilityKind));
    if (kinds.has('GOODS_RECEIPT')) {
      const u = e.userId ? await tx.user.findUnique({ where: { id: e.userId }, select: { role: true, status: true } }) : null;
      if (!u || u.status !== 'ACTIVE' || u.role !== 'BRANCH_STAFF') missing.push('Mal kabulü sorumluluğu var ama etkin şube personeli hesabı yok; teslimatları göremez.');
    }
    if (kinds.has('CASH')) missing.push(core.RESPONSIBILITY_NEEDS.CASH!);
    return {
      responsibilities: rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, kindLabel: core.RESPONSIBILITY_KIND_LABEL[r.kind as core.ResponsibilityKind], branchId: r.branchId, branchName: branches.get(r.branchId) ?? '—', fromTemplate: !!r.templateId })),
      custody: custody.map((c) => ({ id: c.id, name: c.name })),
      missingRights: missing,
    };
  }

  async suggestionsFor(tx: Tx, e: { jobRoleId: string | null; branchId: string | null }) {
    if (!e.jobRoleId) return [];
    const role = await tx.jobRole.findUnique({ where: { id: e.jobRoleId }, select: { name: true } });
    const tpl = await this.templates(tx, { jobRoleId: e.jobRoleId, branchId: e.branchId ?? undefined });
    if (tpl.length) return tpl.map((t) => ({ templateId: t.id, name: t.name, kind: t.kind, kindLabel: t.kindLabel, source: 'Şablon' }));
    return core.suggestResponsibilities(role?.name ?? '').map((s) => ({ templateId: null, name: s.name, kind: s.kind, kindLabel: core.RESPONSIBILITY_KIND_LABEL[s.kind], source: 'Öneri' }));
  }

  async addResponsibility(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null }, d: { name: string; kind: core.ResponsibilityKind; templateId?: string | null }) {
    if (!e.branchId) throw new DomainError('Personelin şubesi yok', 'NO_BRANCH');
    if (d.templateId && !(await tx.responsibilityTemplate.findFirst({ where: { id: d.templateId, active: true } }))) throw new DomainError('Şablon bulunamadı', 'INVALID_REFERENCE');
    try {
      const r = await tx.employeeResponsibility.create({ data: { tenantId: ctx.tenantId, employeeId: e.id, branchId: e.branchId, templateId: d.templateId ?? null, name: d.name, kind: d.kind, createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'responsibility.add', entity: 'employee', entityId: e.id, data: { name: d.name, kind: d.kind } } });
      return { id: r.id };
    } catch (err) {
      if (err instanceof Error && /er_live_once|23505|Unique/.test(err.message)) throw new DomainError('Bu sorumluluk zaten atanmış', 'DUPLICATE', 409);
      throw err;
    }
  }

  async endResponsibility(tx: Tx, ctx: AuthContext, employeeId: string, id: string) {
    const r = await tx.employeeResponsibility.findUnique({ where: { id } });
    if (!r || r.employeeId !== employeeId || r.endedAt) throw new NotFoundException({ message: 'Sorumluluk bulunamadı', code: 'NOT_FOUND' });
    await tx.employeeResponsibility.update({ where: { id }, data: { endedAt: new Date(), endedById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'responsibility.end', entity: 'employee', entityId: employeeId, data: { name: r.name } } });
    return { ok: true };
  }

  async addCustody(tx: Tx, ctx: AuthContext, employeeId: string, name: string) {
    const n = core.cleanName(name);
    if (!n) throw new DomainError('Zimmet adını yazın (en çok 80 karakter)', 'NAME_REQUIRED');
    const r = await tx.custodyItem.create({ data: { tenantId: ctx.tenantId, employeeId, name: n, createdById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'custody.add', entity: 'employee', entityId: employeeId, data: { name: n } } });
    return { id: r.id, name: n };
  }

  async renameCustody(tx: Tx, ctx: AuthContext, employeeId: string, id: string, name: string) {
    const n = core.cleanName(name);
    if (!n) throw new DomainError('Zimmet adını yazın (en çok 80 karakter)', 'NAME_REQUIRED');
    const c = await tx.custodyItem.findUnique({ where: { id } });
    if (!c || c.employeeId !== employeeId) throw new NotFoundException({ message: 'Zimmet bulunamadı', code: 'NOT_FOUND' });
    await tx.custodyItem.update({ where: { id }, data: { name: n } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'custody.rename', entity: 'employee', entityId: employeeId, data: { from: c.name, to: n } } });
    return { id, name: n };
  }

  async removeCustody(tx: Tx, ctx: AuthContext, employeeId: string, id: string) {
    const c = await tx.custodyItem.findUnique({ where: { id } });
    if (!c || c.employeeId !== employeeId) throw new NotFoundException({ message: 'Zimmet bulunamadı', code: 'NOT_FOUND' });
    await tx.custodyItem.delete({ where: { id } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'custody.remove', entity: 'employee', entityId: employeeId, data: { name: c.name } } });
    return { ok: true };
  }

  // ------------------------------------------------------------ günlük görevler (09.28)

  async tasksEnabled(tx: Tx, branchId: string | null | undefined) {
    const s = await this.mobile.setting(tx, branchId);
    return !!s?.tasksEnabled;
  }

  /** O günün görevlerini kurallardan üretir; aynı kural aynı gün bir kez (benzersiz dizin + ON CONFLICT DO NOTHING) */
  async ensure(tx: Tx, tenantId: string, branchId: string, date: string) {
    const rules = await tx.staffTaskRule.findMany({ where: { branchId, active: true } });
    const due = core.rulesDue(rules.map((r) => ({ id: r.id, employeeId: r.employeeId, title: r.title, date: fmtDate(r.date), weekdays: r.weekdays, startsOn: fmtDate(r.startsOn)!, endsOn: fmtDate(r.endsOn), active: r.active })), date);
    if (!due.length) return 0;
    const res = await tx.staffTask.createMany({ data: due.map((r) => ({ tenantId, branchId, employeeId: r.employeeId, ruleId: r.id, responsibilityId: rules.find((x) => x.id === r.id)!.responsibilityId, date: dateOf(date), title: r.title })), skipDuplicates: true });
    return res.count;
  }

  /** Tekrarlı = haftanın günlerine bağlı kuraldan gelen görev (tek seferlik kural tekrarlı sayılmaz) */
  private async weeklyRules(tx: Tx, ruleIds: (string | null)[]) {
    const ids = [...new Set(ruleIds.filter(Boolean) as string[])];
    if (!ids.length) return new Set<string>();
    return new Set((await tx.staffTaskRule.findMany({ where: { id: { in: ids } }, select: { id: true, weekdays: true } })).filter((r) => r.weekdays.length > 0).map((r) => r.id));
  }

  private taskView(t: { id: string; title: string; status: string; note: string | null; date: Date; employeeId: string | null; linkType: string | null; linkId: string | null; ruleId: string | null; doneAt: Date | null }, names: Map<string, string>, weekly: Set<string>) {
    return { id: t.id, title: t.title, status: t.status, date: fmtDate(t.date)!, note: t.note, employeeId: t.employeeId, employeeName: t.employeeId ? (names.get(t.employeeId) ?? '—') : null, linked: t.linkType === 'DELIVERY' ? { type: 'DELIVERY', id: t.linkId } : null, recurring: !!t.ruleId && weekly.has(t.ruleId), doneAt: t.doneAt?.toISOString() ?? null };
  }

  /** Personelin bugünkü işleri (yalnız kendi görevleri) */
  async myTasks(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null; fullName: string }) {
    const today = core.todayInTz(this.mobile.tz());
    if (!e.branchId || !(await this.tasksEnabled(tx, e.branchId))) return { enabled: false, today, tasks: [], progress: { done: 0, total: 0, problem: 0 } };
    await this.ensure(tx, ctx.tenantId, e.branchId, today);
    const rows = await tx.staffTask.findMany({ where: { employeeId: e.id, date: dateOf(today), status: { not: 'CANCELLED' } }, orderBy: [{ createdAt: 'asc' }] });
    const names = new Map([[e.id, e.fullName]]);
    const weekly = await this.weeklyRules(tx, rows.map((t) => t.ruleId));
    return { enabled: true, today, tasks: rows.map((t) => this.taskView(t, names, weekly)), progress: core.taskProgress(rows) };
  }

  /** Tamamla / Sorun bildir. Bağlı görev elle tamamlanmaz (kaynak adım kaydedilince kendiliğinden tamamlanır). */
  async markTask(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null; fullName: string }, id: string, status: 'DONE' | 'PROBLEM', note: string | null) {
    const t = await tx.staffTask.findUnique({ where: { id } });
    const today = core.todayInTz(this.mobile.tz());
    if (!t || t.employeeId !== e.id) throw new NotFoundException({ message: 'Görev bulunamadı', code: 'NOT_FOUND' });
    if (t.status === 'CANCELLED') throw new DomainError('Görev iptal edildi', 'TASK_CANCELLED', 409);
    if (fmtDate(t.date)! > today) throw new DomainError('Gelecek günün görevi bugün tamamlanmaz', 'FUTURE_TASK');
    if (status === 'DONE' && t.linkType) throw new DomainError('Bu görev teslimat kaydıyla tamamlanır. "Teslimatı aç" ile miktarları girin.', 'LINKED_TASK', 409);
    if (status === 'PROBLEM' && !note) throw new DomainError('Sorunu kısaca yazın', 'NOTE_REQUIRED');
    if (t.status === status) return { ok: true, repeat: true };
    await tx.staffTask.update({ where: { id }, data: { status, note, doneAt: status === 'DONE' ? new Date() : null, doneById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: status === 'DONE' ? 'staff_task.done' : 'staff_task.problem', entity: 'staff_task', entityId: id } });
    if (status === 'PROBLEM') await this.mobile.notifyManagers(tx, ctx.tenantId, t.branchId, `task-problem:${id}`, `${e.fullName}: "${t.title}" için sorun bildirdi`, 'Şube › Görevler bölümünde görün.', '/sube?b=gorevler', ctx.userId);
    return { ok: true };
  }

  /**
   * Yönetici görev panosu: önce sorunlu, geciken ve sahipsiz görevler; izinli veya o gün vardiyası olmayan kişiye
   * atanmış görevler işaretlenir (otomatik taşınmaz).
   */
  async board(tx: Tx, ctx: AuthContext, branchId: string, date: string) {
    await this.ensure(tx, ctx.tenantId, branchId, date);
    const from = core.addDaysIso(date, -7);
    const rows = await tx.staffTask.findMany({ where: { branchId, OR: [{ date: dateOf(date) }, { date: { gte: dateOf(from), lt: dateOf(date) }, status: { in: ['OPEN', 'PROBLEM'] } }] }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] });
    const empIds = [...new Set(rows.map((r) => r.employeeId).filter(Boolean) as string[])];
    const emps = await tx.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, fullName: true, active: true } });
    const names = new Map(emps.map((x) => [x.id, x.fullName]));
    const shifts = await tx.workShift.findMany({ where: { employeeId: { in: empIds }, workDate: dateOf(date) }, select: { employeeId: true, kind: true } });
    const rules = await tx.staffTaskRule.findMany({ where: { branchId, active: true }, orderBy: { createdAt: 'asc' } });
    const ruleNames = new Map((await tx.employee.findMany({ where: { id: { in: rules.map((r) => r.employeeId).filter(Boolean) as string[] } }, select: { id: true, fullName: true } })).map((x) => [x.id, x.fullName]));
    const weekly = await this.weeklyRules(tx, rows.map((t) => t.ruleId));
    const view = rows.map((t) => {
      const s = t.employeeId ? shifts.filter((x) => x.employeeId === t.employeeId) : [];
      const st = t.employeeId ? core.dayState(s, false) : null;
      const emp = emps.find((x) => x.id === t.employeeId);
      return {
        ...this.taskView(t, names, weekly),
        late: fmtDate(t.date)! < date && t.status === 'OPEN',
        ownerless: !t.employeeId || (emp ? !emp.active : false),
        assigneeState: st && fmtDate(t.date) === date && (t.status === 'OPEN' || t.status === 'PROBLEM') ? (st === 'LEAVE' || st === 'OFF' || st === 'UNPLANNED' ? core.DAY_STATE_LABEL[st] : null) : null,
      };
    });
    const attention = view.filter((t) => t.status === 'PROBLEM' || t.late || t.ownerless || t.assigneeState);
    return {
      date,
      attention,
      today: view.filter((t) => t.date === date && t.status !== 'CANCELLED'),
      progress: core.taskProgress(view.filter((t) => t.date === date)),
      rules: rules.map((r) => ({ id: r.id, title: r.title, employeeId: r.employeeId, employeeName: r.employeeId ? (ruleNames.get(r.employeeId) ?? '—') : null, date: fmtDate(r.date), weekdays: r.weekdays })),
    };
  }

  async addRule(tx: Tx, ctx: AuthContext, branchId: string, d: { title: string; employeeId?: string | null; date?: string | null; weekdays?: number[]; responsibilityId?: string | null }, today: string) {
    if (d.employeeId) {
      const e = await tx.employee.findUnique({ where: { id: d.employeeId }, select: { branchId: true, active: true } });
      if (!e?.active || e.branchId !== branchId) throw new ForbiddenException({ message: 'Görev yalnız kendi şubenizin personeline atanır', code: 'NOT_TEAM_MEMBER' });
    }
    const weekdays = [...new Set(d.weekdays ?? [])].sort();
    if (!d.date && !weekdays.length) throw new DomainError('Tarih veya haftanın günlerini seçin', 'TASK_WHEN');
    if (d.date && weekdays.length) throw new DomainError('Tek seferlik görevde gün seçilmez', 'TASK_WHEN');
    if (d.date && d.date < today) throw new DomainError('Geçmiş güne görev eklenmez', 'PAST_DATE');
    const r = await tx.staffTaskRule.create({ data: { tenantId: ctx.tenantId, branchId, employeeId: d.employeeId ?? null, responsibilityId: d.responsibilityId ?? null, title: d.title, date: d.date ? dateOf(d.date) : null, weekdays, startsOn: dateOf(d.date ?? today), createdById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'staff_task_rule.create', entity: 'staff_task_rule', entityId: r.id, data: { branchId, weekdays, date: d.date ?? null } } });
    await this.ensure(tx, ctx.tenantId, branchId, today);
    return { id: r.id };
  }

  async stopRule(tx: Tx, ctx: AuthContext, branchId: string, id: string, today: string) {
    const r = await tx.staffTaskRule.findUnique({ where: { id } });
    if (!r || r.branchId !== branchId || !r.active) throw new NotFoundException({ message: 'Görev kuralı bulunamadı', code: 'NOT_FOUND' });
    await tx.staffTaskRule.update({ where: { id }, data: { active: false, endsOn: dateOf(today) } });
    const c = await tx.staffTask.updateMany({ where: { ruleId: id, status: 'OPEN', date: { gte: dateOf(today) } }, data: { status: 'CANCELLED' } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'staff_task_rule.stop', entity: 'staff_task_rule', entityId: id, data: { cancelled: c.count } } });
    return { ok: true, cancelled: c.count };
  }

  async reassign(tx: Tx, ctx: AuthContext, branchId: string, id: string, employeeId: string | null) {
    const t = await tx.staffTask.findUnique({ where: { id } });
    if (!t || t.branchId !== branchId) throw new NotFoundException({ message: 'Görev bulunamadı', code: 'NOT_FOUND' });
    if (t.status === 'DONE' || t.status === 'CANCELLED') throw new DomainError('Tamamlanan veya iptal edilen görev yeniden atanmaz', 'TASK_STATE', 409);
    if (employeeId) {
      const e = await tx.employee.findUnique({ where: { id: employeeId }, select: { branchId: true, active: true } });
      if (!e?.active || e.branchId !== branchId) throw new ForbiddenException({ message: 'Görev yalnız kendi şubenizin personeline atanır', code: 'NOT_TEAM_MEMBER' });
    }
    await tx.staffTask.update({ where: { id }, data: { employeeId, status: t.status === 'PROBLEM' ? 'OPEN' : t.status } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'staff_task.reassign', entity: 'staff_task', entityId: id, data: { from: t.employeeId, to: employeeId } } });
    return { ok: true };
  }

  // ------------------------------------------------------------ beklenen teslimat (09.29)

  async createDelivery(tx: Tx, ctx: AuthContext, d: { businessId: string; branchId: string; warehouseId?: string | null; counterpartyId: string; waybillNo: string; waybillDate: string; expectedDate: string; lines: { name: string; unit?: string | null; quantity: string; itemId?: string | null }[] }) {
    if (!(await receiptBranchOf(tx, d.branchId, d.businessId, d.expectedDate))) throw new DomainError('Şube teslim tarihinde bu işletmeye bağlı değil', 'BRANCH_BUSINESS');
    const cp = await tx.counterparty.findUnique({ where: { id: d.counterpartyId } });
    if (!cp || !cp.active || cp.kind === 'CUSTOMER') throw new DomainError('Tedarikçi (cari) bulunamadı', 'INVALID_REFERENCE');
    if (d.warehouseId) {
      const w = await tx.warehouse.findUnique({ where: { id: d.warehouseId } });
      if (!w || w.businessId !== d.businessId || (w.branchId && w.branchId !== d.branchId)) throw new DomainError('Depo bu şubeye ait değil', 'INVALID_REFERENCE');
    }
    if (await tx.expectedDelivery.findFirst({ where: { businessId: d.businessId, counterpartyId: d.counterpartyId, status: { not: 'CANCELLED' }, waybillNo: { equals: d.waybillNo, mode: 'insensitive' } } })) throw new DomainError('Bu irsaliye için beklenen teslimat zaten var', 'DUPLICATE_WAYBILL', 409);
    const r = await tx.expectedDelivery.create({ data: { tenantId: ctx.tenantId, businessId: d.businessId, branchId: d.branchId, warehouseId: d.warehouseId ?? null, counterpartyId: d.counterpartyId, waybillNo: d.waybillNo, waybillDate: dateOf(d.waybillDate), expectedDate: dateOf(d.expectedDate), createdById: ctx.userId } });
    await tx.expectedDeliveryLine.createMany({ data: d.lines.map((l, i) => ({ tenantId: ctx.tenantId, deliveryId: r.id, lineNo: i + 1, itemId: l.itemId ?? null, name: l.name, unit: l.unit ?? null, expectedQty: l.quantity })) });
    // Görev: şube görevleri açıksa mal kabulü sorumlusuna (birden çoksa ilk atanana; yoksa sahipsiz → yöneticiye görünür)
    let taskId: string | null = null;
    if (await this.tasksEnabled(tx, d.branchId)) {
      const resp = await tx.employeeResponsibility.findFirst({ where: { branchId: d.branchId, kind: 'GOODS_RECEIPT', endedAt: null }, orderBy: { createdAt: 'asc' } });
      const t = await tx.staffTask.create({ data: { tenantId: ctx.tenantId, branchId: d.branchId, employeeId: resp?.employeeId ?? null, responsibilityId: resp?.id ?? null, date: dateOf(d.expectedDate), title: `${cp.name} teslimatını teslim al (${d.waybillNo})`, linkType: 'DELIVERY', linkId: r.id, createdById: ctx.userId } });
      taskId = t.id;
    }
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expected_delivery.create', entity: 'expected_delivery', entityId: r.id, data: { branchId: d.branchId, lines: d.lines.length, taskId } } });
    return { id: r.id, taskId };
  }

  async cancelDelivery(tx: Tx, ctx: AuthContext, id: string) {
    const d = await tx.expectedDelivery.findUnique({ where: { id } });
    if (!d) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
    if (d.status === 'RECEIVED') throw new DomainError('Teslim alınan teslimat iptal edilmez; mal kabulünü iptal edin', 'DELIVERY_RECEIVED', 409);
    if (d.status === 'CANCELLED') return { ok: true, already: true };
    await tx.expectedDelivery.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    await tx.staffTask.updateMany({ where: { linkType: 'DELIVERY', linkId: id, status: { not: 'DONE' } }, data: { status: 'CANCELLED' } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expected_delivery.cancel', entity: 'expected_delivery', entityId: id } });
    return { ok: true };
  }

  /** Teslimatı görebilir mi: şubenin mal kabulü sorumlusu veya o şubenin yöneticisi (başka şube hiçbir zaman) */
  async canReceive(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null }, branchId: string) {
    if (isBranchManager(ctx) && ctx.scope.branchIds.includes(branchId) && e.branchId === branchId) return true;
    return (await tx.employeeResponsibility.count({ where: { employeeId: e.id, branchId, kind: 'GOODS_RECEIPT', endedAt: null } })) > 0;
  }

  async myDeliveries(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null }) {
    if (!e.branchId || !(await this.canReceive(tx, ctx, e, e.branchId))) return { allowed: false, deliveries: [] };
    const rows = await tx.expectedDelivery.findMany({ where: { branchId: e.branchId, status: 'EXPECTED' }, orderBy: [{ expectedDate: 'asc' }] });
    const cps = new Map((await tx.counterparty.findMany({ where: { id: { in: rows.map((r) => r.counterpartyId) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    const counts = await tx.expectedDeliveryLine.groupBy({ by: ['deliveryId'], where: { deliveryId: { in: rows.map((r) => r.id) } }, _count: { _all: true } });
    return { allowed: true, deliveries: rows.map((r) => ({ id: r.id, supplier: cps.get(r.counterpartyId) ?? '—', waybillNo: r.waybillNo, expectedDate: fmtDate(r.expectedDate), lines: counts.find((c) => c.deliveryId === r.id)?._count._all ?? 0 })) };
  }

  private async deliveryFor(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null }, id: string) {
    const d = await tx.expectedDelivery.findUnique({ where: { id } });
    // Başka şubenin teslimatı: yok gibi davran (varlığı ifşa edilmez)
    if (!d || d.branchId !== e.branchId || !(await this.canReceive(tx, ctx, e, d.branchId))) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
    return d;
  }

  async deliveryDetail(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null }, id: string) {
    const d = await this.deliveryFor(tx, ctx, e, id);
    const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId: id }, orderBy: { lineNo: 'asc' } });
    const cp = await tx.counterparty.findUnique({ where: { id: d.counterpartyId }, select: { name: true } });
    // Fiyat ayrı yetkidir: bu yanıtta fiyat yoktur
    return { id: d.id, status: d.status, supplier: cp?.name ?? '—', waybillNo: d.waybillNo, waybillDate: fmtDate(d.waybillDate), expectedDate: fmtDate(d.expectedDate), lines: lines.map((l) => ({ id: l.id, name: l.name, unit: l.unit, expected: l.expectedQty.toFixed(3), received: l.receivedQty?.toFixed(3) ?? null })) };
  }

  /**
   * Teslim al: kabul edilen miktarlarla mevcut mal kabulü akışı BİR KEZ çalışır (satır kilidi + durum kontrolü;
   * tekrar gönderim aynı sonucu döndürür). Eksik/fazla incelemeye düşer. Cari borç, gider, ödeme veya ikinci irsaliye yok.
   */
  async receive(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null; fullName: string }, id: string, d: { lines: { lineId: string; quantity: string }[]; note?: string | null }) {
    await this.deliveryFor(tx, ctx, e, id);
    await tx.$queryRaw`SELECT id FROM expected_delivery WHERE id = ${id}::uuid FOR UPDATE`;
    const del = await tx.expectedDelivery.findUniqueOrThrow({ where: { id } });
    if (del.status === 'RECEIVED') return { ok: true, repeat: true, receiptId: del.receiptId };
    if (del.status === 'CANCELLED') throw new DomainError('Teslimat iptal edildi', 'DELIVERY_CANCELLED', 409);
    const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId: id }, orderBy: { lineNo: 'asc' } });
    const got = new Map(d.lines.map((l) => [l.lineId, l.quantity]));
    if (d.lines.some((l) => !lines.some((x) => x.id === l.lineId))) throw new DomainError('Satır bu teslimata ait değil', 'INVALID_REFERENCE');
    if (lines.some((l) => !got.has(l.id))) throw new DomainError('Her satır için gelen miktarı girin (gelmeyen için 0)', 'LINES_REQUIRED');
    const accepted = lines.map((l) => ({ l, q: core.money(got.get(l.id)!) }));
    if (accepted.every((x) => x.q.isZero())) throw new DomainError('Hiç ürün gelmediyse görevde "Sorun bildir"i kullanın', 'NOTHING_RECEIVED');
    for (const x of accepted) if (x.q.gt(x.l.expectedQty.mul(10))) throw new DomainError(`${x.l.name}: miktar beklenenin çok üzerinde, kontrol edin`, 'QTY_UNLIKELY');
    const b = await tx.branch.findUnique({ where: { id: del.branchId }, select: { name: true } });
    const today = core.todayInTz(this.mobile.tz());
    const receipt = await createGoodsReceipt(
      tx,
      branchPostingCtx(ctx, { branchId: del.branchId }),
      { businessId: del.businessId, branchId: del.branchId, warehouseId: del.warehouseId, counterpartyId: del.counterpartyId, waybillNo: del.waybillNo, waybillDate: fmtDate(del.waybillDate)!, receivedDate: today, note: d.note ?? undefined, lines: accepted.filter((x) => x.q.gt(0)).map((x) => ({ name: x.l.name, unit: x.l.unit, quantity: x.q.toFixed(3), itemId: x.l.itemId ?? undefined })) },
      'MANUAL',
      null,
    );
    for (const x of accepted) await tx.expectedDeliveryLine.update({ where: { id: x.l.id }, data: { receivedQty: x.q.toFixed(3) } });
    await tx.expectedDelivery.update({ where: { id }, data: { status: 'RECEIVED', receiptId: receipt.id, receivedAt: new Date(), receivedById: ctx.userId } });
    const diff = core.deliveryDiff(accepted.map((x) => ({ name: x.l.name, expected: Number(x.l.expectedQty), received: Number(x.q) })));
    if (diff.length) {
      const text = diff.map((x) => `${x.name} ${x.diff < 0 ? `${-x.diff} eksik` : `${x.diff} fazla`}`).join(', ');
      await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: del.businessId, branchId: del.branchId, kind: 'DELIVERY_DIFF', title: `${b?.name ?? 'Şube'}: ${del.waybillNo} teslimatında fark (${text})`.slice(0, 300), refType: 'expected_delivery', refId: id } });
    }
    await tx.staffTask.updateMany({ where: { linkType: 'DELIVERY', linkId: id, status: { in: ['OPEN', 'PROBLEM'] } }, data: { status: 'DONE', doneAt: new Date(), doneById: ctx.userId, note: diff.length ? 'Teslimatta fark var; incelemeye gönderildi' : null } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expected_delivery.receive', entity: 'expected_delivery', entityId: id, data: { receiptId: receipt.id, differences: diff.length } } });
    return { ok: true, repeat: false, receiptId: receipt.id, differences: diff };
  }
}
