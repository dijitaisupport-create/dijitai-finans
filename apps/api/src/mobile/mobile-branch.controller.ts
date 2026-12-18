import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { isoDate, uuid } from '../common/validate';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext, isBranchManager } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { branchCtx } from '../branchops/common';
import { MobileService } from './mobile.service';
import { StaffWorkService } from './staff-work.service';
import { CorrectionDto } from './mobile-staff.controller';

const kind = z.enum(['GOODS_RECEIPT', 'STOCK_COUNT', 'WASTE', 'CASH', 'CLEANING', 'GENERAL', 'OPENING', 'CLOSING', 'BAR', 'STORAGE', 'FLOOR', 'SHIFT_LEAD']);
export const RespDto = z.object({ name: z.string().trim().min(2, 'Sorumluluk adı en az 2 karakter').max(80), kind, templateId: uuid.nullable().optional() }).strict();
export const CustodyDto = z.object({ name: z.string().max(200) }).strict();
const RuleDto = z.object({ title: z.string().trim().min(2, 'Görev adı en az 2 karakter').max(120), employeeId: uuid.nullable().optional(), date: isoDate.nullable().optional(), weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional(), responsibilityId: uuid.nullable().optional() }).strict();
const DecisionDto = z.object({ approve: z.boolean(), note: z.string().trim().max(300).nullable().optional() }).strict();

/**
 * Ara paket 09.25–09.28 şube yöneticisi tarafı: yalnız oturum şubesinin ekibi. Yönetici kendi mesai talebine ve
 * kendi açtığı talebe karar veremez; sorumluluk ataması hiçbir yetki vermez.
 */
@Controller('sube')
@Roles('BRANCH_STAFF')
export class MobileBranchController {
  constructor(
    private readonly db: PrismaService,
    private readonly mobile: MobileService,
    private readonly work: StaffWorkService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async mgr(tx: Tx, ctx: AuthContext) {
    if (!isBranchManager(ctx)) throw new ForbiddenException({ message: 'Bu bölüm şube yöneticisi içindir', code: 'BRANCH_MANAGER_REQUIRED' });
    if (ctx.via === 'CARD') throw new ForbiddenException({ message: 'Yönetici işlemleri için ek doğrulama gerekir', code: 'STEP_UP_REQUIRED' });
    return branchCtx(tx, ctx, this.config.APP_TIMEZONE);
  }

  private async member(tx: Tx, branchId: string, id: string) {
    const e = await tx.employee.findUnique({ where: { id } });
    if (!e || !e.active || e.branchId !== branchId) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
    return e;
  }

  // ------------------------------------------------------------ görevler (09.28)

  @Get('gorevler')
  board(@Auth() ctx: AuthContext, @Query() q: unknown) {
    const { tarih } = z.object({ tarih: isoDate.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const enabled = await this.work.tasksEnabled(tx, b.branchId);
      if (!enabled) return { enabled: false };
      const team = await tx.employee.findMany({ where: { branchId: b.branchId, active: true }, select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } });
      return { enabled: true, businessDate: b.today, team: team.map((t) => ({ id: t.id, name: t.fullName })), ...(await this.work.board(tx, ctx, b.branchId, tarih ?? b.today)) };
    });
  }

  @Post('gorevler')
  @HttpCode(201)
  addRule(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = RuleDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      if (!(await this.work.tasksEnabled(tx, b.branchId))) throw new ForbiddenException({ message: 'Görevler bu şubede kapalı', code: 'TASKS_OFF' });
      return this.work.addRule(tx, ctx, b.branchId, d, b.today);
    });
  }

  @Post('gorevler/kural/:id/durdur')
  @HttpCode(200)
  stopRule(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.work.stopRule(tx, ctx, b.branchId, id, b.today);
    });
  }

  @Put('gorevler/:id')
  reassign(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = z.object({ employeeId: uuid.nullable() }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.work.reassign(tx, ctx, b.branchId, id, d.employeeId);
    });
  }

  // ------------------------------------------------------------ mesai talepleri (09.25)

  @Get('mesai-talepleri')
  corrections(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const rows = await tx.workCorrection.findMany({ where: { branchId: b.branchId, OR: [{ status: 'PENDING' }, { requestedAt: { gte: new Date(Date.now() - 14 * 86400_000) } }] }, orderBy: { requestedAt: 'desc' }, take: 100 });
      const names = new Map((await tx.employee.findMany({ where: { id: { in: rows.map((r) => r.employeeId) } }, select: { id: true, fullName: true, userId: true } })).map((x) => [x.id, x.fullName]));
      const own = await tx.employee.findFirst({ where: { userId: ctx.userId }, select: { id: true } });
      return {
        items: rows.map((c) => ({ ...this.mobile.correctionView(c, names), canDecide: c.status === 'PENDING' && c.requestedById !== ctx.userId && c.employeeId !== own?.id })),
        team: (await tx.employee.findMany({ where: { branchId: b.branchId, active: true }, select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } })).map((t) => ({ id: t.id, name: t.fullName })),
      };
    });
  }

  /** Telefonu olmayan / konumu doğrulanamayan ekip üyesi için gerekçeli talep (karar merkezde) */
  @Post('mesai-talepleri')
  @HttpCode(201)
  requestFor(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = CorrectionDto.extend({ employeeId: uuid }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const e = await this.member(tx, b.branchId, d.employeeId);
      if (e.userId === ctx.userId) throw new ForbiddenException({ message: 'Kendiniz için "Yardım iste" bölümünü kullanın', code: 'SELF_APPROVAL' });
      const { employeeId: _e, ...rest } = d;
      return this.mobile.requestCorrection(tx, ctx, e, rest, true);
    });
  }

  @Post('mesai-talepleri/:id/karar')
  @HttpCode(200)
  decide(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = DecisionDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.mobile.decideCorrection(tx, ctx, id, d.approve, d.note || null, b.branchId);
    });
  }

  // ------------------------------------------------------------ ekip sorumlulukları ve zimmet (09.27)

  @Get('ekip/:id/sorumluluklar')
  responsibilities(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      const e = await this.member(tx, b.branchId, id);
      return { name: e.fullName, ...(await this.work.responsibilitiesOf(tx, e)), suggestions: await this.work.suggestionsFor(tx, e), kinds: Object.entries(core.RESPONSIBILITY_KIND_LABEL).map(([value, label]) => ({ value, label })) };
    });
  }

  @Post('ekip/:id/sorumluluklar')
  @HttpCode(201)
  addResp(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = RespDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      return this.work.addResponsibility(tx, ctx, await this.member(tx, b.branchId, id), d);
    });
  }

  @Delete('ekip/:id/sorumluluklar/:rid')
  endResp(@Auth() ctx: AuthContext, @Param('id') id: string, @Param('rid') rid: string) {
    uuid.parse(id);
    uuid.parse(rid);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      await this.member(tx, b.branchId, id);
      return this.work.endResponsibility(tx, ctx, id, rid);
    });
  }

  @Post('ekip/:id/zimmet')
  @HttpCode(201)
  addCustody(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = CustodyDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      await this.member(tx, b.branchId, id);
      return this.work.addCustody(tx, ctx, id, d.name);
    });
  }

  @Put('ekip/:id/zimmet/:zid')
  renameCustody(@Auth() ctx: AuthContext, @Param('id') id: string, @Param('zid') zid: string, @Body() body: unknown) {
    uuid.parse(id);
    uuid.parse(zid);
    const d = CustodyDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      await this.member(tx, b.branchId, id);
      return this.work.renameCustody(tx, ctx, id, zid, d.name);
    });
  }

  @Delete('ekip/:id/zimmet/:zid')
  removeCustody(@Auth() ctx: AuthContext, @Param('id') id: string, @Param('zid') zid: string) {
    uuid.parse(id);
    uuid.parse(zid);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.mgr(tx, ctx);
      await this.member(tx, b.branchId, id);
      return this.work.removeCustody(tx, ctx, id, zid);
    });
  }
}
