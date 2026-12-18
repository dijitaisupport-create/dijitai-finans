import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { businessOfBranch } from '../branchops/common';
import { fromTs } from '../staff/staff.service';
import { MobileService, REVIEW_FLAG_LABEL } from './mobile.service';
import { StaffWorkService } from './staff-work.service';
import { CustodyDto, RespDto } from './mobile-branch.controller';

const SettingsDto = z
  .object({
    staffMobileEnabled: z.boolean(),
    geoClockEnabled: z.boolean(),
    geoLat: z.number().min(-90).max(90).nullable(),
    geoLng: z.number().min(-180).max(180).nullable(),
    geoRadiusM: z.number().int().min(core.GEO_LIMITS.radiusM[0], `Yarıçap en az ${core.GEO_LIMITS.radiusM[0]} m`).max(core.GEO_LIMITS.radiusM[1], `Yarıçap en çok ${core.GEO_LIMITS.radiusM[1]} m`),
    geoMaxAccuracyM: z.number().int().min(core.GEO_LIMITS.maxAccuracyM[0]).max(core.GEO_LIMITS.maxAccuracyM[1]),
    geoMaxAgeSec: z.number().int().min(core.GEO_LIMITS.maxAgeSec[0]).max(core.GEO_LIMITS.maxAgeSec[1]),
    geoCheckOnEnd: z.boolean(),
    tasksEnabled: z.boolean(),
  })
  .strict();
const DecisionDto = z.object({ approve: z.boolean(), note: z.string().trim().max(300).nullable().optional() }).strict();
const TemplateDto = z.object({ id: uuid.optional(), jobRoleId: uuid.nullable().optional(), branchId: uuid.nullable().optional(), name: z.string().trim().min(2).max(80), kind: z.enum(['GOODS_RECEIPT', 'STOCK_COUNT', 'WASTE', 'CASH', 'CLEANING', 'GENERAL']), active: z.boolean().optional() }).strict();
const qty = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,12}(\.\d{1,3})?$/.test(v) && Number(v) > 0, 'Miktar sıfırdan büyük, en çok 3 ondalık olmalı');
const DeliveryDto = z
  .object({
    businessId: uuid,
    branchId: uuid,
    warehouseId: uuid.nullable().optional(),
    counterpartyId: uuid,
    waybillNo: z.string().trim().min(1).max(60),
    waybillDate: isoDate,
    expectedDate: isoDate,
    lines: z.array(z.object({ name: z.string().trim().min(1).max(200), unit: z.string().trim().max(20).nullable().optional(), quantity: qty, itemId: uuid.nullable().optional() }).strict()).min(1).max(200),
  })
  .strict();

/**
 * Ara paket 09.24–09.29 merkez tarafı (Personel › Mobil personel): şube özellik anahtarları ve konum ayarı, kişisel
 * telefonlar, mesai talepleri, sorumluluk şablonları, kişinin sorumluluk/zimmet listesi ve beklenen teslimatlar.
 * Konum ayarı ve özellik anahtarı değişiklikleri denetim kaydına yazılır. Patron ve şube rolleri kapalıdır.
 */
@Controller('personel/mobil')
@Roles('CENTER_ADMIN')
export class MobileCenterController {
  constructor(
    private readonly db: PrismaService,
    private readonly mobile: MobileService,
    private readonly work: StaffWorkService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private today() {
    return core.todayInTz(this.config.APP_TIMEZONE);
  }

  private manage(ctx: AuthContext) {
    if (!hasPermission(ctx, 'manage_users')) throw new ForbiddenException({ message: 'Bu işlem kullanıcı yönetimi izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'manage_users' } });
  }

  private async branchesInScope(tx: Tx, ctx: AuthContext) {
    const out: { id: string; name: string; businessId: string }[] = [];
    for (const b of await tx.branch.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } })) {
      const biz = await businessOfBranch(tx, b.id, this.today());
      if (biz && inScope(ctx.scope, biz, b.id)) out.push({ ...b, businessId: biz });
    }
    return out;
  }

  private async ownEmployee(tx: Tx, ctx: AuthContext, id: string) {
    const e = await tx.employee.findUnique({ where: { id } });
    if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
    return e;
  }

  // ------------------------------------------------------------ özet ve şube ayarları

  @Get()
  overview(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const branches = await this.branchesInScope(tx, ctx);
      const settings = await tx.branchSetting.findMany({ where: { branchId: { in: branches.map((b) => b.id) } } });
      const emps = await tx.employee.findMany({ where: { active: true, branchId: { in: branches.map((b) => b.id) } }, select: { id: true, fullName: true, branchId: true, userId: true, businessId: true } });
      const visible = emps.filter((e) => inScope(ctx.scope, e.businessId, e.branchId));
      const userIds = visible.map((e) => e.userId).filter(Boolean) as string[];
      const devices = await tx.personalDevice.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: 'desc' } });
      const pendingCorr = await tx.workCorrection.count({ where: { status: 'PENDING', branchId: { in: branches.map((b) => b.id) } } });
      const flagged = await tx.workRecord.count({ where: { reviewFlag: { not: null }, centerCheckedAt: null, branchId: { in: branches.map((b) => b.id) } } });
      const bname = new Map(branches.map((b) => [b.id, b.name]));
      return {
        branches: branches.map((b) => {
          const s = settings.find((x) => x.branchId === b.id);
          return { id: b.id, name: b.name, staffMobileEnabled: !!s?.staffMobileEnabled, geoClockEnabled: !!s?.geoClockEnabled, geoLat: s?.geoLat != null ? Number(s.geoLat) : null, geoLng: s?.geoLng != null ? Number(s.geoLng) : null, geoRadiusM: s?.geoRadiusM ?? core.GEO_DEFAULTS.radiusM, geoMaxAccuracyM: s?.geoMaxAccuracyM ?? core.GEO_DEFAULTS.maxAccuracyM, geoMaxAgeSec: s?.geoMaxAgeSec ?? core.GEO_DEFAULTS.maxAgeSec, geoCheckOnEnd: s?.geoCheckOnEnd ?? true, tasksEnabled: !!s?.tasksEnabled };
        }),
        people: visible
          .map((e) => {
            const ds = e.userId ? devices.filter((d) => d.userId === e.userId) : [];
            const active = ds.find((d) => d.status === 'ACTIVE');
            const pending = ds.find((d) => d.status === 'PENDING');
            return { employeeId: e.id, name: e.fullName, branchName: bname.get(e.branchId ?? '') ?? '—', hasAccount: !!e.userId, active: active ? this.mobile.deviceView(active) : null, pending: pending ? this.mobile.deviceView(pending) : null, history: ds.filter((d) => d !== active && d !== pending && d.status !== 'CODE_ISSUED').slice(0, 5).map((d) => this.mobile.deviceView(d)) };
          })
          .sort((a, b) => Number(!!b.pending) - Number(!!a.pending) || a.name.localeCompare(b.name, 'tr')),
        pendingDevices: visible.filter((e) => devices.some((d) => d.userId === e.userId && d.status === 'PENDING')).length,
        pendingCorrections: pendingCorr,
        flaggedRecords: flagged,
      };
    });
  }

  /** Şube ayarı: koordinat eksik/geçersizse konumlu mesai açılmaz; her değişiklik önceki ve yeni değerle denetime yazılır */
  @Put('ayarlar/:branchId')
  saveSettings(@Auth() ctx: AuthContext, @Param('branchId') branchId: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(branchId);
    const d = SettingsDto.parse(body);
    if ((d.geoLat == null) !== (d.geoLng == null)) throw new DomainError('Enlem ve boylamı birlikte girin', 'GEO_COORD');
    if (d.geoLat != null && !core.validCoord(d.geoLat, d.geoLng)) throw new DomainError('Koordinat geçersiz', 'GEO_COORD');
    if (d.geoClockEnabled && d.geoLat == null) throw new DomainError('Konumlu mesai için şube koordinatını girin', 'GEO_COORD_REQUIRED');
    if (d.geoClockEnabled && !d.staffMobileEnabled) throw new DomainError('Konumlu mesai için önce personel panelini açın', 'MOBILE_REQUIRED');
    return this.db.tx(ctx, async (tx) => {
      if (!(await this.branchesInScope(tx, ctx)).some((b) => b.id === branchId)) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
      const old = await tx.branchSetting.findFirst({ where: { branchId } });
      const data = { ...d, geoLat: d.geoLat != null ? d.geoLat.toFixed(6) : null, geoLng: d.geoLng != null ? d.geoLng.toFixed(6) : null, updatedById: ctx.userId, updatedAt: new Date() };
      await tx.branchSetting.upsert({ where: { tenantId_branchId: { tenantId: ctx.tenantId, branchId } }, create: { tenantId: ctx.tenantId, branchId, ...data }, update: data });
      const before = old ? { staffMobileEnabled: old.staffMobileEnabled, geoClockEnabled: old.geoClockEnabled, geoLat: old.geoLat?.toFixed(6) ?? null, geoLng: old.geoLng?.toFixed(6) ?? null, geoRadiusM: old.geoRadiusM, geoMaxAccuracyM: old.geoMaxAccuracyM, geoMaxAgeSec: old.geoMaxAgeSec, geoCheckOnEnd: old.geoCheckOnEnd, tasksEnabled: old.tasksEnabled } : null;
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_setting.staff_mobile', entity: 'branch', entityId: branchId, data: { before, after: { ...d, geoLat: data.geoLat, geoLng: data.geoLng } } } });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ kişisel telefonlar

  @Post('cihazlar/kod')
  @HttpCode(201)
  code(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.manage(ctx);
    const { employeeId } = z.object({ employeeId: uuid }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => this.mobile.issueCode(tx, ctx, await this.ownEmployee(tx, ctx, employeeId)));
  }

  private async ownDevice(tx: Tx, ctx: AuthContext, id: string) {
    const d = await tx.personalDevice.findUnique({ where: { id } });
    if (!d) throw new NotFoundException({ message: 'Telefon kaydı bulunamadı', code: 'NOT_FOUND' });
    await this.ownEmployee(tx, ctx, d.employeeId);
    return d;
  }

  @Post('cihazlar/:id/onayla')
  @HttpCode(200)
  approve(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      await this.ownDevice(tx, ctx, id);
      return this.mobile.decideDevice(tx, ctx, id, 'APPROVE');
    });
  }

  @Post('cihazlar/:id/reddet')
  @HttpCode(200)
  reject(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      await this.ownDevice(tx, ctx, id);
      return this.mobile.decideDevice(tx, ctx, id, 'REJECT');
    });
  }

  /** Kayıp telefon hemen iptal edilir (kapsamdaki merkez yöneticisi; kullanıcı yönetimi izni beklemez) */
  @Post('cihazlar/:id/iptal')
  @HttpCode(200)
  revoke(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const { reason } = z.object({ reason: z.enum(['LOST', 'LEFT', 'MANUAL']) }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.ownDevice(tx, ctx, id);
      return this.mobile.decideDevice(tx, ctx, id, 'REVOKE', reason);
    });
  }

  // ------------------------------------------------------------ mesai talepleri ve plandan farklı kayıtlar

  @Get('talepler')
  corrections(@Auth() ctx: AuthContext, @Query() q: unknown) {
    const { durum } = z.object({ durum: z.enum(['PENDING', 'ALL']).optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const branches = await this.branchesInScope(tx, ctx);
      const ids = branches.map((b) => b.id);
      const rows = await tx.workCorrection.findMany({ where: { branchId: { in: ids }, ...(durum === 'ALL' ? {} : { status: 'PENDING' }) }, orderBy: { requestedAt: 'desc' }, take: 200 });
      const emps = await tx.employee.findMany({ where: { id: { in: rows.map((r) => r.employeeId) } }, select: { id: true, fullName: true, userId: true } });
      const names = new Map<string, string>(emps.map((x) => [x.id, x.fullName]));
      // Yönetici adına açılan talepleri işaretle
      const reqUsers = await tx.user.findMany({ where: { id: { in: rows.map((r) => r.requestedById) } }, select: { id: true, permissions: true, name: true } });
      for (const u of reqUsers) if (u.permissions.includes('branch_manager')) names.set(`u:${u.id}`, u.name);
      const flagged = await tx.workRecord.findMany({ where: { reviewFlag: { not: null }, centerCheckedAt: null, branchId: { in: ids } }, orderBy: { workDate: 'desc' }, take: 100 });
      const fnames = new Map((await tx.employee.findMany({ where: { id: { in: flagged.map((r) => r.employeeId) } }, select: { id: true, fullName: true } })).map((x) => [x.id, x.fullName]));
      const bname = new Map(branches.map((b) => [b.id, b.name]));
      return {
        items: rows.map((c) => ({ ...this.mobile.correctionView(c, names), branchName: bname.get(c.branchId) ?? '—', canDecide: c.status === 'PENDING' && c.requestedById !== ctx.userId && emps.find((x) => x.id === c.employeeId)?.userId !== ctx.userId })),
        flagged: flagged.map((r) => ({ id: r.id, employeeName: fnames.get(r.employeeId) ?? '—', branchName: bname.get(r.branchId) ?? '—', date: fmtDate(r.workDate), start: fromTs(r.actualStart), end: fromTs(r.actualEnd), flag: r.reviewFlag, flagLabel: REVIEW_FLAG_LABEL[r.reviewFlag!], source: r.source })),
      };
    });
  }

  @Post('talepler/:id/karar')
  @HttpCode(200)
  decide(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = DecisionDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.workCorrection.findUnique({ where: { id } });
      if (!c || !(await this.branchesInScope(tx, ctx)).some((b) => b.id === c.branchId)) throw new NotFoundException({ message: 'Talep bulunamadı', code: 'NOT_FOUND' });
      return this.mobile.decideCorrection(tx, ctx, id, d.approve, d.note || null, null);
    });
  }

  // ------------------------------------------------------------ sorumluluk şablonları ve kişi sorumlulukları

  @Get('sablonlar')
  templates(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const roles = await tx.jobRole.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
      const tpl = await this.work.templates(tx);
      return {
        roles: roles.map((r) => ({ id: r.id, name: r.name, templates: tpl.filter((t) => t.jobRoleId === r.id), suggestions: core.suggestResponsibilities(r.name).filter((s) => !tpl.some((t) => t.jobRoleId === r.id && t.name.toLocaleLowerCase('tr-TR') === s.name.toLocaleLowerCase('tr-TR'))).map((s) => ({ ...s, kindLabel: core.RESPONSIBILITY_KIND_LABEL[s.kind] })) })),
        general: tpl.filter((t) => !t.jobRoleId),
        kinds: Object.entries(core.RESPONSIBILITY_KIND_LABEL).map(([value, label]) => ({ value, label })),
      };
    });
  }

  @Post('sablonlar')
  @HttpCode(201)
  saveTemplate(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.manage(ctx);
    const d = TemplateDto.parse(body);
    return this.db.tx(ctx, (tx) => this.work.saveTemplate(tx, ctx, d));
  }

  @Get('kisi/:id/sorumluluklar')
  responsibilities(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.ownEmployee(tx, ctx, id);
      return { name: e.fullName, ...(await this.work.responsibilitiesOf(tx, e)), suggestions: await this.work.suggestionsFor(tx, e), kinds: Object.entries(core.RESPONSIBILITY_KIND_LABEL).map(([value, label]) => ({ value, label })) };
    });
  }

  @Post('kisi/:id/sorumluluklar')
  @HttpCode(201)
  addResp(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = RespDto.parse(body);
    return this.db.tx(ctx, async (tx) => this.work.addResponsibility(tx, ctx, await this.ownEmployee(tx, ctx, id), d));
  }

  @Delete('kisi/:id/sorumluluklar/:rid')
  endResp(@Auth() ctx: AuthContext, @Param('id') id: string, @Param('rid') rid: string) {
    uuid.parse(id);
    uuid.parse(rid);
    return this.db.tx(ctx, async (tx) => {
      await this.ownEmployee(tx, ctx, id);
      return this.work.endResponsibility(tx, ctx, id, rid);
    });
  }

  @Post('kisi/:id/zimmet')
  @HttpCode(201)
  addCustody(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = CustodyDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.ownEmployee(tx, ctx, id);
      return this.work.addCustody(tx, ctx, id, d.name);
    });
  }

  @Put('kisi/:id/zimmet/:zid')
  renameCustody(@Auth() ctx: AuthContext, @Param('id') id: string, @Param('zid') zid: string, @Body() body: unknown) {
    uuid.parse(id);
    uuid.parse(zid);
    const d = CustodyDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.ownEmployee(tx, ctx, id);
      return this.work.renameCustody(tx, ctx, id, zid, d.name);
    });
  }

  @Delete('kisi/:id/zimmet/:zid')
  removeCustody(@Auth() ctx: AuthContext, @Param('id') id: string, @Param('zid') zid: string) {
    uuid.parse(id);
    uuid.parse(zid);
    return this.db.tx(ctx, async (tx) => {
      await this.ownEmployee(tx, ctx, id);
      return this.work.removeCustody(tx, ctx, id, zid);
    });
  }
}

/** Beklenen teslimat (merkez ekibi: yönetici ve finans çalışanı, kapsam içinde) */
@Controller('mal-kabul/beklenen')
@CenterStaff()
export class ExpectedDeliveryController {
  constructor(
    private readonly db: PrismaService,
    private readonly work: StaffWorkService,
  ) {}

  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const rows = (await tx.expectedDelivery.findMany({ orderBy: [{ expectedDate: 'desc' }], take: 200 })).filter((r) => inScope(ctx.scope, r.businessId, r.branchId));
      const cps = new Map((await tx.counterparty.findMany({ where: { id: { in: rows.map((r) => r.counterpartyId) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
      const brs = new Map((await tx.branch.findMany({ where: { id: { in: rows.map((r) => r.branchId) } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
      const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId: { in: rows.map((r) => r.id) } }, orderBy: { lineNo: 'asc' } });
      return rows.map((r) => ({
        id: r.id,
        status: r.status,
        statusLabel: r.status === 'EXPECTED' ? 'Bekleniyor' : r.status === 'RECEIVED' ? 'Teslim alındı' : 'İptal',
        supplier: cps.get(r.counterpartyId) ?? '—',
        branchName: brs.get(r.branchId) ?? '—',
        waybillNo: r.waybillNo,
        expectedDate: fmtDate(r.expectedDate),
        receiptId: r.receiptId,
        lines: lines.filter((l) => l.deliveryId === r.id).map((l) => ({ name: l.name, unit: l.unit, expected: l.expectedQty.toFixed(3), received: l.receivedQty?.toFixed(3) ?? null })),
      }));
    });
  }

  @Post()
  @HttpCode(201)
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = DeliveryDto.parse(body);
    if (!inScope(ctx.scope, d.businessId, d.branchId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
    return this.db.tx(ctx, (tx) => this.work.createDelivery(tx, ctx, d));
  }

  @Post(':id/iptal')
  @HttpCode(200)
  cancel(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const d = await tx.expectedDelivery.findUnique({ where: { id } });
      if (!d || !inScope(ctx.scope, d.businessId, d.branchId)) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
      return this.work.cancelDelivery(tx, ctx, id);
    });
  }
}
