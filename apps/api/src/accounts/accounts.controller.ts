import { Body, Controller, ForbiddenException, Get, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness, canSeeInformal, inScope, scopeFilter } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

const AccountDto = z.object({ businessId: uuid, branchId: uuid.nullable().optional(), name: z.string().trim().min(2).max(80), kind: z.enum(['CASH', 'BANK', 'POS_PENDING', 'BLOCKED']), ibanLast4: z.string().regex(/^\d{4}$/).optional() });
const PosDto = z.object({ posAccountId: uuid, bankAccountId: uuid, gross: amount, net: amount, date: isoDate, idempotencyKey: z.string().min(8).max(100) });

export async function accountBalance(tx: Tx, accountId: string, asOf: string): Promise<string> {
  const r = await tx.$queryRaw<{ b: string }[]>`SELECT COALESCE(SUM(amount),0)::text b FROM journal_line WHERE "moneyAccountId" = ${accountId}::uuid AND date <= ${asOf}::date`;
  return core.money(r[0].b).toFixed(2);
}

/** Banka, kasa ve bekleyen POS hesapları */
@Controller()
export class AccountsController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @Get('hesaplar')
  list(@Auth() ctx: AuthContext, @Query('asOf') asOfRaw?: string) {
    const asOf = asOfRaw ? isoDate.parse(asOfRaw) : core.todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; name: string; kind: string; businessId: string; branchId: string | null; isAvailable: boolean; informal: boolean; currency: string; ibanLast4: string | null; balance: string; lastDate: Date | null; inflow: string; outflow: string }[]>`
        SELECT a.id, a.name, a.kind::text, a."businessId", a."branchId", a."isAvailable", a.informal, a.currency, a."ibanLast4",
          COALESCE(SUM(l.amount) FILTER (WHERE l.date <= ${asOf}::date), 0)::text AS balance,
          MAX(l.date) FILTER (WHERE l.date <= ${asOf}::date) AS "lastDate",
          COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0 AND date_trunc('month', l.date) = date_trunc('month', ${asOf}::date) AND l.date <= ${asOf}::date), 0)::text AS inflow,
          COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0 AND date_trunc('month', l.date) = date_trunc('month', ${asOf}::date) AND l.date <= ${asOf}::date), 0)::text AS outflow
        FROM money_account a LEFT JOIN journal_line l ON l."moneyAccountId" = a.id
        WHERE a.active AND ${scopeFilter(ctx.scope, 'a')}
        GROUP BY a.id ORDER BY a."businessId", a.kind, a.name`;
      const sources = await tx.dataSource.findMany({ where: { kind: { in: ['BANK', 'CASH'] } } });
      return {
        asOf,
        accounts: rows.map((r) => {
          const src = sources.find((s) => s.businessId === r.businessId && s.kind === (r.kind === 'CASH' ? 'CASH' : 'BANK'));
          return { ...r, lastDate: fmtDate(r.lastDate), source: src ? { name: src.name, lastSuccessAt: src.lastSuccessAt, coveredThrough: fmtDate(src.coveredThrough) } : null };
        }),
      };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('hesaplar')
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = AccountDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const a = await tx.moneyAccount.create({ data: { tenantId: ctx.tenantId, ...dto, branchId: dto.branchId ?? null, isAvailable: dto.kind === 'CASH' || dto.kind === 'BANK' } });
      return { id: a.id };
    });
  }

  /** Kasayı belgesiz (faturasız) nakit kasası olarak işaretler veya işareti kaldırır. Geçmiş kayıtlar değişmez. */
  @Roles('CENTER_ADMIN')
  @RequirePermission('informal_cash')
  @Put('hesaplar/:id/belgesiz')
  setInformal(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ informal: z.boolean() }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const a = await tx.moneyAccount.findUnique({ where: { id } });
      if (!a || !inScope(ctx.scope, a.businessId, a.branchId)) throw new DomainError('Hesap bulunamadı', 'NOT_FOUND', 404);
      if (dto.informal && a.kind !== 'CASH') throw new DomainError('Yalnız kasa hesabı belgesiz olarak işaretlenebilir', 'ACCOUNT_KIND');
      await tx.moneyAccount.update({ where: { id }, data: { informal: dto.informal } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'money_account.informal', entity: 'money_account', entityId: id, data: dto } });
      return { id, informal: dto.informal };
    });
  }

  @CenterStaff()
  @Get('pos/bekleyen')
  posPending(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; name: string; businessId: string; branchId: string | null; balance: string; oldest: Date | null }[]>`
        SELECT a.id, a.name, a."businessId", a."branchId", COALESCE(SUM(l.amount),0)::text balance,
          MIN(l.date) FILTER (WHERE l.amount > 0) oldest
        FROM money_account a LEFT JOIN journal_line l ON l."moneyAccountId" = a.id
        WHERE a.kind = 'POS_PENDING' AND a.active AND ${scopeFilter(ctx.scope, 'a')}
        GROUP BY a.id ORDER BY a.name`;
      return rows.map((r) => ({ ...r, oldest: fmtDate(r.oldest) }));
    });
  }

  /** POS banka geçişi: komisyon bir kez tanınır, bekleyen POS kapanır, ikinci satış oluşmaz */
  @CenterStaff()
  @Post('pos/gecis')
  settle(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = PosDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const [pos, bank] = await Promise.all([tx.moneyAccount.findUnique({ where: { id: dto.posAccountId } }), tx.moneyAccount.findUnique({ where: { id: dto.bankAccountId } })]);
      if (!pos || pos.kind !== 'POS_PENDING') throw new DomainError('Bekleyen POS hesabı seçin', 'ACCOUNT_KIND');
      if (!bank || bank.kind !== 'BANK') throw new DomainError('Banka hesabı seçin', 'ACCOUNT_KIND');
      if (pos.businessId !== bank.businessId) throw new DomainError('POS ve banka hesabı aynı işletmeye ait olmalı', 'ACCOUNT_BUSINESS');
      if (!inScope(ctx.scope, pos.businessId, pos.branchId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
      const existing = await tx.journal.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: `pos:${dto.idempotencyKey}` } } });
      if (existing) return { id: existing.id, created: false };
      const pending = await accountBalance(tx, pos.id, dto.date);
      if (core.money(dto.gross).gt(pending)) throw new DomainError(`Geçiş tutarı bekleyen POS bakiyesini (${pending}) aşıyor`, 'POS_EXCEEDS_PENDING');
      const draft = core.posSettlement({ businessId: pos.businessId, branchId: pos.branchId, date: dto.date, posKey: pos.id, bankKey: bank.id, gross: dto.gross, net: dto.net });
      return this.ledger.post(tx, ctx, draft, { idempotencyKey: `pos:${dto.idempotencyKey}` });
    });
  }

  /** Hesap hareketleri (kaynak kayda gidilebilir) */
  @CenterStaff()
  @Get('hesaplar/hareketler')
  movements(@Auth() ctx: AuthContext, @Query('accountId') accountId: string, @Query('from') from?: string, @Query('to') to?: string) {
    uuid.parse(accountId);
    return this.db.tx(ctx, async (tx) => {
      const acc = await tx.moneyAccount.findUnique({ where: { id: accountId } });
      if (!acc || !inScope(ctx.scope, acc.businessId, acc.branchId)) throw new DomainError('Hesap bulunamadı', 'NOT_FOUND', 404);
      if (acc.informal && !canSeeInformal(ctx)) throw new ForbiddenException({ message: 'Belgesiz kasa hareketleri "Belgesiz kasalar" izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'informal_cash' } });
      const conds: Prisma.Sql[] = [Prisma.sql`TRUE`];
      if (from) conds.push(Prisma.sql`x.date >= ${isoDate.parse(from)}::date`);
      if (to) conds.push(Prisma.sql`x.date <= ${isoDate.parse(to)}::date`);
      const rows = await tx.$queryRaw<{ journalId: string; date: Date; type: string; memo: string | null; amount: string; running: string }[]>`
        SELECT * FROM (
          SELECT l."journalId", l.date, j.type, j.memo, l.amount::text,
            SUM(l.amount) OVER (ORDER BY l.date, j."createdAt", l.id)::text AS running
          FROM journal_line l JOIN journal j ON j.id = l."journalId"
          WHERE l."moneyAccountId" = ${accountId}::uuid
        ) x WHERE ${Prisma.join(conds, ' AND ')}
        ORDER BY date DESC LIMIT 500`;
      return { account: { id: acc.id, name: acc.name, kind: acc.kind }, items: rows.map((r) => ({ ...r, date: fmtDate(r.date) })) };
    });
  }
}
