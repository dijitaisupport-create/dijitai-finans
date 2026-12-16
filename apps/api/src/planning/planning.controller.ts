import { Body, Controller, Delete, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness, hasPermission } from '../auth/context';
import { PlanningService } from './planning.service';

const pctN = z.coerce.number().min(-100).max(1000);
const amt = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^-?\d{1,15}(\.\d{1,2})?$/.test(v), 'Tutar en fazla 2 ondalıklı olmalı');
const pos = amt.refine((v) => !v.startsWith('-'), 'Tutar negatif olamaz');
const ParamsDto = z.object({
  salaryIncreasePct: pctN.optional(),
  rentIncreasePct: pctN.optional(),
  salesChangePct: pctN.optional(),
  priceChangePct: pctN.optional(),
  investment: pos.optional(),
  newBranch: z.object({ revenue: pos, fixedCosts: pos, startMonth: z.coerce.number().int().min(1).max(36), investment: pos.optional() }).nullable().optional(),
  closeBranch: z.object({ revenue: pos, variableCosts: pos, fixedCosts: pos, fromMonth: z.coerce.number().int().min(1).max(36) }).nullable().optional(),
  months: z.coerce.number().int().min(1).max(36).optional(),
  /** Taban değerlerin elle değiştirilmesi (gerçek kayıtlar değişmez) */
  base: z.object({ revenue: pos, variableCosts: pos, salaries: pos, rent: pos, otherFixed: pos, openingCash: amt }).partial().optional(),
});
const ScenarioDto = z.object({ name: z.string().trim().min(2).max(80), businessId: uuid.nullable().optional(), params: ParamsDto });
const Filter = z.object({ businessId: uuid.optional(), branchId: uuid.optional() });

/**
 * Finansal planlama uçları (merkez ekibi). Patron ve şube rolleri erişemez; patron yalnız Patron Özeti toplamlarını görür.
 * Senaryolar yalnız plan_scenario tablosuna yazılır, defter kayıtlarına dokunmaz.
 */
@Controller('planlama')
export class PlanningController {
  constructor(
    private readonly db: PrismaService,
    private readonly plan: PlanningService,
  ) {}

  @CenterStaff()
  @Get('durum')
  status(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    return this.plan.status(ctx, Filter.parse(q));
  }

  @CenterStaff()
  @Get('takvim')
  calendar(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = Filter.extend({ view: z.enum(['day', 'week', 'month']).default('day'), days: z.coerce.number().int().min(7).max(366).optional() }).parse(q);
    return this.plan.calendar(ctx, f);
  }

  @CenterStaff()
  @Get('basabas')
  breakEven(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = Filter.extend({ month: month.optional(), by: z.enum(['business', 'branch']).default('business') }).parse(q);
    return this.plan.breakEven(ctx, { ...f, month: f.month ?? core.todayInTz().slice(0, 7) });
  }

  @CenterStaff()
  @Get('maliyet-davranisi')
  behaviors(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const [rows, cats] = await Promise.all([tx.costBehavior.findMany(), tx.expenseCategory.findMany({ where: { active: true, kind: 'OPEX' }, select: { name: true }, orderBy: { name: 'asc' } })]);
      const set = new Map(rows.map((r) => [r.category.toLocaleLowerCase('tr-TR'), r.behavior]));
      return { items: cats.map((c) => { const b = set.get(c.name.toLocaleLowerCase('tr-TR')); return { category: c.name, behavior: b ?? (c.name.toLocaleLowerCase('tr-TR') === 'pos komisyonu' ? 'VARIABLE' : 'FIXED'), defined: !!b }; }), editable: ctx.role === 'CENTER_ADMIN' };
    });
  }

  @Roles('CENTER_ADMIN')
  @Put('maliyet-davranisi')
  setBehaviors(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = z.object({ items: z.array(z.object({ category: z.string().trim().min(1).max(60), behavior: z.enum(['FIXED', 'VARIABLE']) })).min(1).max(300) }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      for (const i of dto.items) await tx.costBehavior.upsert({ where: { tenantId_category: { tenantId: ctx.tenantId, category: i.category } }, create: { tenantId: ctx.tenantId, category: i.category, behavior: i.behavior, updatedById: ctx.userId }, update: { behavior: i.behavior, updatedById: ctx.userId, updatedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'plan.cost_behavior', entity: 'cost_behavior', entityId: null, data: { count: dto.items.length } } });
      return { saved: dto.items.length };
    });
  }

  @CenterStaff()
  @Get('karsilastirma')
  compare(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = Filter.extend({ preset: z.enum(['today', 'yesterday', 'week', 'month', 'last_year', 'last3', 'last6', 'last12', 'custom']).default('month'), from: isoDate.optional(), to: isoDate.optional(), by: z.enum(['business', 'branch']).default('business') }).parse(q);
    if (f.preset === 'custom' && (!f.from || !f.to)) throw new DomainError('Özel aralık için başlangıç ve bitiş tarihini seçin', 'RANGE');
    return this.plan.compare(ctx, f);
  }

  // ------------------------------------------------------------ Senaryolar

  @CenterStaff()
  @Get('senaryo-tabani')
  base(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    return this.plan.scenarioBase(ctx, z.object({ businessId: uuid.optional() }).parse(q));
  }

  @CenterStaff()
  @Get('senaryolar')
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const rows = (await tx.planScenario.findMany({ where: { archived: false }, orderBy: { updatedAt: 'desc' } })).filter((s) => !s.businessId || canSeeBusiness(ctx.scope, s.businessId));
      return { items: rows.map((s) => ({ id: s.id, name: s.name, businessId: s.businessId, params: s.params, updatedAt: s.updatedAt })) };
    });
  }

  @CenterStaff()
  @Post('senaryolar')
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = this.check(ctx, ScenarioDto.parse(body));
    return this.db.tx(ctx, async (tx) => {
      const s = await tx.planScenario.create({ data: { tenantId: ctx.tenantId, name: dto.name, businessId: dto.businessId ?? null, params: dto.params, createdById: ctx.userId } });
      return { id: s.id };
    });
  }

  @CenterStaff()
  @Put('senaryolar/:id')
  update(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = this.check(ctx, ScenarioDto.parse(body));
    return this.db.tx(ctx, async (tx) => {
      await this.load(tx, ctx, id);
      await tx.planScenario.update({ where: { id }, data: { name: dto.name, businessId: dto.businessId ?? null, params: dto.params, updatedAt: new Date() } });
      return { ok: true };
    });
  }

  /** Senaryo arşivlenir (silinmez); gerçek kayıtlarla ilgisi yoktur */
  @CenterStaff()
  @Delete('senaryolar/:id')
  archive(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      await this.load(tx, ctx, id);
      await tx.planScenario.update({ where: { id }, data: { archived: true, updatedAt: new Date() } });
      return { ok: true };
    });
  }

  /** Senaryo hesabı: kayıtlı senaryolar ve/veya kaydedilmemiş parametreler; mevcut durum (değişiklik yok) her zaman ilk satırdır */
  @CenterStaff()
  @Post('senaryolar/hesapla')
  async simulate(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = z.object({ businessId: uuid.nullable().optional(), ids: z.array(uuid).max(6).default([]), drafts: z.array(z.object({ name: z.string().trim().min(1).max(80), params: ParamsDto })).max(6).default([]), months: z.coerce.number().int().min(1).max(36).default(12) }).parse(body);
    if (dto.ids.length + dto.drafts.length === 0) throw new DomainError('Karşılaştırılacak en az bir senaryo seçin', 'EMPTY');
    if (dto.ids.length + dto.drafts.length > 6) throw new DomainError('En fazla 6 senaryo karşılaştırılabilir', 'TOO_MANY');
    const baseInfo = await this.plan.scenarioBase(ctx, { businessId: dto.businessId ?? undefined });
    const saved = dto.ids.length ? await this.db.tx(ctx, (tx) => tx.planScenario.findMany({ where: { id: { in: dto.ids }, archived: false } })) : [];
    const visible = saved.filter((s) => !s.businessId || canSeeBusiness(ctx.scope, s.businessId));
    if (visible.length !== dto.ids.length) throw new NotFoundException({ message: 'Senaryo bulunamadı', code: 'NOT_FOUND' });
    const list = [
      ...visible.map((s) => ({ id: s.id as string | null, name: s.name, params: ParamsDto.parse(s.params) })),
      ...dto.drafts.map((d) => ({ id: null as string | null, name: d.name, params: d.params })),
    ];
    const run = (p: z.infer<typeof ParamsDto>) => {
      if (p.salaryIncreasePct && !baseInfo.salarySeparated) throw new DomainError('Maaş artışı senaryosu bordro izni gerektirir', 'PERMISSION_REQUIRED', 403);
      const base = { ...baseInfo.base, ...(p.base ?? {}) };
      return this.plan.simulate(base, { ...p, months: p.months ?? dto.months });
    };
    const baseline = this.plan.simulate(baseInfo.base, { months: dto.months });
    // Mevcut duruma göre fark sunucuda kesin ondalıkla hesaplanır
    const vs = (r: ReturnType<typeof run>) => ({ result: core.money(r.totals.result).minus(baseline.totals.result).toFixed(2), endCash: core.money(r.totals.endCash).minus(baseline.totals.endCash).toFixed(2) });
    return {
      base: baseInfo,
      months: dto.months,
      results: [{ id: null, name: 'Mevcut durum', baseline: true, ...baseline, vsBaseline: null }, ...list.map((s) => { const r = run(s.params); return { id: s.id, name: s.name, baseline: false, params: s.params, ...r, vsBaseline: vs(r) }; })],
      note: 'Simülasyon gerçek finansal kayıtları değiştirmez. Taban son 3 tamamlanmış ayın ortalamasıdır; KDV hariç, tahakkuk esaslı.',
    };
  }

  private check(ctx: AuthContext, dto: z.infer<typeof ScenarioDto>) {
    if (dto.businessId && !canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
    if (dto.params.salaryIncreasePct && !hasPermission(ctx, 'payroll')) throw new DomainError('Maaş artışı senaryosu bordro izni gerektirir', 'PERMISSION_REQUIRED', 403);
    return dto;
  }

  private async load(tx: Parameters<Parameters<PrismaService['tx']>[1]>[0], ctx: AuthContext, id: string) {
    const s = await tx.planScenario.findUnique({ where: { id } });
    if (!s || s.archived || (s.businessId && !canSeeBusiness(ctx.scope, s.businessId))) throw new NotFoundException({ message: 'Senaryo bulunamadı', code: 'NOT_FOUND' });
    return s;
  }
}
