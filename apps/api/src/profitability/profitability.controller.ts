import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { month, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';

const BASIS = ['REVENUE', 'HEADCOUNT', 'EQUAL', 'FIXED'] as const;
const BASIS_LABEL: Record<(typeof BASIS)[number], string> = { REVENUE: 'Net satış payına göre', HEADCOUNT: 'Personel sayısına göre', EQUAL: 'Şubelere eşit', FIXED: 'Sabit oranlarla' };
const RuleDto = z
  .object({
    validFromMonth: month,
    basis: z.enum(BASIS),
    weights: z.record(z.string().uuid(), z.number().min(0).max(100)).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .superRefine((v, c) => {
    if (v.basis === 'FIXED') {
      const sum = Object.values(v.weights ?? {}).reduce((s, x) => s + x, 0);
      if (Math.abs(sum - 100) > 0.001) c.addIssue({ code: 'custom', path: ['weights'], message: 'Sabit oranların toplamı %100 olmalı' });
    }
  });

type Flow = { revenue: core.Decimal; cogs: core.Decimal; opex: core.Decimal };
const zero = (): Flow => ({ revenue: core.money(0), cogs: core.money(0), opex: core.money(0) });
const fx = (d: core.Decimal) => d.toFixed(2);

/**
 * Şube kârlılığı ve ortak gider dağıtımı. Dağıtım yalnız raporda yapılır (defter kaydı yoktur); dağıtım öncesi ve
 * sonrası iki ayrı görünümdür ve toplamları eşittir, üst üste toplanmaz. İşletme düzeyi yetki gerekir; patron erişemez.
 */
@Controller()
export class ProfitabilityController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get('dagitim-kurali/:businessId')
  getRule(@Auth() ctx: AuthContext, @Param('businessId') businessId: string) {
    uuid.parse(businessId);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const rules = await tx.allocationRule.findMany({ where: { businessId }, orderBy: { validFromMonth: 'desc' } });
      return rules.map((r) => ({ validFromMonth: r.validFromMonth, basis: r.basis, basisLabel: BASIS_LABEL[r.basis as keyof typeof BASIS_LABEL], weights: r.weights, note: r.note, updatedAt: r.updatedAt }));
    });
  }

  @Roles('CENTER_ADMIN')
  @Put('dagitim-kurali/:businessId')
  putRule(@Auth() ctx: AuthContext, @Param('businessId') businessId: string, @Body() body: unknown) {
    uuid.parse(businessId);
    const dto = RuleDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      if (dto.basis === 'FIXED') {
        const ids = Object.keys(dto.weights ?? {});
        const ok = await this.branchesOf(tx, businessId, dto.validFromMonth);
        if (ids.some((id) => !ok.includes(id))) throw new DomainError('Oranlar yalnız bu işletmeye bağlı şubeler için girilir', 'INVALID_REFERENCE');
      }
      const data = { basis: dto.basis, weights: dto.basis === 'FIXED' ? (dto.weights as Prisma.InputJsonValue) : Prisma.DbNull, note: dto.note || null, updatedById: ctx.userId, updatedAt: new Date() };
      await tx.allocationRule.upsert({
        where: { tenantId_businessId_validFromMonth: { tenantId: ctx.tenantId, businessId, validFromMonth: dto.validFromMonth } },
        create: { tenantId: ctx.tenantId, businessId, validFromMonth: dto.validFromMonth, ...data },
        update: data,
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'allocation_rule.save', entity: 'allocation_rule', entityId: businessId, data: { validFromMonth: dto.validFromMonth, basis: dto.basis } } });
      return { ok: true };
    });
  }

  @CenterStaff()
  @Get('sube-karliligi')
  report(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ businessId: uuid, month: month.optional() }).parse(q);
    const m = f.month ?? core.todayInTz().slice(0, 7);
    const [y, mm] = m.split('-').map(Number);
    const from = `${m}-01`;
    const to = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, f.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const branches = await this.branchesOf(tx, f.businessId, m);
      const lines = await tx.$queryRaw<{ branchId: string | null; allocation: string | null; kind: string; amount: core.Decimal }[]>`
        SELECT "branchId", allocation, kind::text AS kind, SUM(amount) AS amount FROM journal_line
        WHERE "businessId" = ${f.businessId}::uuid AND date BETWEEN ${from}::date AND ${to}::date AND kind IN ('REVENUE','CONTRA_REVENUE','COGS','OPEX')
        GROUP BY 1, 2, 3`;
      const per = new Map<string, Flow>(branches.map((b) => [b, zero()]));
      const center = zero();
      let centerOnly = core.money(0);
      let unallocated = core.money(0);
      for (const l of lines) {
        const tgt = l.branchId ? (per.get(l.branchId) ?? (per.set(l.branchId, zero()), per.get(l.branchId)!)) : center;
        const a = core.money(l.amount.toString());
        if (l.kind === 'REVENUE' || l.kind === 'CONTRA_REVENUE') tgt.revenue = tgt.revenue.minus(a);
        else if (l.kind === 'COGS') tgt.cogs = tgt.cogs.plus(a);
        else tgt.opex = tgt.opex.plus(a);
        if (!l.branchId && (l.kind === 'COGS' || l.kind === 'OPEX')) {
          if (l.allocation === 'UNALLOCATED') unallocated = unallocated.plus(a);
          else centerOnly = centerOnly.plus(a);
        }
      }
      const pool = center.cogs.plus(center.opex);
      const rule = await tx.allocationRule.findFirst({ where: { businessId: f.businessId, validFromMonth: { lte: m } }, orderBy: { validFromMonth: 'desc' } });
      const ids = [...per.keys()];

      let shares: Map<string, core.Decimal> | null = null;
      let reason: string | null = null;
      if (!rule) reason = 'Bu işletme için dağıtım kuralı tanımlanmadı';
      else if (!ids.length) reason = 'İşletmeye bağlı şube yok';
      else if (pool.isZero()) shares = new Map(ids.map((id) => [id, core.money(0)]));
      else {
        let weights: { key: string; weight: core.Decimal | number }[] = [];
        if (rule.basis === 'EQUAL') weights = ids.map((id) => ({ key: id, weight: 1 }));
        else if (rule.basis === 'REVENUE') weights = ids.map((id) => ({ key: id, weight: core.Decimal.max(per.get(id)!.revenue, 0) }));
        else if (rule.basis === 'FIXED') {
          const w = (rule.weights ?? {}) as Record<string, number>;
          weights = ids.map((id) => ({ key: id, weight: w[id] ?? 0 }));
        } else {
          const emps = await tx.employee.findMany({ where: { businessId: f.businessId, branchId: { in: ids } }, select: { branchId: true, startDate: true, endDate: true } });
          const active = emps.filter((e) => (!e.startDate || e.startDate.toISOString().slice(0, 10) <= to) && (!e.endDate || e.endDate.toISOString().slice(0, 10) >= from));
          weights = ids.map((id) => ({ key: id, weight: active.filter((e) => e.branchId === id).length }));
        }
        try {
          shares = core.allocate(pool, weights);
        } catch {
          reason = rule.basis === 'REVENUE' ? 'Şubelerde bu ay net satış yok; ciro payıyla dağıtılamaz' : rule.basis === 'HEADCOUNT' ? 'Şubelerde personel kaydı yok; personel sayısıyla dağıtılamaz' : 'Dağıtım oranları bu ayın şubeleriyle uyuşmuyor';
        }
      }

      const rows = ids.map((id) => {
        const fl = per.get(id)!;
        const direct = fl.revenue.minus(fl.cogs).minus(fl.opex);
        const share = shares?.get(id) ?? null;
        return {
          branchId: id,
          revenue: fx(fl.revenue), cogs: fx(fl.cogs), opex: fx(fl.opex), directResult: fx(direct),
          allocated: share ? fx(share) : null,
          resultAfter: share ? fx(direct.minus(share)) : null,
          // Satış var, maliyet kaydı yok: kâr kesin değildir
          cogsMissing: fl.revenue.gt(0) && fl.cogs.isZero(),
        };
      });
      const totalBefore = rows.reduce((s, r) => s.plus(r.directResult), core.money(0)).plus(center.revenue).minus(pool);
      const totalAfter = shares ? rows.reduce((s, r) => s.plus(r.resultAfter!), core.money(0)).plus(center.revenue) : null;
      return {
        month: m,
        businessId: f.businessId,
        rule: rule ? { validFromMonth: rule.validFromMonth, basis: rule.basis, basisLabel: BASIS_LABEL[rule.basis as keyof typeof BASIS_LABEL] } : null,
        canAllocate: !!shares,
        reason,
        branches: rows,
        center: { revenue: fx(center.revenue), cogs: fx(center.cogs), opex: fx(center.opex), centerCost: fx(centerOnly), unallocatedCost: fx(unallocated), pool: fx(pool) },
        totals: { before: fx(totalBefore), after: totalAfter ? fx(totalAfter) : null },
      };
    });
  }

  /** Ay içinde işletmeye bağlı olan şubeler (dönem çakışması veritabanında engellenir) */
  private async branchesOf(tx: Tx, businessId: string, m: string): Promise<string[]> {
    const [y, mm] = m.split('-').map(Number);
    const from = `${m}-01`;
    const to = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    const rows = await tx.$queryRaw<{ branchId: string }[]>`
      SELECT DISTINCT "branchId" FROM branch_assignment
      WHERE "businessId" = ${businessId}::uuid AND "validFrom" <= ${to}::date AND ("validTo" IS NULL OR "validTo" >= ${from}::date)`;
    return rows.map((r) => r.branchId);
  }
}
