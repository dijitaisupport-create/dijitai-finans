import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, hasPermission, inScope, isBranchManager } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { branchCtx } from '../branchops/common';
import { TeamService } from './team.service';
import { StaffWorkService } from '../mobile/staff-work.service';
import { MobileService } from '../mobile/mobile.service';

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Saat SS:DD biçiminde olmalı');
const group = z.enum(['MORNING', 'MID', 'EVENING', 'NIGHT', 'CUSTOM']);
const respKind = z.enum(['GOODS_RECEIPT', 'STOCK_COUNT', 'WASTE', 'CASH', 'CLEANING', 'GENERAL', 'OPENING', 'CLOSING', 'BAR', 'STORAGE', 'FLOOR', 'SHIFT_LEAD']);
const LeaveDto = z.object({ kind: z.enum(['ANNUAL_LEAVE', 'WEEKLY_OFF', 'EXCUSE_LEAVE', 'UNPAID_LEAVE', 'SICK_LEAVE', 'OTHER_LEAVE']), from: isoDate, to: isoDate, startTime: hm.nullable().optional(), endTime: hm.nullable().optional(), note: z.string().trim().max(300).nullable().optional() }).strict();
const DecideDto = z.object({ approve: z.boolean(), note: z.string().trim().max(300).nullable().optional(), resolve: z.enum(['REPLACE_SHIFTS']).nullable().optional() }).strict();
const LEAVE_FILE_MAX = 2 * 1024 * 1024;
const fileOut = (f: { content: Uint8Array; mimeType: string; fileName: string }) => new StreamableFile(Buffer.from(f.content), { type: f.mimeType, disposition: `inline; filename*=UTF-8''${encodeURIComponent(f.fileName)}`, length: f.content.length });
/** İç alanlar (talep eden kullanıcı kimliği) dışarı verilmez */
const publicLeave = <T extends { ownRequest: string; employeeUserId: string | null }>({ ownRequest: _o, employeeUserId: _u, ...r }: T) => r;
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
      return this.team.person(tx, b.branchId, id, f.tarih ?? b.today, nowLocalOf(b.local));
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
      const rows = await this.team.leaveList(tx, { branchId: b.branchId }, false);
      const managers = new Set((await tx.user.findMany({ where: { id: { in: rows.map((r) => r.employeeUserId).filter(Boolean) as string[] }, permissions: { has: 'branch_manager' } }, select: { id: true } })).map((u) => u.id));
      return {
        kinds: core.LEAVE_REQUEST_KINDS.map((k) => ({ kind: k, label: core.LEAVE_REQUEST_KIND_LABEL[k], hourly: core.HOURLY_LEAVE_KINDS.includes(k) })),
        items: rows.map((r) => {
          const open = core.LEAVE_OPEN_STATUSES.includes(r.status as core.LeaveStatus);
          const centerDecides = r.byManager || (!!r.employeeUserId && managers.has(r.employeeUserId));
          const self = r.ownRequest === ctx.userId || r.employeeUserId === ctx.userId;
          return { ...publicLeave(r), canDecide: open && !self && !centerDecides, centerDecides: open && centerDecides, canWithdraw: open && r.ownRequest === ctx.userId };
        }),
      };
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
      return this.team.requestLeave(tx, ctx, e, d, { byManager: true, today: b.today });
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

  @Post('izin-talepleri/:id/incele')
  @HttpCode(200)
  review(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.team.reviewLeave(tx, ctx, id, b.branchId);
    });
  }

  /** Onay öncesi çakışma ön izlemesi: izin günlerindeki çalışma vardiyaları (silinmez; seçimle izne çevrilir) */
  @Get('izin-talepleri/:id/cakisma')
  conflicts(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const c = await this.team.leaveConflicts(tx, id);
      if (!c || c.request.branchId !== b.branchId) throw new NotFoundException({ message: 'İzin talebi bulunamadı', code: 'NOT_FOUND' });
      return { records: c.records, shifts: c.shifts.map(({ branchId: _b, ...s }) => ({ ...s, otherBranch: _b !== b.branchId })) };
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

/**
 * Personel mobil izin merkezi (09.33): yalnız kişinin kendi talepleri. Karar yöneticide veya merkezde; personel kendi
 * talebini onaylayamaz (karar uçları bu denetleyicide yoktur). Belge yalnız kendisi ve yetkili merkez tarafından açılır.
 */
@Controller('benim/izin')
@Roles('BRANCH_STAFF')
export class TeamStaffController {
  constructor(
    private readonly db: PrismaService,
    private readonly team: TeamService,
    private readonly mobile: MobileService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private personal(ctx: AuthContext) {
    if (ctx.via === 'CARD') throw new ForbiddenException({ message: 'İzin talebi kendi telefonunuzdan veya hesabınızdan yapılır', code: 'PERSONAL_DEVICE_ONLY' });
  }

  @Get()
  mine(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const e = await this.mobile.requireMe(tx, ctx);
      const rows = await tx.leaveRequest.findMany({ where: { employeeId: e.id }, orderBy: [{ dateFrom: 'desc' }, { createdAt: 'desc' }], take: 30 });
      const files = new Map((rows.length ? await tx.leaveAttachment.findMany({ where: { leaveRequestId: { in: rows.map((r) => r.id) } }, select: { leaveRequestId: true, fileName: true, size: true } }) : []).map((f) => [f.leaveRequestId, f]));
      return {
        kinds: core.LEAVE_REQUEST_KINDS.map((k) => ({ kind: k, label: core.LEAVE_REQUEST_KIND_LABEL[k], hourly: core.HOURLY_LEAVE_KINDS.includes(k), document: k === 'SICK_LEAVE' })),
        items: rows.map((r) => {
          const open = core.LEAVE_OPEN_STATUSES.includes(r.status as core.LeaveStatus);
          const f = files.get(r.id);
          return { id: r.id, kind: r.kind, kindLabel: core.LEAVE_REQUEST_KIND_LABEL[r.kind as core.LeaveRequestKind] ?? r.kind, from: r.dateFrom.toISOString().slice(0, 10), to: r.dateTo.toISOString().slice(0, 10), hours: r.startTime ? `${r.startTime}–${r.endTime}` : null, note: r.note, status: r.status, statusLabel: core.LEAVE_STATUS_LABEL[r.status as core.LeaveStatus] ?? r.status, decisionNote: r.decisionNote, decidedAt: r.decidedAt?.toISOString() ?? null, canWithdraw: open, canAttach: open && !f, attachment: f ? { fileName: f.fileName, size: f.size } : null, byManager: r.requestedById !== ctx.userId };
        }),
      };
    });
  }

  @Post()
  @HttpCode(201)
  request(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.personal(ctx);
    const d = LeaveDto.parse(body);
    const today = core.todayInTz(this.config.APP_TIMEZONE);
    return this.db.tx(ctx, async (tx) => this.team.requestLeave(tx, ctx, await this.mobile.requireMe(tx, ctx), d, { today }));
  }

  @Post(':id/geri-cek')
  @HttpCode(200)
  withdraw(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    this.personal(ctx);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.mobile.requireMe(tx, ctx);
      return this.team.withdrawLeave(tx, ctx, id, e.id);
    });
  }

  @Post(':id/belge')
  @HttpCode(201)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: LEAVE_FILE_MAX } }))
  attach(@Auth() ctx: AuthContext, @Param('id') id: string, @UploadedFile() file: Express.Multer.File | undefined) {
    uuid.parse(id);
    this.personal(ctx);
    if (!file) throw new DomainError('Belge seçin', 'FILE_REQUIRED');
    return this.db.tx(ctx, async (tx) => {
      const e = await this.mobile.requireMe(tx, ctx);
      return this.team.attachLeave(tx, ctx, id, e.id, { buffer: file.buffer, originalname: file.originalname, size: file.size });
    });
  }

  @Get(':id/belge')
  async file(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    const f = await this.db.tx(ctx, async (tx) => {
      const e = await this.mobile.requireMe(tx, ctx);
      const r = await tx.leaveRequest.findUnique({ where: { id }, select: { employeeId: true } });
      if (!r || r.employeeId !== e.id) return null;
      return this.team.leaveFile(tx, id);
    });
    if (!f) throw new NotFoundException({ message: 'Belge bulunamadı', code: 'NOT_FOUND' });
    return fileOut(f);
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
    // Tek sorguda: o tarihte geçerli işletme bağı (şube başına ayrı sorgu yok; 09.33 performans ölçümü)
    const all = await tx.branch.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    const links = await tx.$queryRaw<{ branchId: string; businessId: string }[]>`
      SELECT DISTINCT ON ("branchId") "branchId", "businessId" FROM branch_assignment
      WHERE "validFrom" <= ${date}::date AND ("validTo" IS NULL OR "validTo" >= ${date}::date)
      ORDER BY "branchId", "validFrom" DESC`;
    const biz = new Map(links.map((l) => [l.branchId, l.businessId]));
    return all.filter((b) => {
      const id = biz.get(b.id);
      return !!id && inScope(ctx.scope, id, b.id);
    });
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
    const f = z.object({ durum: z.enum(['OPEN', 'PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED']).optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const allowed = (await this.branches(tx, ctx, this.now().today)).map((b) => b.id);
      const can = ctx.role === 'CENTER_ADMIN' || hasPermission(ctx, 'payroll');
      const rows = await this.team.leaveList(tx, { status: f.durum, branchIds: allowed }, can);
      return {
        items: rows.map((r) => {
          const open = core.LEAVE_OPEN_STATUSES.includes(r.status as core.LeaveStatus);
          return { ...publicLeave(r), canDecide: can && open && r.ownRequest !== ctx.userId && r.employeeUserId !== ctx.userId };
        }),
      };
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

  private async leaveInScope(tx: Tx, ctx: AuthContext, id: string) {
    const r = await tx.leaveRequest.findUnique({ where: { id }, select: { branchId: true } });
    const allowed = new Set((await this.branches(tx, ctx, this.now().today)).map((b) => b.id));
    if (!r || !allowed.has(r.branchId)) throw new NotFoundException({ message: 'İzin talebi bulunamadı', code: 'NOT_FOUND' });
  }

  @CenterStaff()
  @Post('izin-talepleri/:id/incele')
  @HttpCode(200)
  review(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    this.canDecide(ctx);
    return this.db.tx(ctx, async (tx) => {
      await this.leaveInScope(tx, ctx, id);
      return this.team.reviewLeave(tx, ctx, id, null);
    });
  }

  @CenterStaff()
  @Get('izin-talepleri/:id/cakisma')
  conflicts(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      await this.leaveInScope(tx, ctx, id);
      const c = (await this.team.leaveConflicts(tx, id))!;
      return { records: c.records, shifts: c.shifts };
    });
  }

  /** İzin belgesi yalnız merkez yöneticisi veya bordro izni olan kullanıcıya açılır */
  @CenterStaff()
  @Get('izin-talepleri/:id/belge')
  async leaveFile(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    this.canDecide(ctx);
    const f = await this.db.tx(ctx, async (tx) => {
      await this.leaveInScope(tx, ctx, id);
      return this.team.leaveFile(tx, id);
    });
    if (!f) throw new NotFoundException({ message: 'Belge bulunamadı', code: 'NOT_FOUND' });
    return fileOut(f);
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
