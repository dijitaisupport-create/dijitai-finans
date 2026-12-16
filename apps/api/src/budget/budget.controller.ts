import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { month, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness, inScope } from '../auth/context';

const nonNeg = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Tutar sıfır veya pozitif, en fazla 2 ondalıklı olmalı');
const SaveDto = z.object({
  businessId: uuid,
  branchId: uuid.nullable().optional(),
  month,
  lines: z.array(z.object({ kind: z.enum(['REVENUE', 'OPEX', 'COGS']), category: z.string().trim().max(60).default(''), amount: nonNeg.nullable() })).max(300),
});
const CopyDto = z.object({ businessId: uuid, branchId: uuid.nullable().optional(), fromMonth: month, toMonth: month });
const AnnualDto = z.object({
  businessId: uuid,
  branchId: uuid.nullable().optional(),
  year: z.number().int().min(2020).max(2100),
  /** EQUAL: yıllık tutar 12 aya eşit bölünür (kuruş farkı son aya); MONTHLY: her ay aynı tutar */
  mode: z.enum(['EQUAL', 'MONTHLY']).default('EQUAL'),
  lines: z.array(z.object({ kind: z.enum(['REVENUE', 'OPEX', 'COGS']), category: z.string().trim().max(60).default(''), amount: nonNeg })).min(1).max(300),
});
const ViewQ = z.object({ month: month.optional(), businessId: uuid.optional(), branchId: uuid.optional() });

const key = (kind: string, category: string) => `${kind}|${category.toLocaleLowerCase('tr-TR')}`;

/**
 * Bütçe ve gerçekleşen. Hedef işletme + ay + kalem bazındadır; gerçekleşen tutarlar aynı aydaki tahakkuk esaslı
 * defter satırlarından (net satış, maliyet, gider kalemleri) gelir. Bütçe finansal kayıt üretmez.
 * Şube kapsamlı kullanıcı işletme bütçesini göremez (tüm işletmenin gerçekleşeni kapsam dışı satır içerir).
 */
@Controller('butce')
export class BudgetController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  view(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = ViewQ.parse(q);
    const today = core.todayInTz();
    const m = f.month ?? today.slice(0, 7);
    return this.db.tx(ctx, async (tx) => {
      const sc = await this.scope(tx, ctx, f.businessId, f.branchId);
      return { month: m, businessId: f.businessId ?? null, branchId: f.branchId ?? null, editable: !!f.businessId && ctx.role === 'CENTER_ADMIN', ...(await budgetCompare(tx, sc.businessIds, m, f.branchId ?? null, today)) };
    });
  }

  /** Yıllık görünüm: 12 ayın bütçe ve gerçekleşeni, yıl toplamı ve yıl sonu beklentisi */
  @CenterStaff()
  @Get('yil')
  year(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ year: z.coerce.number().int().min(2020).max(2100).optional(), businessId: uuid.optional(), branchId: uuid.optional() }).parse(q);
    const today = core.todayInTz();
    const y = f.year ?? Number(today.slice(0, 4));
    return this.db.tx(ctx, async (tx) => {
      const sc = await this.scope(tx, ctx, f.businessId, f.branchId);
      const months: { month: string; state: 'closed' | 'current' | 'future'; totals: Awaited<ReturnType<typeof budgetCompare>>['totals']; hasBudget: boolean }[] = [];
      for (let i = 1; i <= 12; i++) {
        const m = `${y}-${String(i).padStart(2, '0')}`;
        const c = await budgetCompare(tx, sc.businessIds, m, f.branchId ?? null, today);
        months.push({ month: m, state: m < today.slice(0, 7) ? 'closed' : m === today.slice(0, 7) ? 'current' : 'future', totals: c.totals, hasBudget: c.hasBudget });
      }
      const sum = (k: 'revenue' | 'expenses' | 'result', f2: 'budget' | 'actual', filter: (x: (typeof months)[number]) => boolean = () => true) => {
        const xs = months.filter(filter).map((x) => x.totals[k][f2]);
        return xs.every((v) => v === null) ? null : xs.reduce((s2, v) => s2.plus(v ?? 0), core.money(0)).toFixed(2);
      };
      // Yıl sonu beklentisi: gerçekleşen (geçen aylar + bu ayın beklenen ay sonu) + gelecek ayların bütçesi; bütçe yoksa tahmin yapılmaz
      const expected = (k: 'revenue' | 'expenses') => {
        let t = core.money(0);
        for (const x of months) {
          if (x.state === 'closed') t = t.plus(x.totals[k].actual);
          else if (x.state === 'current') t = t.plus(x.totals[k].expectedMonthEnd ?? x.totals[k].actual);
          else if (x.totals[k].budget === null) return null;
          else t = t.plus(x.totals[k].budget!);
        }
        return t.toFixed(2);
      };
      const er = expected('revenue');
      const ee = expected('expenses');
      return {
        year: y, businessId: f.businessId ?? null, branchId: f.branchId ?? null, months,
        totals: {
          revenue: { budget: sum('revenue', 'budget'), actual: sum('revenue', 'actual'), expectedYearEnd: er },
          expenses: { budget: sum('expenses', 'budget'), actual: sum('expenses', 'actual'), expectedYearEnd: ee },
          result: { budget: sum('result', 'budget'), actual: sum('result', 'actual'), expectedYearEnd: er !== null && ee !== null ? core.money(er).minus(ee).toFixed(2) : null },
        },
      };
    });
  }

  /** Yıllık bütçe girişi: kalem başına yıllık tutar 12 aya dağıtılır (girilmiş aylar güncellenir) */
  @Roles('CENTER_ADMIN')
  @Put('yillik')
  annual(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = AnnualDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.scope(tx, ctx, dto.businessId, dto.branchId ?? undefined);
      let written = 0;
      for (const l of dto.lines) {
        const category = l.kind === 'REVENUE' ? '' : l.category;
        if (l.kind !== 'REVENUE' && !category) throw new DomainError('Gider satırında kalem adı gerekli', 'CATEGORY_REQUIRED');
        const total = core.money(l.amount);
        const per = dto.mode === 'EQUAL' ? total.div(12).toDecimalPlaces(2, core.Decimal.ROUND_DOWN) : total;
        for (let i = 1; i <= 12; i++) {
          const amt = dto.mode === 'EQUAL' && i === 12 ? total.minus(per.times(11)) : per;
          await setLine(tx, ctx, { businessId: dto.businessId, branchId: dto.branchId ?? null, month: `${dto.year}-${String(i).padStart(2, '0')}`, kind: l.kind, category }, amt.toFixed(2));
          written++;
        }
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'budget.annual', entity: 'budget', entityId: null, data: { businessId: dto.businessId, branchId: dto.branchId ?? null, year: dto.year, mode: dto.mode, lines: dto.lines.length } } });
      return { written };
    });
  }

  private async scope(tx: Tx, ctx: AuthContext, businessId?: string, branchId?: string) {
    if (branchId) {
      if (!businessId) throw new DomainError('Şube bütçesi için işletmeyi de seçin', 'BUSINESS_REQUIRED');
      const a = await tx.branchAssignment.findFirst({ where: { branchId, businessId, validTo: null } });
      if (!a) throw new DomainError('Şube bu işletmeye bağlı değil', 'INVALID_REFERENCE');
      if (!inScope(ctx.scope, businessId, branchId)) throw new DomainError('Bu şubenin bütçesini görme yetkiniz yok', 'OUT_OF_SCOPE', 403);
      return { businessIds: [businessId] };
    }
    const biz = (await tx.business.findMany({ select: { id: true } })).map((b) => b.id).filter((id) => canSeeBusiness(ctx.scope, id) && (!businessId || id === businessId));
    if (businessId && !biz.length) throw new DomainError('Bu işletmenin bütçesini görme yetkiniz yok', 'OUT_OF_SCOPE', 403);
    return { businessIds: biz };
  }

  @Roles('CENTER_ADMIN')
  @Put()
  save(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = SaveDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      if (dto.branchId) await this.scope(tx, ctx, dto.businessId, dto.branchId);
      let changed = 0;
      for (const l of dto.lines) {
        const category = l.kind === 'REVENUE' ? '' : l.category;
        if (l.kind !== 'REVENUE' && !category) throw new DomainError('Gider satırında kalem adı gerekli', 'CATEGORY_REQUIRED');
        changed += await setLine(tx, ctx, { businessId: dto.businessId, branchId: dto.branchId ?? null, month: dto.month, kind: l.kind, category }, l.amount);
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'budget.save', entity: 'budget', entityId: null, data: { businessId: dto.businessId, branchId: dto.branchId ?? null, month: dto.month, lines: dto.lines.length } } });
      return { changed };
    });
  }

  /** Önceki ayın bütçesini kopyalar; hedef ayda zaten girilmiş satırlara dokunmaz */
  @Roles('CENTER_ADMIN')
  @Post('kopyala')
  copy(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CopyDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      if (dto.fromMonth === dto.toMonth) throw new DomainError('Kaynak ve hedef ay aynı olamaz', 'SAME_MONTH');
      if (dto.branchId) await this.scope(tx, ctx, dto.businessId, dto.branchId);
      const br = dto.branchId ?? null;
      const src = br
        ? await tx.budgetBranchLine.findMany({ where: { businessId: dto.businessId, branchId: br, month: dto.fromMonth } })
        : await tx.budgetLine.findMany({ where: { businessId: dto.businessId, month: dto.fromMonth } });
      if (!src.length) throw new DomainError('Kaynak ayda bütçe yok', 'EMPTY_SOURCE');
      const rows = src.map((s) => ({ tenantId: ctx.tenantId, businessId: dto.businessId, month: dto.toMonth, kind: s.kind, category: s.category, amount: s.amount, updatedById: ctx.userId }));
      const r = br
        ? await tx.budgetBranchLine.createMany({ data: rows.map((x) => ({ ...x, branchId: br })), skipDuplicates: true })
        : await tx.budgetLine.createMany({ data: rows, skipDuplicates: true });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'budget.copy', entity: 'budget', entityId: null, data: { ...dto, copied: r.count } } });
      return { copied: r.count, skipped: src.length - r.count };
    });
  }
}

async function setLine(tx: Tx, ctx: AuthContext, k: { businessId: string; branchId: string | null; month: string; kind: string; category: string }, amount: string | null) {
  const base = { businessId: k.businessId, month: k.month, kind: k.kind, category: k.category };
  if (k.branchId) {
    // Şube bütçesi ayrı tabloda (işletme bütçe tablosunun şeması önceki sürümle uyumlu kalır)
    const where = { ...base, branchId: k.branchId };
    if (amount === null) return (await tx.budgetBranchLine.deleteMany({ where })).count;
    const cur = await tx.budgetBranchLine.findFirst({ where });
    if (cur) await tx.budgetBranchLine.update({ where: { id: cur.id }, data: { amount, updatedById: ctx.userId, updatedAt: new Date() } });
    else await tx.budgetBranchLine.create({ data: { tenantId: ctx.tenantId, ...where, amount, updatedById: ctx.userId } });
    return 1;
  }
  if (amount === null) return (await tx.budgetLine.deleteMany({ where: base })).count;
  const cur = await tx.budgetLine.findFirst({ where: base });
  if (cur) await tx.budgetLine.update({ where: { id: cur.id }, data: { amount, updatedById: ctx.userId, updatedAt: new Date() } });
  else await tx.budgetLine.create({ data: { tenantId: ctx.tenantId, ...base, amount, updatedById: ctx.userId } });
  return 1;
}

/**
 * Bütçe/gerçekleşen. branchId verilirse yalnız o şubenin bütçesi ve şubeye yazılmış satırlar; verilmezse işletme geneli
 * (işletme bütçe satırları + şube bütçeleri toplamı, tüm gerçekleşen). Bu ay için ay sonu beklenen kullanım = gerçekleşen
 * ÷ geçen gün × ayın gün sayısı (gider ve gelir); geçmiş ayda beklenen = gerçekleşen.
 */
export async function budgetCompare(tx: Tx, businessIds: string[], m: string, branchId: string | null = null, today = core.todayInTz()) {
  const [y, mm] = m.split('-').map(Number);
  const from = `${m}-01`;
  const to = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
  const monthDays = mm ? Number(to.slice(8, 10)) : 30;
  const elapsed = m < today.slice(0, 7) ? monthDays : m === today.slice(0, 7) ? Number(today.slice(8, 10)) : 0;
  const budget: { kind: string; category: string; amount: core.Decimal }[] = !businessIds.length
    ? []
    : branchId
      ? await tx.budgetBranchLine.findMany({ where: { businessId: { in: businessIds }, branchId, month: m } })
      : [...(await tx.budgetLine.findMany({ where: { businessId: { in: businessIds }, month: m } })), ...(await tx.budgetBranchLine.findMany({ where: { businessId: { in: businessIds }, month: m } }))];
  const branchCond = branchId ? Prisma.sql`AND "branchId" = ${branchId}::uuid` : Prisma.empty;
  const actual = businessIds.length
    ? await tx.$queryRaw<{ kind: string; category: string | null; amount: core.Decimal }[]>`
        SELECT kind::text AS kind, CASE WHEN kind IN ('REVENUE','CONTRA_REVENUE') THEN '' ELSE COALESCE(category, 'Kalemsiz') END AS category, SUM(amount) AS amount
        FROM journal_line
        WHERE "businessId" = ANY(${businessIds}::uuid[]) AND date BETWEEN ${from}::date AND ${to}::date AND kind IN ('REVENUE','CONTRA_REVENUE','OPEX','COGS') ${branchCond}
        GROUP BY 1, 2`
    : [];
  const cats = await tx.expenseCategory.findMany({ where: { active: true }, select: { name: true, kind: true } });

  const rows = new Map<string, { kind: string; category: string; budget: core.Decimal | null; actual: core.Decimal }>();
  const touch = (kind: string, category: string) => {
    const k = key(kind, category);
    if (!rows.has(k)) rows.set(k, { kind, category, budget: null, actual: core.money(0) });
    return rows.get(k)!;
  };
  touch('REVENUE', '');
  for (const c of cats) touch(c.kind, c.name);
  for (const a of actual) {
    if (a.kind === 'REVENUE' || a.kind === 'CONTRA_REVENUE') {
      const r = touch('REVENUE', '');
      r.actual = r.actual.plus(core.money(a.amount.toString()).neg());
    } else {
      const r = touch(a.kind, a.category ?? 'Kalemsiz');
      r.actual = r.actual.plus(a.amount.toString());
    }
  }
  for (const b of budget) {
    const r = touch(b.kind, b.category);
    r.budget = (r.budget ?? core.money(0)).plus(b.amount.toString());
  }
  const list = [...rows.values()]
    .filter((r) => r.kind === 'REVENUE' || r.budget !== null || !r.actual.isZero() || cats.some((c) => c.kind === r.kind && c.name === r.category))
    .sort((a, b) => (a.kind === b.kind ? a.category.localeCompare(b.category, 'tr') : a.kind === 'REVENUE' ? -1 : b.kind === 'REVENUE' ? 1 : a.kind === 'COGS' ? -1 : 1))
    .map((r) => {
      const exp = projectMonthEnd(r.actual, elapsed, monthDays);
      return {
        kind: r.kind,
        category: r.category,
        budget: r.budget?.toFixed(2) ?? null,
        actual: r.actual.toFixed(2),
        diff: r.budget ? r.actual.minus(r.budget).toFixed(2) : null,
        ratio: r.budget && r.budget.gt(0) ? r.actual.div(r.budget).mul(100).toFixed(0) : null,
        remaining: r.budget ? core.Decimal.max(r.budget.minus(r.actual), 0).toFixed(2) : null,
        overrun: r.budget && r.actual.gt(r.budget) ? r.actual.minus(r.budget).toFixed(2) : null,
        expectedMonthEnd: exp?.toFixed(2) ?? null,
        expectedRatio: exp && r.budget && r.budget.gt(0) ? exp.div(r.budget).mul(100).toFixed(0) : null,
      };
    });
  const sumBy = (f: (r: (typeof list)[number]) => boolean, k: 'budget' | 'actual') => list.filter(f).reduce((s, r) => s.plus(r[k] ?? 0), core.money(0));
  const isExp = (r: { kind: string }) => r.kind !== 'REVENUE';
  const revB = sumBy((r) => r.kind === 'REVENUE', 'budget');
  const revA = sumBy((r) => r.kind === 'REVENUE', 'actual');
  const expB = sumBy(isExp, 'budget');
  const expA = sumBy(isExp, 'actual');
  const hasBudget = budget.length > 0;
  // Bölümde hiç bütçe satırı yoksa toplam bütçe "yok"tur (sıfır gösterilmez); sonuç bütçesi iki bölüm de girilince hesaplanır
  const hasRev = budget.some((b) => b.kind === 'REVENUE');
  const hasExp = budget.some((b) => b.kind !== 'REVENUE');
  const proj = (v: core.Decimal) => projectMonthEnd(v, elapsed, monthDays)?.toFixed(2) ?? null;
  return {
    hasBudget,
    elapsedDays: elapsed,
    monthDays,
    rows: list,
    totals: {
      revenue: { budget: hasRev ? revB.toFixed(2) : null, actual: revA.toFixed(2), expectedMonthEnd: proj(revA) },
      expenses: { budget: hasExp ? expB.toFixed(2) : null, actual: expA.toFixed(2), expectedMonthEnd: proj(expA) },
      result: { budget: hasRev && hasExp ? revB.minus(expB).toFixed(2) : null, actual: revA.minus(expA).toFixed(2), expectedMonthEnd: elapsed ? core.money(proj(revA) ?? 0).minus(proj(expA) ?? 0).toFixed(2) : null },
    },
    unbudgetedActual: list.filter((r) => isExp(r) && r.budget === null && !core.money(r.actual).isZero()).length,
  };
}

/** Ay sonu beklenen: bu ay için doğrusal (gerçekleşen ÷ geçen gün × ay günü), geçmiş ayda gerçekleşen, gelecek ayda yok */
function projectMonthEnd(actual: core.Decimal, elapsed: number, monthDays: number): core.Decimal | null {
  if (!elapsed) return null;
  if (elapsed >= monthDays) return actual;
  return actual.div(elapsed).times(monthDays).toDecimalPlaces(2);
}
