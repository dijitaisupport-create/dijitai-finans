import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { month, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';

const nonNeg = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Tutar sıfır veya pozitif, en fazla 2 ondalıklı olmalı');
const SaveDto = z.object({
  businessId: uuid,
  month,
  lines: z.array(z.object({ kind: z.enum(['REVENUE', 'OPEX', 'COGS']), category: z.string().trim().max(60).default(''), amount: nonNeg.nullable() })).max(300),
});
const CopyDto = z.object({ businessId: uuid, fromMonth: month, toMonth: month });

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
    const f = z.object({ month: month.optional(), businessId: uuid.optional() }).parse(q);
    const m = f.month ?? core.todayInTz().slice(0, 7);
    return this.db.tx(ctx, async (tx) => {
      const biz = (await tx.business.findMany({ select: { id: true } })).map((b) => b.id).filter((id) => canSeeBusiness(ctx.scope, id) && (!f.businessId || id === f.businessId));
      if (f.businessId && !biz.length) throw new DomainError('Bu işletmenin bütçesini görme yetkiniz yok', 'OUT_OF_SCOPE', 403);
      return { month: m, businessId: f.businessId ?? null, editable: !!f.businessId && ctx.role === 'CENTER_ADMIN', ...(await compare(tx, biz, m)) };
    });
  }

  @Roles('CENTER_ADMIN')
  @Put()
  save(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = SaveDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      let changed = 0;
      for (const l of dto.lines) {
        const category = l.kind === 'REVENUE' ? '' : l.category;
        if (l.kind !== 'REVENUE' && !category) throw new DomainError('Gider satırında kalem adı gerekli', 'CATEGORY_REQUIRED');
        const where = { tenantId: ctx.tenantId, businessId: dto.businessId, month: dto.month, kind: l.kind, category };
        if (l.amount === null) {
          changed += (await tx.budgetLine.deleteMany({ where })).count;
        } else {
          await tx.budgetLine.upsert({
            where: { tenantId_businessId_month_kind_category: where },
            create: { ...where, amount: l.amount, updatedById: ctx.userId },
            update: { amount: l.amount, updatedById: ctx.userId, updatedAt: new Date() },
          });
          changed++;
        }
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'budget.save', entity: 'budget', entityId: null, data: { businessId: dto.businessId, month: dto.month, lines: dto.lines.length } } });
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
      const src = await tx.budgetLine.findMany({ where: { businessId: dto.businessId, month: dto.fromMonth } });
      if (!src.length) throw new DomainError('Kaynak ayda bütçe yok', 'EMPTY_SOURCE');
      const r = await tx.budgetLine.createMany({ data: src.map((s) => ({ tenantId: ctx.tenantId, businessId: dto.businessId, month: dto.toMonth, kind: s.kind, category: s.category, amount: s.amount, updatedById: ctx.userId })), skipDuplicates: true });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'budget.copy', entity: 'budget', entityId: null, data: { ...dto, copied: r.count } } });
      return { copied: r.count, skipped: src.length - r.count };
    });
  }
}

async function compare(tx: Tx, businessIds: string[], m: string) {
  const [y, mm] = m.split('-').map(Number);
  const from = `${m}-01`;
  const to = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
  const budget = businessIds.length ? await tx.budgetLine.findMany({ where: { businessId: { in: businessIds }, month: m } }) : [];
  const actual = businessIds.length
    ? await tx.$queryRaw<{ kind: string; category: string | null; amount: core.Decimal }[]>`
        SELECT kind::text AS kind, CASE WHEN kind IN ('REVENUE','CONTRA_REVENUE') THEN '' ELSE COALESCE(category, 'Kalemsiz') END AS category, SUM(amount) AS amount
        FROM journal_line
        WHERE "businessId" = ANY(${businessIds}::uuid[]) AND date BETWEEN ${from}::date AND ${to}::date AND kind IN ('REVENUE','CONTRA_REVENUE','OPEX','COGS')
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
    .map((r) => ({
      kind: r.kind,
      category: r.category,
      budget: r.budget?.toFixed(2) ?? null,
      actual: r.actual.toFixed(2),
      diff: r.budget ? r.actual.minus(r.budget).toFixed(2) : null,
      ratio: r.budget && r.budget.gt(0) ? r.actual.div(r.budget).mul(100).toFixed(0) : null,
    }));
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
  return {
    hasBudget,
    rows: list,
    totals: {
      revenue: { budget: hasRev ? revB.toFixed(2) : null, actual: revA.toFixed(2) },
      expenses: { budget: hasExp ? expB.toFixed(2) : null, actual: expA.toFixed(2) },
      result: { budget: hasRev && hasExp ? revB.minus(expB).toFixed(2) : null, actual: revA.minus(expA).toFixed(2) },
    },
    unbudgetedActual: list.filter((r) => isExp(r) && r.budget === null && !core.money(r.actual).isZero()).length,
  };
}
