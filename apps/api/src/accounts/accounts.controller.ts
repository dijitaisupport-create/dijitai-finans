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
import { controlSettings } from '../settings/control-settings.controller';

const AccountDto = z
  .object({
    businessId: uuid, branchId: uuid.nullable().optional(), name: z.string().trim().min(2).max(80), kind: z.enum(['CASH', 'BANK', 'POS_PENDING', 'BLOCKED']), ibanLast4: z.string().regex(/^\d{4}$/).optional(),
    /** F3: bekleyen tahsilat kanalı ve sözleşmedeki ödeme süresi; yalnız POS_PENDING */
    collectionChannel: z.enum(['CARD', 'MEAL_CARD', 'ONLINE']).optional(),
    settlementDays: z.number().int().min(0).max(120).nullable().optional(),
  })
  .refine((d) => d.kind === 'POS_PENDING' || ((!d.collectionChannel || d.collectionChannel === 'CARD') && d.settlementDays == null), { message: 'Tahsilat kanalı ve ödeme süresi yalnız bekleyen tahsilat hesabına girilir', path: ['collectionChannel'] });
const PosDto = z.object({ posAccountId: uuid, bankAccountId: uuid, gross: amount, net: amount, date: isoDate, idempotencyKey: z.string().min(8).max(100) });

export async function accountBalance(tx: Tx, accountId: string, asOf: string): Promise<string> {
  const r = await tx.$queryRaw<{ b: string }[]>`SELECT COALESCE(SUM(amount),0)::text b FROM journal_line WHERE "moneyAccountId" = ${accountId}::uuid AND date <= ${asOf}::date`;
  return core.money(r[0].b).toFixed(2);
}

/** Bekleyen POS hesaplarının açık günleri (FIFO): satışlar gününe, banka geçişleri en eski günden düşülür */
export async function posOpenDays(tx: Tx, accountIds: string[], asOf: string): Promise<Map<string, core.PosOpenDay[]>> {
  const out = new Map<string, core.PosOpenDay[]>();
  if (!accountIds.length) return out;
  const rows = await tx.$queryRaw<{ a: string; date: Date; amount: string; settlement: boolean }[]>`
    SELECT l."moneyAccountId" a, l.date, l.amount::text amount, (j.type = 'POS_SETTLEMENT') settlement
    FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
    WHERE l."moneyAccountId" = ANY(${accountIds}::uuid[]) AND l.date <= ${asOf}::date`;
  for (const id of accountIds) out.set(id, core.openPosDays(rows.filter((r) => r.a === id).map((r) => ({ date: fmtDate(r.date)!, amount: r.amount, settlement: r.settlement }))));
  return out;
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
      const rows = await tx.$queryRaw<{ id: string; name: string; kind: string; businessId: string; branchId: string | null; isAvailable: boolean; informal: boolean; currency: string; ibanLast4: string | null; posCommissionRate: string | null; collectionChannel: string; settlementDays: number | null; balance: string; lastDate: Date | null; inflow: string; outflow: string }[]>`
        SELECT a.id, a.name, a.kind::text, a."businessId", a."branchId", a."isAvailable", a.informal, a.currency, a."ibanLast4", a."posCommissionRate"::text AS "posCommissionRate", a."collectionChannel", a."settlementDays",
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
      // Şube hesabı yalnız şubenin bugün bağlı olduğu firmada açılır; yanlış firma seçimi şube panelini kasasız bırakır
      if (dto.branchId && !(await tx.branchAssignment.findFirst({ where: { branchId: dto.branchId, businessId: dto.businessId, validTo: null } }))) throw new DomainError('Seçilen şube bu firmaya bağlı değil', 'BRANCH_BUSINESS_MISMATCH');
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

  /**
   * Bekleyen tahsilat hesabının (kart POS, yemek kartı, online platform) sözleşmedeki komisyon oranı ve ödeme süresi.
   * null = bilinmiyor (fark uyarısı üretilmez, süre için kanalın varsayılanı kullanılır). Alan gönderilmezse değişmez.
   */
  @CenterStaff()
  @RequirePermission('approve')
  @Put('hesaplar/:id/pos-komisyon')
  setPosRate(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z
      .object({
        rate: z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,2}(\.\d{1,3})?$/.test(v), 'Oran en çok 2 tam ve 3 ondalık haneli olmalı').nullable().optional(),
        settlementDays: z.number().int().min(0).max(120).nullable().optional(),
      })
      .strict()
      .refine((d) => d.rate !== undefined || d.settlementDays !== undefined, 'Oran veya ödeme süresi girin')
      .parse(body);
    return this.db.tx(ctx, async (tx) => {
      const a = await tx.moneyAccount.findUnique({ where: { id } });
      if (!a || !inScope(ctx.scope, a.businessId, a.branchId)) throw new DomainError('Hesap bulunamadı', 'NOT_FOUND', 404);
      if (a.kind !== 'POS_PENDING') throw new DomainError('Komisyon oranı yalnız bekleyen POS hesabına girilir', 'ACCOUNT_KIND');
      const ch = a.collectionChannel as core.CollectionChannel;
      const max = core.CHANNEL_MAX_RATE[ch];
      if (dto.rate != null && Number(dto.rate) > max) throw new DomainError(`${core.COLLECTION_CHANNEL_LABEL[ch]} için oran 0 ile ${max} arasında olmalı`, 'VALIDATION', 400);
      await tx.moneyAccount.update({ where: { id }, data: { ...(dto.rate !== undefined ? { posCommissionRate: dto.rate } : {}), ...(dto.settlementDays !== undefined ? { settlementDays: dto.settlementDays } : {}) } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'money_account.pos_rate', entity: 'money_account', entityId: id, data: { before: { rate: a.posCommissionRate?.toString() ?? null, settlementDays: a.settlementDays }, after: dto } } });
      return { id, rate: dto.rate === undefined ? (a.posCommissionRate?.toString() ?? null) : dto.rate, settlementDays: dto.settlementDays === undefined ? a.settlementDays : dto.settlementDays };
    });
  }

  /**
   * POS mutabakatı: dönemdeki kart satışı (brüt), bankaya geçen brüt, komisyon, beklenen komisyon ve fark;
   * bankaya geçmemiş (eksik tahsilat) günler. Oran tanımlı değilse fark hesaplanmaz.
   */
  @CenterStaff()
  @Get('pos/mutabakat')
  posReconciliation(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = z.object({ from: isoDate.optional(), to: isoDate.optional(), businessId: uuid.optional(), today: isoDate.optional() }).strict().parse(raw);
    const today = q.today ?? core.todayInTz();
    const range = q.from && q.to ? { from: q.from, to: q.to } : core.monthToDateComparison(today).current;
    if (range.from > range.to) throw new DomainError('Bitiş tarihi başlangıçtan önce olamaz', 'RANGE_INVALID');
    return this.db.tx(ctx, async (tx) => {
      const settings = await controlSettings(tx);
      const accs = (await tx.moneyAccount.findMany({ where: { kind: 'POS_PENDING', active: true }, orderBy: { name: 'asc' } })).filter((a) => inScope(ctx.scope, a.businessId, a.branchId) && (!q.businessId || a.businessId === q.businessId));
      const ids = accs.map((a) => a.id);
      const open = await posOpenDays(tx, ids, today);
      const sales = ids.length ? await tx.$queryRaw<{ a: string; gross: string; days: number }[]>`
        SELECT l."moneyAccountId" a, COALESCE(SUM(l.amount),0)::text gross, COUNT(DISTINCT l.date)::int days
        FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
        WHERE l."moneyAccountId" = ANY(${ids}::uuid[]) AND j.type <> 'POS_SETTLEMENT' AND l.date BETWEEN ${range.from}::date AND ${range.to}::date GROUP BY 1` : [];
      const st = ids.length ? await tx.$queryRaw<{ journalId: string; a: string; date: Date; gross: string; net: string | null; bank: string | null; reversed: boolean; reversal: boolean; importRowId: string | null }[]>`
        SELECT j.id "journalId", l."moneyAccountId" a, l.date, (-l.amount)::text gross,
          (SELECT SUM(b.amount)::text FROM journal_line b WHERE b."journalId" = j.id AND b."tenantId" = j."tenantId" AND b.kind = 'BANK') net,
          (SELECT b."moneyAccountId"::text FROM journal_line b WHERE b."journalId" = j.id AND b."tenantId" = j."tenantId" AND b.kind = 'BANK' LIMIT 1) bank,
          (j."reversedById" IS NOT NULL) reversed, (j."reversalOfId" IS NOT NULL) reversal, j."importRowId"
        FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
        WHERE l."moneyAccountId" = ANY(${ids}::uuid[]) AND j.type = 'POS_SETTLEMENT' AND l.date BETWEEN ${range.from}::date AND ${range.to}::date
        ORDER BY l.date DESC` : [];
      const names = new Map((await tx.moneyAccount.findMany({ select: { id: true, name: true } })).map((a) => [a.id, a.name]));
      const lateDays = 2;
      const accounts = accs.map((a) => {
        const rate = a.posCommissionRate?.toString() ?? null;
        const channel = a.collectionChannel as core.CollectionChannel;
        const accLate = core.channelLateDays(channel, a.settlementDays, lateDays);
        const settlements = st
          .filter((x) => x.a === a.id && !x.reversed && !x.reversal)
          .map((x) => ({ journalId: x.journalId, date: fmtDate(x.date)!, bank: x.bank ? names.get(x.bank) ?? '—' : '—', fromImport: !!x.importRowId, ...core.checkPosSettlement({ gross: x.gross, net: x.net ?? '0', rate, tolerance: settings.posTolerance }) }));
        const days = open.get(a.id) ?? [];
        const late = days.filter((d) => core.daysBetween(d.date, today) > accLate);
        const sum = (xs: string[]) => core.sum(xs).toFixed(2);
        const diffs = settlements.filter((x) => x.status === 'COMMISSION_DIFF');
        return {
          id: a.id,
          name: a.name,
          businessId: a.businessId,
          branchId: a.branchId,
          rate,
          channel,
          settlementDays: a.settlementDays,
          lateDays: accLate,
          cardSales: core.money(sales.find((x) => x.a === a.id)?.gross ?? '0').toFixed(2),
          settledGross: sum(settlements.map((x) => x.gross)),
          settledNet: sum(settlements.map((x) => x.net)),
          commission: sum(settlements.map((x) => x.commission)),
          expectedCommission: rate === null ? null : sum(settlements.map((x) => core.money(x.gross).minus(x.expectedNet!).toFixed(2))),
          commissionDifference: rate === null ? null : sum(settlements.map((x) => x.difference!)),
          unexpected: diffs.length,
          settlements,
          pending: sum(days.map((d) => d.open)),
          openDays: days,
          /** Eksik tahsilat: satış günü üzerinden kanalın gecikme eşiğinden (kart 2 gün) fazla geçmiş, bankaya geçmemiş brüt */
          missing: sum(late.map((d) => d.open)),
          missingDays: late.map((d) => d.date),
        };
      });
      const tot = (k: 'cardSales' | 'settledGross' | 'settledNet' | 'commission' | 'pending' | 'missing') => core.sum(accounts.map((a) => a[k])).toFixed(2);
      return {
        range,
        today,
        tolerance: settings.posTolerance.toFixed(2),
        lateDays,
        accounts,
        totals: { cardSales: tot('cardSales'), settledGross: tot('settledGross'), settledNet: tot('settledNet'), commission: tot('commission'), pending: tot('pending'), missing: tot('missing'), unexpected: accounts.reduce((n, a) => n + a.unexpected, 0), rateMissing: accounts.filter((a) => a.rate === null).length },
      };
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
