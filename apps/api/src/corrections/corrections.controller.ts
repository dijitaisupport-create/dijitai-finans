import { Controller, Get, Query } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeBusiness, hasPermission, inScope } from '../auth/context';

type Row = {
  id: string; date: Date; createdAt: Date; createdById: string | null; reason: string | null; businessId: string;
  origId: string; origType: string; origDate: Date; origMemo: string | null; origCreatedAt: Date; origCreatedById: string | null; employeeId: string | null; transferId: string | null;
  total: string; scopes: { b: string; br: string | null }[];
};

/**
 * Düzeltme geçmişi: kesinleşen kayıt silinmez; her düzeltme gerekçeli ters kayıttır. Bu uç ters kayıtları,
 * kimin ne zaman hangi gerekçeyle düzelttiğini ve ilk kaydı listeler. Yalnız okur.
 */
@Controller('duzeltmeler')
export class CorrectionsController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext, @Query('from') fromRaw?: string, @Query('to') toRaw?: string, @Query('businessId') businessRaw?: string, @Query('userId') userRaw?: string) {
    const to = toRaw ? isoDate.parse(toRaw) : core.todayInTz();
    const from = fromRaw ? isoDate.parse(fromRaw) : `${to.slice(0, 8)}01`;
    if (from > to) throw new DomainError('Başlangıç bitişten sonra olamaz', 'RANGE');
    const businessId = businessRaw ? uuid.parse(businessRaw) : null;
    const userId = userRaw ? uuid.parse(userRaw) : null;
    if (businessId && !canSeeBusiness(ctx.scope, businessId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
    const canSeePayroll = hasPermission(ctx, 'payroll');

    return this.db.tx(ctx, async (tx) => {
      // Düzeltmenin yapıldığı gün (Europe/Istanbul) filtreye girer; kayıt tarihi ayrıca gösterilir
      const rows = await tx.$queryRaw<Row[]>`
        SELECT r.id, r.date, r."createdAt", r."createdById", r."correctionReason" reason, o."businessId",
          o.id "origId", o.type "origType", o.date "origDate", o.memo "origMemo", o."createdAt" "origCreatedAt", o."createdById" "origCreatedById", o."employeeId", o."transferId",
          (SELECT COALESCE(SUM(x.amount), 0) FROM journal_line x WHERE x."journalId" = o.id AND x.amount > 0)::text total,
          (SELECT json_agg(json_build_object('b', x."businessId", 'br', x."branchId")) FROM journal_line x WHERE x."journalId" = o.id) scopes
        FROM journal r JOIN journal o ON o.id = r."reversalOfId"
        WHERE ((r."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Istanbul')::date BETWEEN ${from}::date AND ${to}::date
          AND ${businessId ? Prisma.sql`EXISTS (SELECT 1 FROM journal_line x WHERE x."journalId" = o.id AND x."businessId" = ${businessId}::uuid)` : Prisma.sql`TRUE`}
          AND ${userId ? Prisma.sql`r."createdById" = ${userId}::uuid` : Prisma.sql`TRUE`}
        ORDER BY r."createdAt" DESC
        LIMIT 500`;
      // Kaydın tüm satırları kapsamda değilse (ör. kapsam dışı işletmeyle grup içi transfer) listelenmez
      const visible = rows.filter((r) => (r.scopes ?? []).every((s) => inScope(ctx.scope, s.b, s.br)));
      const userIds = [...new Set(visible.flatMap((r) => [r.createdById, r.origCreatedById]).filter((x): x is string => !!x))];
      const users = await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
      const uname = (id: string | null) => (id ? users.find((u) => u.id === id)?.name ?? 'Bilinmeyen kullanıcı' : 'Sistem');
      const items = visible.map((r) => {
        const hidden = !!r.employeeId && !canSeePayroll;
        const correctionDay = fmtDate(new Date(new Date(r.createdAt).toLocaleString('en-US', { timeZone: 'Europe/Istanbul' })));
        return {
          id: r.id,
          date: fmtDate(r.date),
          createdAt: r.createdAt,
          by: uname(r.createdById),
          byId: r.createdById,
          reason: hidden ? null : r.reason,
          payrollHidden: hidden,
          businessIds: [...new Set((r.scopes ?? []).map((s) => s.b))],
          original: {
            id: r.origId, type: r.origType, date: fmtDate(r.origDate), memo: hidden ? null : r.origMemo, createdAt: r.origCreatedAt, by: uname(r.origCreatedById),
            amount: hidden ? null : core.money(r.total).toFixed(2), transferId: r.transferId,
          },
          /** Düzeltme ilk kaydın ayından sonraki bir ayda yapıldıysa (geç düzeltme) işaretlenir */
          lateMonth: fmtDate(r.origDate)!.slice(0, 7) !== (correctionDay ?? '').slice(0, 7),
        };
      });
      const byUser = new Map<string, { userId: string | null; name: string; count: number }>();
      for (const i of items) {
        const k = i.byId ?? '-';
        byUser.set(k, { userId: i.byId, name: i.by, count: (byUser.get(k)?.count ?? 0) + 1 });
      }
      return {
        from, to,
        summary: {
          count: items.length,
          lateMonth: items.filter((i) => i.lateMonth).length,
          amount: items.reduce((s, i) => (i.original.amount ? s.plus(i.original.amount) : s), core.money(0)).toFixed(2),
          hiddenPayroll: items.filter((i) => i.payrollHidden).length,
        },
        byUser: [...byUser.values()].sort((a, b) => b.count - a.count),
        items,
        truncated: rows.length === 500,
      };
    });
  }
}
