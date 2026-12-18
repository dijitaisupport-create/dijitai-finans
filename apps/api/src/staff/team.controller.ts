import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, hasPermission, inScope, isBranchManager } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { branchCtx, businessOfBranch } from '../branchops/common';
import { TeamService } from './team.service';
import { StaffWorkService } from '../mobile/staff-work.service';
import { MobileService } from '../mobile/mobile.service';

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Saat SS:DD biçiminde olmalı');
const group = z.enum(['MORNING', 'MID', 'EVENING', 'NIGHT', 'CUSTOM']);
const respKind = z.enum(['GOODS_RECEIPT', 'STOCK_COUNT', 'WASTE', 'CASH', 'CLEANING', 'GENERAL', 'OPENING', 'CLOSING', 'BAR', 'STORAGE', 'FLOOR', 'SHIFT_LEAD']);
const LeaveDto = z.object({ kind: z.enum(['ANNUAL_LEAVE', 'OTHER_LEAVE', 'SICK_LEAVE']), from: isoDate, to: isoDate, note: z.string().trim().max(300).nullable().optional() }).strict();
const DecideDto = z.object({ approve: z.boolean(), note: z.string().trim().max(300).nullable().optional() }).strict();
const AssignRespDto = z
  .object({
    employeeId: uuid,
    templateId: uuid.nullable().optional(),
    name: z.string().trim().min(2, 'Sorumluluk adı en az 2 karakter').max(80).optional(),
    kind: respKind.optional(),
    /** Boş = kalıcı; dolu = yalnız o gün */
    forDate: isoDate.nullable().optional(),
    shiftGroup: group.nullable().optional(),
  })
  .strict()
  .refine((d) => !!d.templateId || (!!d.name && !!d.kind), { message: 'Listeden bir sorumluluk seçin', path: ['templateId'] });
const ShortageDto = z
  .object({ date: isoDate, departmentId: uuid.nullable().optional(), jobRoleId: uuid.nullable().optional(), count: z.number().int().min(1, 'En az 1 kişi').max(20, 'En çok 20 kişi'), start: hm.nullable().optional(), end: hm.nullable().optional(), note: z.string().trim().max(300).nullable().optional() })
  .strict();
const DepartmentDto = z.object({ name: z.string().trim().min(2, 'Departman adı en az 2 karakter').max(60), sortOrder: z.number().int().min(0).max(9999).optional(), active: z.boolean().optional() }).strict();

const nowLocalOf = (local: { date: string; minute: number }) => `${local.date}T${String(Math.floor(local.minute / 60)).padStart(2, '0')}:${String(local.minute % 60).padStart(2, '0')}:00`;

/**
 * Paket 09.32 şube tarafı: Ekip merkezi. Yalnız şube yöneticisi, yalnız oturum şubesi; kart oturumunda ek doğrulama
 * gerekir. Görev dağılımı ve sorumluluk ataması yapılır, sistem erişim yetkisi DEĞİŞTİRİLMEZ (unvan/sorumluluk yetki vermez).
 */
@Controller('sube/ekip-merkezi')
@Roles('BRANCH_STAFF')
export class TeamBranchController {
  constructor(
    private readonly db: PrismaService,
    private readonly team: TeamService,
    private readonly work: StaffWorkService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async mgr(tx: Tx, ctx: AuthContext) {
    if (!isBranchManager(ctx)) throw new ForbiddenException({ message: 'Bu bölüm şube yöneticisi içindir', code: 'BRANCH_MANAGER_REQUIRED' });
    if (ctx.via === 'CARD') throw new ForbiddenException({ message: 'Yönetici işlemleri için ek doğrulama gerekir', code: 'STEP_UP_REQUIRED' });
    return branchCtx(tx, ctx, this.config.APP_TIMEZONE);
  }

  @Get()
  overview(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ tarih: isoDate.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const date = f.tarih ?? b.today;
      return { branchName: b.branchName, ...(await this.team.overview(tx, b.branchId, date, b.today, nowLocalOf(b.local))) };
    });
  }

  @Get('hafta')
  week(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ tarih: isoDate.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.team.weekGroups(tx, b.branchId, core.weekStartOf(f.tarih ?? b.today));
    });
  }

  @Get('kisi/:id')
  person(@Auth() ctx: AuthContext, @Param('id') id: string, @Query() q: Record<string, string>) {
    uuid.parse(id);
    const f = z.object({ tarih: isoDate.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.team.person(tx, b.branchId, id, f.tarih ?? b.today);
    });
  }

  @Get('departmanlar')
  departments(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      await this.mgr(tx, ctx);
      return { items: (await tx.department.findMany({ where: { active: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, active: true } })) };
    });
  }

  // ------------------------------------------------------------ sorumluluk dağılımı

  @Get('sorumluluklar')
  responsibilities(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ tarih: isoDate.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const date = f.tarih ?? b.today;
      const r = await this.team.dayResponsibilities(tx, b.branchId, date);
      const people = await tx.employee.findMany({ where: { branchId: b.branchId, active: true }, select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } });
      return { date, ...r, people: people.map((p) => ({ id: p.id, name: p.fullName })) };
    });
  }

  @Post('sorumluluklar')
  @HttpCode(201)
  assign(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = AssignRespDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const e = await tx.employee.findUnique({ where: { id: d.employeeId } });
      if (!e || !e.active) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
      // Kalıcı sorumluluk yalnız kendi personeline; geçici (günlük) sorumluluk o gün şubede çalışan misafire de verilebilir
      if (e.branchId !== b.branchId) {
        if (!d.forDate) throw new ForbiddenException({ message: 'Başka şubenin personeline yalnız günlük sorumluluk verilebilir', code: 'NOT_TEAM_MEMBER' });
        const visits = await tx.workShift.count({ where: { employeeId: e.id, branchId: b.branchId, kind: 'WORK', workDate: new Date(`${d.forDate}T00:00:00Z`) } });
        if (!visits) throw new ForbiddenException({ message: 'Bu kişi o gün şubenizde çalışmıyor', code: 'NOT_TEAM_MEMBER' });
      }
      if (d.forDate && d.forDate < b.today) throw new DomainError('Geçmiş güne sorumluluk verilemez', 'PAST_DATE');
      let name = d.name ?? '';
      let kind = d.kind ?? 'GENERAL';
      if (d.templateId) {
        const t = (await this.work.templates(tx, { branchId: b.branchId })).find((x) => x.id === d.templateId);
        if (!t) throw new DomainError('Sorumluluğu listeden seçin', 'INVALID_REFERENCE');
        name = t.name;
        kind = t.kind;
      }
      return this.work.addResponsibility(tx, ctx, { id: e.id, branchId: e.branchId }, { name, kind, templateId: d.templateId ?? null, forDate: d.forDate ?? null, shiftGroup: d.shiftGroup ?? null, branchId: b.branchId });
    });
  }

  @Delete('sorumluluklar/:id')
  endResponsibility(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const r = await tx.employeeResponsibility.findUnique({ where: { id } });
      if (!r || r.branchId !== b.branchId || r.endedAt) throw new NotFoundException({ message: 'Sorumluluk bulunamadı', code: 'NOT_FOUND' });
      return this.work.endResponsibility(tx, ctx, r.employeeId, id);
    });
  }

  // ------------------------------------------------------------ izin talepleri

  @Get('izin-talepleri')
  leaves(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const rows = await this.team.leaveList(tx, { branchId: b.branchId });
      const me = await tx.employee.findFirst({ where: { userId: ctx.userId }, select: { id: true } });
      return { items: rows.map(({ ownRequest, ...r }) => ({ ...r, canDecide: r.status === 'PENDING' && ownRequest !== ctx.userId && r.employeeId !== me?.id })) };
    });
  }

  /** Yönetici, personeli adına izin talebi açar (karar başka bir yetkilide: merkez) */
  @Post('izin-talepleri')
  @HttpCode(201)
  requestLeave(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = LeaveDto.extend({ employeeId: uuid }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const e = await tx.employee.findUnique({ where: { id: d.employeeId } });
      if (!e || !e.active || e.branchId !== b.branchId) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
      return this.team.requestLeave(tx, ctx, e, d);
    });
  }

  @Post('izin-talepleri/:id/karar')
  @HttpCode(200)
  decide(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = DecideDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.team.decideLeave(tx, ctx, id, b.branchId, d);
    });
  }

  // ------------------------------------------------------------ eksik personel bildirimi ve uyarılar

  @Post('eksik-personel')
  @HttpCode(201)
  shortage(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = ShortageDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      if (d.date < b.today) throw new DomainError('Geçmiş gün için bildirim yapılamaz', 'PAST_DATE');
      return this.team.reportShortage(tx, ctx, b.branchId, d);
    });
  }

  @Post('uyari/gordum')
  @HttpCode(200)
  ack(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ key: z.string().min(3).max(200), date: isoDate.optional() }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.team.ackAlert(tx, ctx, b.branchId, d.key, d.date ?? b.today);
    });
  }
}

/** Personelin kendi izin talebi (yalnız kendisi için; karar yöneticide veya merkezde) */
@Controller('benim/izin')
@Roles('BRANCH_STAFF')
export class TeamStaffController {
  constructor(
    private readonly db: PrismaService,
    private readonly team: TeamService,
    private readonly mobile: MobileService,
  ) {}

  @Get()
  mine(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const e = await this.mobile.requireMe(tx, ctx);
      const rows = await tx.leaveRequest.findMany({ where: { employeeId: e.id }, orderBy: { dateFrom: 'desc' }, take: 20 });
      return { items: rows.map((r) => ({ id: r.id, kindLabel: core.SHIFT_KIND_LABEL[r.kind as core.ShiftKind], from: r.dateFrom.toISOString().slice(0, 10), to: r.dateTo.toISOString().slice(0, 10), status: r.status, statusLabel: { PENDING: 'Bekliyor', APPROVED: 'Onaylandı', REJECTED: 'Reddedildi', CANCELLED: 'İptal edildi' }[r.status] ?? r.status })) };
    });
  }

  @Post()
  @HttpCode(201)
  request(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = LeaveDto.parse(body);
    return this.db.tx(ctx, async (tx) => this.team.requestLeave(tx, ctx, await this.mobile.requireMe(tx, ctx), d));
  }
}

/**
 * Paket 09.32 merkez tarafı: bütün şubelerin ekip durumu (kapsam içindeki şubeler), şube ayrıntısı, departman kataloğu,
 * izin talepleri ve eksik personel bildirimleri. Maaş bilgisi yoktur.
 */
@Controller('personel')
export class TeamCenterController {
  constructor(
    private readonly db: PrismaService,
    private readonly team: TeamService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async branches(tx: Tx, ctx: AuthContext, date: string) {
    const all = await tx.branch.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    const out: { id: string; name: string }[] = [];
    for (const b of all) {
      const biz = await businessOfBranch(tx, b.id, date);
      if (biz && inScope(ctx.scope, biz, b.id)) out.push(b);
    }
    return out;
  }

  private now() {
    const l = core.localParts(new Date(), this.config.APP_TIMEZONE);
    return { today: l.date, nowLocal: nowLocalOf(l) };
  }

  @CenterStaff()
  @Get('sube-takip')
  board(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ tarih: isoDate.optional() }).parse(q);
    const n = this.now();
    const date = f.tarih ?? n.today;
    return this.db.tx(ctx, async (tx) => ({ date, today: n.today, time: date === n.today ? n.nowLocal.slice(11, 16) : null, branches: await this.team.board(tx, await this.branches(tx, ctx, date), date, n.today, n.nowLocal) }));
  }

  @CenterStaff()
  @Get('sube-takip/:branchId')
  branch(@Auth() ctx: AuthContext, @Param('branchId') branchId: string, @Query() q: Record<string, string>) {
    uuid.parse(branchId);
    const f = z.object({ tarih: isoDate.optional() }).parse(q);
    const n = this.now();
    const date = f.tarih ?? n.today;
    return this.db.tx(ctx, async (tx) => {
      const b = (await this.branches(tx, ctx, date)).find((x) => x.id === branchId);
      if (!b) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
      return { branchName: b.name, ...(await this.team.overview(tx, b.id, date, n.today, n.nowLocal)) };
    });
  }

  // ------------------------------------------------------------ departmanlar (merkez yöneticisi)

  @CenterStaff()
  @Get('departmanlar')
  departments(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.department.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
      const used = await tx.employee.groupBy({ by: ['departmentId'], where: { active: true, departmentId: { not: null } }, _count: { _all: true } });
      return { items: rows.map((r) => ({ id: r.id, name: r.name, active: r.active, sortOrder: r.sortOrder, employees: used.find((u) => u.departmentId === r.id)?._count._all ?? 0 })) };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('departmanlar')
  @HttpCode(201)
  createDepartment(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = DepartmentDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      try {
        const r = await tx.department.create({ data: { tenantId: ctx.tenantId, name: d.name, sortOrder: d.sortOrder ?? 100, active: d.active ?? true } });
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'department.create', entity: 'department', entityId: r.id, data: { name: d.name } } });
        return { id: r.id };
      } catch (e) {
        if ((e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') || (e instanceof Error && /dep_name_once/.test(e.message))) throw new DomainError('Bu adla bir departman zaten var', 'DEPARTMENT_EXISTS', 409);
        throw e;
      }
    });
  }

  @Roles('CENTER_ADMIN')
  @Put('departmanlar/:id')
  updateDepartment(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = DepartmentDto.partial().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const old = await tx.department.findUnique({ where: { id } });
      if (!old) throw new NotFoundException({ message: 'Departman bulunamadı', code: 'NOT_FOUND' });
      try {
        await tx.department.update({ where: { id }, data: d });
      } catch (e) {
        if ((e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') || (e instanceof Error && /dep_name_once/.test(e.message))) throw new DomainError('Bu adla bir departman zaten var', 'DEPARTMENT_EXISTS', 409);
        throw e;
      }
      // Personel kartındaki metin alanı uyumluluk için eşlenir
      if (d.name && d.name !== old.name) await tx.employee.updateMany({ where: { departmentId: id }, data: { department: d.name } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'department.update', entity: 'department', entityId: id, data: { fields: Object.keys(d) } } });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ izin talepleri ve eksik personel bildirimleri

  private canDecide(ctx: AuthContext) {
    if (ctx.role !== 'CENTER_ADMIN' && !hasPermission(ctx, 'payroll')) throw new ForbiddenException({ message: 'İzin taleplerine karar yetkiniz yok', code: 'FORBIDDEN' });
  }

  @CenterStaff()
  @Get('izin-talepleri')
  leaves(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ durum: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const allowed = new Set((await this.branches(tx, ctx, this.now().today)).map((b) => b.id));
      const rows = (await this.team.leaveList(tx, { status: f.durum })).filter((r) => allowed.has(r.branchId ?? ''));
      const can = ctx.role === 'CENTER_ADMIN' || hasPermission(ctx, 'payroll');
      return { items: rows.map(({ ownRequest, ...r }) => ({ ...r, canDecide: can && r.status === 'PENDING' && ownRequest !== ctx.userId })) };
    });
  }

  @CenterStaff()
  @Post('izin-talepleri/:id/karar')
  @HttpCode(200)
  decide(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    this.canDecide(ctx);
    const d = DecideDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const r = await tx.leaveRequest.findUnique({ where: { id }, select: { branchId: true } });
      const allowed = new Set((await this.branches(tx, ctx, this.now().today)).map((b) => b.id));
      if (!r || !allowed.has(r.branchId)) throw new NotFoundException({ message: 'İzin talebi bulunamadı', code: 'NOT_FOUND' });
      return this.team.decideLeave(tx, ctx, id, null, d);
    });
  }

  @CenterStaff()
  @Get('eksik-personel')
  reports(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ durum: z.enum(['OPEN', 'RESOLVED']).optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const allowed = new Set((await this.branches(tx, ctx, this.now().today)).map((b) => b.id));
      return { items: (await this.team.shortageReports(tx, { status: f.durum })).filter((r) => allowed.has(r.branchId)) };
    });
  }

  @CenterStaff()
  @Post('eksik-personel/:id/kapat')
  @HttpCode(200)
  resolve(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const r = await tx.staffingReport.findUnique({ where: { id } });
      const allowed = new Set((await this.branches(tx, ctx, this.now().today)).map((b) => b.id));
      if (!r || !allowed.has(r.branchId)) throw new NotFoundException({ message: 'Bildirim bulunamadı', code: 'NOT_FOUND' });
      if (r.status !== 'OPEN') return { ok: true };
      await tx.staffingReport.update({ where: { id }, data: { status: 'RESOLVED', closedById: ctx.userId, closedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'staffing_report.resolve', entity: 'staffing_report', entityId: id, data: {} } });
      return { ok: true };
    });
  }
}
