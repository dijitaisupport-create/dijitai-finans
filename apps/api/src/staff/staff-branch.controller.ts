import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { dateOf, isoDate, uuid } from '../common/validate';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext, isBranchManager } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { branchCtx } from '../branchops/common';
import { StaffService } from './staff.service';
import { endSessionsTx, loginEventData } from '../auth/auth.service';

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Saat SS:DD biçiminde olmalı');
const brk = z.number().int().min(0, 'Mola 0 veya daha büyük olmalı').max(240, 'Mola en çok 240 dakika');
const note = z.string().trim().max(200).nullable().optional();
const kind = z.enum(['WORK', 'WEEKLY_OFF', 'ANNUAL_LEAVE', 'OTHER_LEAVE', 'SICK_LEAVE']);
const week = z.object({ hafta: isoDate.optional() });
const groupKind = z.enum(['MORNING', 'MID', 'EVENING', 'NIGHT', 'CUSTOM']);

const AssignDto = z
  .object({
    weekStart: isoDate,
    employeeIds: z.array(uuid).min(1, 'En az bir personel seçin').max(100),
    dates: z.array(isoDate).min(1, 'En az bir gün seçin').max(7),
    templateId: uuid.nullable().optional(),
    kind: kind.optional(),
    start: hm.optional(),
    end: hm.optional(),
    breakMinutes: brk.optional(),
    jobRoleId: uuid.nullable().optional(),
    workBranchId: uuid.nullable().optional(),
    note,
    addSegment: z.boolean().optional(),
    replaceLeave: z.boolean().optional(),
    breakStart: hm.nullable().optional(),
    groupKind: groupKind.nullable().optional(),
  })
  .strict()
  .refine((d) => !!d.templateId || (d.kind && d.kind !== 'WORK') || (d.start && d.end), { message: 'Şablon seçin ya da başlangıç ve bitiş saatini girin', path: ['templateId'] });
const ChangeDto = z.object({ start: hm.optional(), end: hm.optional(), breakMinutes: brk.optional(), breakStart: hm.nullable().optional(), jobRoleId: uuid.nullable().optional(), note, groupKind: groupKind.nullable().optional() }).strict();
const SwapDto = z.object({ a: uuid, b: uuid }).strict();
const WeekDto = z.object({ weekStart: isoDate }).strict();
export const NeedDto = z
  .object({
    id: uuid.optional(),
    scope: z.enum(['WEEKDAY', 'WEEKEND', 'DOW', 'DATE']),
    weekday: z.number().int().min(1).max(7).nullable().optional(),
    date: isoDate.nullable().optional(),
    label: z.string().trim().max(60).nullable().optional(),
    /** Görev veya departman (tam olarak biri) */
    jobRoleId: uuid.nullable().optional(),
    departmentId: uuid.nullable().optional(),
    start: hm,
    end: hm,
    count: z.number().int().min(1, 'Kişi sayısı en az 1').max(99, 'Kişi sayısı en çok 99'),
  })
  .strict();
const TemplateDto = z
  .object({ id: uuid.optional(), name: z.string().trim().min(2, 'Şablon adı en az 2 karakter').max(40), kind, startTime: hm.nullable().optional(), endTime: hm.nullable().optional(), breakMinutes: brk.optional(), active: z.boolean().optional(), groupKind: z.enum(['MORNING', 'MID', 'EVENING', 'NIGHT', 'CUSTOM']).nullable().optional() })
  .strict();
const RecordDto = z
  .object({ shiftId: uuid.nullable().optional(), employeeId: uuid.optional(), date: isoDate.optional(), status: z.enum(['STARTED', 'WORKED', 'ABSENT', 'LEAVE']), start: hm.nullable().optional(), end: hm.nullable().optional(), breakMinutes: brk.optional(), note })
  .strict();

/**
 * Paket 09.9–09.12 şube tarafı. Ekip, haftalık vardiya ve gerçekleşen çalışma yalnız Şube Yöneticisi profilindedir
 * ve yalnız oturum şubesi içindir. "Vardiyam" her şube personeline açıktır (yalnız kendi yayımlanmış vardiyası).
 * Hiçbir yanıtta maaş, ücret veya bordro bilgisi yoktur.
 */
@Controller('sube')
@Roles('BRANCH_STAFF')
export class StaffBranchController {
  constructor(
    private readonly db: PrismaService,
    private readonly staff: StaffService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async mgr(tx: Tx, ctx: AuthContext) {
    if (!isBranchManager(ctx)) throw new ForbiddenException({ message: 'Bu bölüm şube yöneticisi içindir', code: 'BRANCH_MANAGER_REQUIRED' });
    return branchCtx(tx, ctx, this.config.APP_TIMEZONE);
  }

  private weekOf(b: { today: string }, hafta?: string) {
    return core.weekStartOf(hafta ?? b.today);
  }

  @Get('vardiyam')
  mine(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await branchCtx(tx, ctx, this.config.APP_TIMEZONE);
      return this.staff.myShifts(tx, ctx, b.today);
    });
  }

  @Get('ekip')
  team(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const roles = await this.staff.jobRoles(tx, ctx.tenantId);
      const team = await this.staff.team(tx, b.branchId, b.today);
      const day = await this.staff.dayRecords(tx, b.branchId, b.today);
      // Paket 09.23: kart durumu (yalnız durum; belirteç, PIN, numara dışı ayrıntı yok)
      const cards = await tx.staffLoginCard.findMany({ where: { employeeId: { in: team.map((e) => e.id) }, status: { not: 'REVOKED' } }, select: { employeeId: true, status: true, pinHash: true, activationExpiresAt: true, lockedUntil: true, cardNo: true } });
      // Yalnız kendi ekibinin son girişi (yöntem ve saat; cihaz, IP veya kart anahtarı yok)
      const userIds = team.map((e) => e.userId).filter(Boolean) as string[];
      const lastLogins = await tx.loginSession.groupBy({ by: ['userId'], where: { userId: { in: userIds } }, _max: { createdAt: true } });
      const now = new Date();
      return {
        branch: { id: b.branchId, name: b.branchName },
        today: b.today,
        people: team.map((e) => {
          const rows = day.rows.filter((r) => r.shift.employeeId === e.id);
          return {
            id: e.id,
            name: e.fullName,
            jobRole: roles.find((r) => r.id === e.jobRoleId)?.name ?? null,
            extraRoles: e.extraRoleIds.map((id) => roles.find((r) => r.id === id)?.name).filter(Boolean),
            department: e.department,
            weeklyTargetMinutes: e.weeklyTargetMinutes,
            hasAccess: !!e.userId,
            card: (() => {
              const c = cards.find((x) => x.employeeId === e.id);
              if (!c) return null;
              const state = core.cardState(c, now);
              const locked = state === 'ACTIVE' && !!c.lockedUntil && c.lockedUntil > now;
              return { card: core.maskCardNo(c.cardNo), state, stateLabel: locked ? 'Geçici olarak kilitli' : core.CARD_STATE_LABEL[state], locked };
            })(),
            lastLoginAt: e.userId ? (lastLogins.find((l) => l.userId === e.userId)?._max.createdAt?.toISOString() ?? null) : null,
            today: rows.map((r) => ({ kind: r.shift.kind, kindLabel: r.shift.kindLabel, start: r.shift.startsAt?.slice(11, 16) ?? null, end: r.shift.endsAt?.slice(11, 16) ?? null, branch: r.shift.branchName, status: r.record?.statusLabel ?? (r.shift.kind === 'WORK' ? 'Teyit edilmedi' : null) })),
          };
        }),
        jobRoles: roles.filter((r) => r.active).map((r) => ({ id: r.id, name: r.name })),
      };
    });
  }

  /**
   * Paket 09.23: şube yöneticisi kendi şubesindeki personelin kartını kayıp bildirebilir (yalnız erişimi azaltır;
   * kart üretme, PIN sıfırlama ve kilit açma merkez yöneticisindedir).
   */
  @Post('ekip/:employeeId/kart-kayip')
  @HttpCode(200)
  cardLost(@Auth() ctx: AuthContext, @Param('employeeId') employeeId: string, @Body() body: unknown) {
    uuid.parse(employeeId);
    const d = z.object({ note: z.string().trim().max(300).optional() }).strict().parse(body ?? {});
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const e = await tx.employee.findUnique({ where: { id: employeeId }, select: { id: true, branchId: true } });
      if (!e || e.branchId !== b.branchId) throw new ForbiddenException({ message: 'Bu personel şubenizde değil', code: 'FORBIDDEN' });
      const c = await tx.staffLoginCard.findFirst({ where: { employeeId, status: 'ACTIVE' } });
      if (!c) throw new ForbiddenException({ message: 'Bu personelin kullanılabilir kartı yok', code: 'NO_CARD' });
      // Kayıp bildirimi kartı askıya alır ve açık kart oturumlarını kapatır. Kalıcı iptal ve yeni kart merkezdedir.
      await tx.staffLoginCard.update({ where: { id: c.id }, data: { status: 'SUSPENDED', suspendedAt: new Date(), revokeNote: d.note ? d.note.slice(0, 300) : 'Şube yöneticisi kayıp bildirdi' } });
      await tx.loginEvent.create({ data: loginEventData({ tenantId: ctx.tenantId, kind: 'ADMIN', reason: 'CARD_LOST', cardId: c.id, userId: c.userId, employeeId, branchId: b.branchId, actorId: ctx.userId }) });
      await endSessionsTx(tx, { tenantId: ctx.tenantId, cardId: c.id }, 'CARD_SUSPENDED', ctx.userId);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.lost', entity: 'staff_login_card', entityId: c.id, data: { by: 'branch_manager' } } });
      return { ok: true };
    });
  }

  @Get('program')
  program(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = week.parse(q);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const v = await this.staff.weekView(tx, ctx.tenantId, b.branchId, this.weekOf(b, f.hafta));
      const templates = await this.staff.templates(tx, ctx.tenantId, b.branchId);
      const jobRoles = (await this.staff.jobRoles(tx, ctx.tenantId)).map((r) => ({ id: r.id, name: r.name }));
      // Geçici görevlendirme için yalnız şube adları (başka şubenin verisi yok)
      const branches = (await tx.branch.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } })).map((x) => ({ id: x.id, name: x.name, own: x.id === b.branchId }));
      return { branch: { id: b.branchId, name: b.branchName }, today: b.today, ...v, templates, jobRoles, branches };
    });
  }

  @HttpCode(201)
  @Post('program/ata')
  assign(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const { weekStart, ...d } = AssignDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.assign(tx, ctx, b.branchId, weekStart, d);
    });
  }

  @Put('program/satir/:id')
  change(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = ChangeDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.changeShift(tx, b.branchId, id, d);
    });
  }

  /** 09.33: iki personelin vardiyasını değiştir */
  @HttpCode(200)
  @Post('program/degistir')
  swap(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = SwapDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.swapShifts(tx, ctx, b.branchId, d.a, d.b);
    });
  }

  @Delete('program/satir/:id')
  remove(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.changeShift(tx, b.branchId, id, 'DELETE');
    });
  }

  @HttpCode(201)
  @Post('program/kopyala')
  copy(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = WeekDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.copyLastWeek(tx, ctx, b.branchId, d.weekStart);
    });
  }

  @HttpCode(200)
  @Post('program/yayimla')
  publish(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = WeekDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.publish(tx, ctx, b.branchId, d.weekStart);
    });
  }

  /** Paket 09.18: şubenin görev × saat personel ihtiyacı (şube yöneticisi kendi şubesi için tanımlar) */
  @Get('program/ihtiyac')
  needs(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return { items: await this.staff.needs(tx, b.branchId), jobRoles: (await this.staff.jobRoles(tx, ctx.tenantId)).map((r) => ({ id: r.id, name: r.name })), departments: (await tx.department.findMany({ where: { active: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true } })) };
    });
  }

  @HttpCode(200)
  @Post('program/ihtiyac')
  saveNeed(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = NeedDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.saveNeed(tx, ctx, b.branchId, d);
    });
  }

  @Delete('program/ihtiyac/:id')
  removeNeed(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.removeNeed(tx, ctx, b.branchId, id);
    });
  }

  @Get('program/sablonlar')
  templates(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.templates(tx, ctx.tenantId, b.branchId);
    });
  }

  @HttpCode(200)
  @Post('program/sablonlar')
  saveTemplate(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = TemplateDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const t = await this.staff.saveTemplate(tx, ctx.tenantId, b.branchId, d);
      return { id: t.id };
    });
  }

  @Get('calisma')
  records(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ tarih: isoDate.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const date = f.tarih ?? b.today;
      const day = await this.staff.dayRecords(tx, b.branchId, date);
      const team = (await this.staff.team(tx, b.branchId, date)).map((e) => ({ id: e.id, name: e.fullName }));
      return { ...day, today: b.today, team };
    });
  }

  @HttpCode(200)
  @Post('calisma')
  saveRecord(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = RecordDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.staff.saveRecord(tx, ctx, b.branchId, d);
    });
  }

  /**
   * Şube yöneticisi ana ekran özeti (09.13): bugünün ekibi, bu ve gelecek haftanın programı, merkez kararı bekleyen
   * gönderiler, belgesi eksik masraflar ve bugünün gün sonu. Tutar, maaş ve başka şube verisi yok; yalnız sayılar.
   */
  @Get('yonetici-ozet')
  managerSummary(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const day = await this.staff.dayRecords(tx, b.branchId, b.today);
      const team = await this.staff.team(tx, b.branchId, b.today);
      const working = day.rows.filter((r) => r.shift.kind === 'WORK');
      const ids = new Set(day.rows.map((r) => r.shift.employeeId));
      const weekInfo = async (ws: string) => {
        const w = await this.staff.week(tx, ctx.tenantId, b.branchId, ws, false);
        const n = w ? await tx.workShift.count({ where: { weekId: w.id } }) : 0;
        return { weekStart: ws, status: !w || !n ? 'NONE' : w.status, label: !w || !n ? 'Hazırlanmadı' : w.status === 'PUBLISHED' ? 'Yayımlandı' : 'Taslak', shifts: n };
      };
      const ws = core.weekStartOf(b.today);
      const since = dateOf(core.addDaysIso(b.today, -30));
      const recent = await tx.branchExpense.findMany({ where: { branchId: b.branchId, date: { gte: since }, status: { in: ['PENDING', 'APPROVED'] }, amount: { gt: b.setting.documentRequiredAbove } }, select: { id: true } });
      const withDoc = new Set((await tx.document.findMany({ where: { branchExpenseId: { in: recent.map((r) => r.id) }, removedAt: null }, select: { branchExpenseId: true } })).map((d) => d.branchExpenseId));
      const dayEnd = await tx.dayEndReport.findFirst({ where: { branchId: b.branchId, businessDate: dateOf(b.today) }, select: { status: true } });
      const tasksEnabled = !!(await tx.branchSetting.findFirst({ where: { branchId: b.branchId }, select: { tasksEnabled: true } }))?.tasksEnabled;
      return {
        today: b.today,
        team: {
          headcount: team.length,
          planned: new Set(working.map((r) => r.shift.employeeId)).size,
          confirmed: working.filter((r) => r.record && (r.record.status === 'STARTED' || r.record.status === 'WORKED')).length,
          unconfirmed: working.filter((r) => !r.record).length,
          absent: working.filter((r) => r.record?.status === 'ABSENT').length,
          onLeave: day.rows.filter((r) => r.shift.kind !== 'WORK').length,
          notPlanned: team.filter((e) => !ids.has(e.id)).length,
        },
        weeks: [await weekInfo(ws), await weekInfo(core.addDaysIso(ws, 7))],
        pending: {
          expenses: await tx.branchExpense.count({ where: { branchId: b.branchId, status: 'PENDING' } }),
          dayEnds: await tx.dayEndReport.count({ where: { branchId: b.branchId, status: { in: ['SUBMITTED', 'CORRECTION'] } } }),
          corrections: await tx.dayEndReport.count({ where: { branchId: b.branchId, status: 'CORRECTION' } }),
        },
        missingDocs: recent.filter((r) => !withDoc.has(r.id)).length,
        // Ara paket 09.25/09.28: dikkat isteyen görevler ve bekleyen mesai talepleri (yalnız sayı)
        work: {
          tasksEnabled,
          taskAttention: tasksEnabled ? await tx.staffTask.count({ where: { branchId: b.branchId, date: { lte: dateOf(b.today) }, OR: [{ status: 'PROBLEM' }, { status: 'OPEN', date: { lt: dateOf(b.today) } }, { status: 'OPEN', employeeId: null }] } }) : 0,
          requests: await tx.workCorrection.count({ where: { branchId: b.branchId, status: 'PENDING' } }),
        },
        dayEnd: dayEnd ? { status: dayEnd.status, label: dayEnd.status === 'DONE' ? 'Merkez kontrol etti' : dayEnd.status === 'CORRECTION' ? 'Düzeltme istendi' : 'Gönderildi, merkezde' } : { status: 'NONE', label: 'Henüz gönderilmedi' },
      };
    });
  }
}
