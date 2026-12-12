import { Controller, Get, Query } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeBusiness, scopeFilter } from '../auth/context';

/** Bekleyen POS bu kadar günden eskiyse gecikmiş sayılır (kart satışı genelde ertesi iş günü bankaya geçer). */
const POS_LATE_DAYS = 2;
/** Sayımı eksik günler için geriye bakılan pencere (seçilen gün dahil). */
const COUNT_WINDOW_DAYS = 7;

type Row = { id: string; name: string; kind: string; businessId: string; branchId: string | null; currency: string; opening: string; inflow: string; outflow: string; lines: number };

/**
 * Gün sonu mutabakatı: seçilen gün için kasa (beklenen, sayılan, fark), bekleyen POS (satış, bankaya geçen,
 * bekleyen) ve banka (giriş, çıkış, ekstre kapsamı) tek görünümde. Yalnız okur; sayım ve POS geçişi mevcut uçlarla yapılır.
 */
@Controller('gun-sonu')
export class DayEndController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  view(@Auth() ctx: AuthContext, @Query('date') dateRaw?: string, @Query('businessId') businessRaw?: string) {
    const today = core.todayInTz();
    const date = dateRaw ? isoDate.parse(dateRaw) : today;
    if (date > today) throw new DomainError('Gelecek bir gün için gün sonu yapılamaz', 'FUTURE_DATE');
    const businessId = businessRaw ? uuid.parse(businessRaw) : null;
    if (businessId && !canSeeBusiness(ctx.scope, businessId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
    const windowFrom = core.addDays(date, -(COUNT_WINDOW_DAYS - 1));
    const lateBefore = core.addDays(date, -POS_LATE_DAYS);
    const bizFilter = businessId ? Prisma.sql`a."businessId" = ${businessId}::uuid` : Prisma.sql`TRUE`;

    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<Row[]>`
        SELECT a.id, a.name, a.kind::text, a."businessId", a."branchId", a.currency,
          COALESCE(SUM(l.amount) FILTER (WHERE l.date < ${date}::date), 0)::text opening,
          COALESCE(SUM(l.amount) FILTER (WHERE l.date = ${date}::date AND l.amount > 0), 0)::text inflow,
          COALESCE(-SUM(l.amount) FILTER (WHERE l.date = ${date}::date AND l.amount < 0), 0)::text outflow,
          COUNT(l.id) FILTER (WHERE l.date = ${date}::date)::int lines
        FROM money_account a LEFT JOIN journal_line l ON l."moneyAccountId" = a.id
        WHERE a.active AND a.kind IN ('CASH','POS_PENDING','BANK') AND ${scopeFilter(ctx.scope, 'a')} AND ${bizFilter}
        GROUP BY a.id ORDER BY a."businessId", a."branchId" NULLS FIRST, a.kind, a.name`;
      const cashIds = rows.filter((r) => r.kind === 'CASH').map((r) => r.id);
      const posIds = rows.filter((r) => r.kind === 'POS_PENDING').map((r) => r.id);
      const bizIds = [...new Set(rows.map((r) => r.businessId))];
      const branchIds = [...new Set(rows.map((r) => r.branchId).filter((b): b is string => !!b))];

      const [counts, missing, posLines, sources, businesses, branches] = await Promise.all([
        tx.cashCount.findMany({ where: { moneyAccountId: { in: cashIds }, date: dateOf(date) } }),
        cashIds.length
          ? tx.$queryRaw<{ id: string; days: Date[] }[]>`
              SELECT l."moneyAccountId" id, array_agg(DISTINCT l.date ORDER BY l.date) days
              FROM journal_line l
              WHERE l."moneyAccountId" = ANY(${cashIds}::uuid[]) AND l.date BETWEEN ${windowFrom}::date AND ${date}::date
                AND NOT EXISTS (SELECT 1 FROM cash_count c WHERE c."moneyAccountId" = l."moneyAccountId" AND c.date = l.date)
              GROUP BY 1`
          : Promise.resolve([]),
        posIds.length
          ? tx.$queryRaw<{ id: string; date: Date; pos: string; neg: string }[]>`
              SELECT l."moneyAccountId" id, l.date,
                COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0), 0)::text pos,
                COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0), 0)::text neg
              FROM journal_line l WHERE l."moneyAccountId" = ANY(${posIds}::uuid[]) AND l.date <= ${date}::date
              GROUP BY 1, 2 ORDER BY 1, 2`
          : Promise.resolve([]),
        tx.dataSource.findMany({ where: { kind: 'BANK', businessId: { in: bizIds } } }),
        tx.business.findMany({ where: { id: { in: bizIds } }, select: { id: true, name: true, shortName: true } }),
        tx.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } }),
      ]);
      const countBy = new Map(counts.map((c) => [c.moneyAccountId, c]));
      const missingBy = new Map(missing.map((m) => [m.id, m.days.map((d) => fmtDate(d)!)]));
      const sourceBy = new Map(sources.map((s) => [s.businessId, s]));

      /** FIFO: bankaya geçen tutarlar en eski kart satışlarını kapatır; kalan en eski satış günü bekleyenin yaşıdır. */
      const oldestPending = (accountId: string): string | null => {
        const lines = posLines.filter((p) => p.id === accountId);
        let settled = lines.reduce((s, p) => s.plus(p.neg), core.money(0));
        for (const p of lines) {
          const pos = core.money(p.pos);
          if (pos.isZero()) continue;
          if (settled.gte(pos)) { settled = settled.minus(pos); continue; }
          return fmtDate(p.date);
        }
        return null;
      };

      const accounts = rows.map((r) => {
        const opening = core.money(r.opening);
        const closing = opening.plus(r.inflow).minus(r.outflow);
        const base = { id: r.id, name: r.name, kind: r.kind, businessId: r.businessId, branchId: r.branchId, currency: r.currency, opening: opening.toFixed(2), inflow: core.money(r.inflow).toFixed(2), outflow: core.money(r.outflow).toFixed(2), closing: closing.toFixed(2), activity: r.lines > 0 };
        if (r.kind === 'CASH') {
          const c = countBy.get(r.id);
          const missingDays = missingBy.get(r.id) ?? [];
          return {
            ...base,
            expected: closing.toFixed(2),
            count: c ? { counted: core.money(c.counted.toString()).toFixed(2), difference: core.money(c.difference.toString()).toFixed(2), expected: core.money(c.expected.toString()).toFixed(2) } : null,
            status: c ? 'COUNTED' : r.lines > 0 ? 'MISSING' : 'NO_ACTIVITY',
            missingDays,
          };
        }
        if (r.kind === 'POS_PENDING') {
          const oldest = closing.gt(0) ? oldestPending(r.id) : null;
          return { ...base, oldestPending: oldest, status: closing.lte(0) ? 'CLEAR' : oldest && oldest < lateBefore ? 'LATE' : 'WAITING' };
        }
        const src = sourceBy.get(r.businessId);
        const through = fmtDate(src?.coveredThrough ?? null);
        return { ...base, statementThrough: through, status: !src ? 'NO_SOURCE' : through && through >= date ? 'COVERED' : 'STATEMENT_MISSING' };
      });

      const bizName = new Map(businesses.map((b) => [b.id, b.shortName || b.name]));
      const brName = new Map(branches.map((b) => [b.id, b.name]));
      const groups = new Map<string, { businessId: string; businessName: string; branchId: string | null; branchName: string; accounts: typeof accounts; open: number }>();
      for (const a of accounts) {
        const k = `${a.businessId}:${a.branchId ?? ''}`;
        if (!groups.has(k)) groups.set(k, { businessId: a.businessId, businessName: bizName.get(a.businessId) ?? '', branchId: a.branchId, branchName: a.branchId ? brName.get(a.branchId) ?? '' : 'Merkez (şubesiz)', accounts: [], open: 0 });
        const g = groups.get(k)!;
        g.accounts.push(a);
        if (a.status === 'MISSING' || a.status === 'LATE') g.open++;
      }

      const diffTotal = accounts.reduce((s, a) => ('count' in a && a.count ? s.plus(a.count.difference) : s), core.money(0));
      return {
        date,
        today,
        posLateDays: POS_LATE_DAYS,
        countWindowDays: COUNT_WINDOW_DAYS,
        summary: {
          cashMissing: accounts.filter((a) => a.status === 'MISSING').length,
          cashCounted: accounts.filter((a) => a.status === 'COUNTED').length,
          countDifference: diffTotal.toFixed(2),
          posLate: accounts.filter((a) => a.status === 'LATE').length,
          posPending: accounts.filter((a) => a.kind === 'POS_PENDING').reduce((s, a) => s.plus(core.money(a.closing).gt(0) ? a.closing : 0), core.money(0)).toFixed(2),
          statementsMissing: accounts.filter((a) => a.status === 'STATEMENT_MISSING').length,
          olderMissingDays: accounts.reduce((n, a) => n + ('missingDays' in a ? a.missingDays.filter((d) => d !== date).length : 0), 0),
        },
        groups: [...groups.values()].map((g) => ({ ...g, closed: g.open === 0 })),
      };
    });
  }
}
