import { Body, Controller, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { normalizeName } from '@dijitai-finans/core/import';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, dateOf, fmtDate, isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

const PAID_RENT_CATEGORY = 'İşyeri kirası (ödenen)';

const LeaseCreate = z.object({
  businessId: uuid,
  propertyName: z.string().trim().min(2).max(120),
  lesseeName: z.string().trim().min(2).max(120),
  activityId: uuid,
  monthlyRent: amount,
  dueDay: z.number().int().min(1).max(28).default(5),
  startDate: isoDate,
  endDate: isoDate.optional(),
  counterpartyId: uuid.optional(),
  note: z.string().trim().max(300).optional(),
});
const LeaseUpdate = z.object({
  propertyName: z.string().trim().min(2).max(120).optional(),
  lesseeName: z.string().trim().min(2).max(120).optional(),
  monthlyRent: amount.optional(),
  dueDay: z.number().int().min(1).max(28).optional(),
  endDate: isoDate.nullable().optional(),
  active: z.boolean().optional(),
  counterpartyId: uuid.nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
const AccrueDto = z.object({ period: month, amount: amount.optional(), idempotencyKey: z.string().min(8).max(80) });
const BulkDto = z.object({ period: month, businessId: uuid.optional(), idempotencyKey: z.string().min(8).max(80) });
const CollectDto = z.object({ date: isoDate, amount, accountId: uuid, idempotencyKey: z.string().min(8).max(80), memo: z.string().trim().max(200).optional() });

type Lease = Awaited<ReturnType<Tx['leaseContract']['findMany']>>[number];
const monthStart = (m: string) => `${m}-01`;
const monthEnd = (m: string) => {
  const [y, mm] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
};
const activeIn = (l: Lease, m: string) => l.active && fmtDate(l.startDate)! <= monthEnd(m) && (!l.endDate || fmtDate(l.endDate)! >= monthStart(m));
const dueOf = (l: Lease, m: string) => `${m}-${String(l.dueDay).padStart(2, '0')}`;

interface Accrual { journalId: string; period: string | null; date: string; due: string; amount: core.Decimal; rest: core.Decimal }

/**
 * Kira takibi. Aldığımız kira: sözleşme → aylık tahakkuk (gelir + kiracıdan alacak) → tahsilat (kısmi olabilir).
 * Tahsilat en eski açık tahakkuka uygulanır (FIFO). Ödediğimiz kira: "İşyeri kirası (ödenen)" masraf kartları.
 */
@Controller()
export class LeasesController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  /** Sözleşmeler (kiraya veren olarak). Kiracı adı yalnız merkez ekibine görünür. */
  @CenterStaff()
  @Get('kira-sozlesmeleri')
  leases(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const leases = (await tx.leaseContract.findMany({ orderBy: { startDate: 'asc' } })).filter((l) => canSeeBusiness(ctx.scope, l.businessId));
      const props = await tx.property.findMany({ where: { id: { in: leases.map((l) => l.propertyId) } } });
      const cps = await tx.counterparty.findMany({ where: { id: { in: leases.map((l) => l.counterpartyId).filter(Boolean) as string[] } }, select: { id: true, name: true } });
      const ledger = await this.accruals(tx, leases.map((l) => l.id), core.todayInTz());
      return leases.map((l) => {
        const s = ledger.get(l.id);
        return {
          id: l.id, businessId: l.businessId, activityId: l.activityId, property: props.find((p) => p.id === l.propertyId)?.name, lesseeName: l.lesseeName,
          counterpartyId: l.counterpartyId, counterparty: cps.find((c) => c.id === l.counterpartyId)?.name ?? null,
          monthlyRent: l.monthlyRent.toFixed(2), dueDay: l.dueDay, startDate: fmtDate(l.startDate), endDate: fmtDate(l.endDate), active: l.active, note: l.note,
          accrued: s?.accrued.toFixed(2) ?? '0.00', collected: s?.collected.toFixed(2) ?? '0.00', outstanding: s ? s.accrued.minus(s.collected).toFixed(2) : '0.00', overdue: s?.overdue.toFixed(2) ?? '0.00',
        };
      });
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('kira-sozlesmeleri')
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = LeaseCreate.parse(body);
    if (dto.endDate && dto.endDate < dto.startDate) throw new DomainError('Bitiş tarihi başlangıçtan önce olamaz', 'DATES');
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const counterpartyId = await this.tenantCari(tx, ctx, dto.counterpartyId, dto.lesseeName);
      const p = await tx.property.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, name: dto.propertyName } });
      const l = await tx.leaseContract.create({
        data: { tenantId: ctx.tenantId, propertyId: p.id, businessId: dto.businessId, activityId: dto.activityId, lesseeName: dto.lesseeName, counterpartyId, monthlyRent: dto.monthlyRent, dueDay: dto.dueDay, startDate: dateOf(dto.startDate), endDate: dto.endDate ? dateOf(dto.endDate) : null, note: dto.note || null },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'lease.create', entity: 'lease_contract', entityId: l.id, data: { monthlyRent: dto.monthlyRent, dueDay: dto.dueDay } } });
      return { id: l.id, counterpartyId };
    });
  }

  /** Sözleşme düzenleme. Kira değişikliği yalnız sonraki tahakkukları etkiler; geçmiş kayıtlar değişmez. Sözleşme silinmez. */
  @Roles('CENTER_ADMIN')
  @Put('kira-sozlesmeleri/:id')
  update(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = LeaseUpdate.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const l = await tx.leaseContract.findUnique({ where: { id } });
      if (!l || !canSeeBusiness(ctx.scope, l.businessId)) throw new NotFoundException({ message: 'Sözleşme bulunamadı', code: 'NOT_FOUND' });
      if (dto.endDate && dto.endDate < fmtDate(l.startDate)!) throw new DomainError('Bitiş tarihi başlangıçtan önce olamaz', 'DATES');
      if (dto.counterpartyId) {
        const c = await tx.counterparty.findUnique({ where: { id: dto.counterpartyId } });
        if (!c) throw new DomainError('Cari bulunamadı', 'INVALID_REFERENCE');
        if (c.kind === 'SUPPLIER') throw new DomainError(`${c.name} tedarikçi olarak tanımlı; kiracı müşteri veya müşteri+tedarikçi olmalı`, 'COUNTERPARTY_KIND');
      }
      if (dto.propertyName) await tx.property.update({ where: { id: l.propertyId }, data: { name: dto.propertyName } });
      await tx.leaseContract.update({
        where: { id },
        data: {
          lesseeName: dto.lesseeName, monthlyRent: dto.monthlyRent, dueDay: dto.dueDay, active: dto.active,
          endDate: dto.endDate === undefined ? undefined : dto.endDate ? dateOf(dto.endDate) : null,
          counterpartyId: dto.counterpartyId === undefined ? undefined : dto.counterpartyId,
          note: dto.note === undefined ? undefined : dto.note || null,
        },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'lease.update', entity: 'lease_contract', entityId: id, data: dto } });
      return { ok: true };
    });
  }

  /** Ay görünümü: aldığımız kiralar (tahakkuk ve tahsilat durumu) ve ödediğimiz kiralar (masraf kartları) */
  @CenterStaff()
  @Get('kiralar')
  overview(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const today = core.todayInTz();
    const f = z.object({ month: month.optional(), businessId: uuid.optional() }).parse(q);
    const m = f.month ?? today.slice(0, 7);
    return this.db.tx(ctx, async (tx) => {
      const all = (await tx.leaseContract.findMany({ orderBy: { startDate: 'asc' } })).filter((l) => canSeeBusiness(ctx.scope, l.businessId) && (!f.businessId || l.businessId === f.businessId));
      const props = await tx.property.findMany({ where: { id: { in: all.map((l) => l.propertyId) } } });
      const ledger = await this.accruals(tx, all.map((l) => l.id), today);
      const collectedInMonth = await tx.$queryRaw<{ leaseId: string; amount: core.Decimal }[]>`
        SELECT j."leaseId", -SUM(l.amount) AS amount FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId"
        WHERE j."leaseId" = ANY(${all.map((l) => l.id)}::uuid[]) AND l.kind = 'RECEIVABLE' AND l.amount < 0 AND j.type <> 'RENT_ACCRUAL' AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
          AND j.date BETWEEN ${monthStart(m)}::date AND ${monthEnd(m)}::date GROUP BY j."leaseId"`;
      const received = all
        .filter((l) => activeIn(l, m) || ledger.get(l.id)?.items.some((a) => a.period === m))
        .map((l) => {
          const s = ledger.get(l.id);
          const acc = s?.items.find((a) => a.period === m) ?? null;
          const due = dueOf(l, m);
          const status = !acc ? (due < today ? 'NOT_ACCRUED_LATE' : 'NOT_ACCRUED') : acc.rest.isZero() ? 'PAID' : acc.rest.lt(acc.amount) ? (acc.due < today ? 'PARTIAL_LATE' : 'PARTIAL') : acc.due < today ? 'UNPAID_LATE' : 'UNPAID';
          return {
            leaseId: l.id, businessId: l.businessId, property: props.find((p) => p.id === l.propertyId)?.name ?? '', lesseeName: l.lesseeName, counterpartyId: l.counterpartyId,
            monthlyRent: l.monthlyRent.toFixed(2), dueDate: due, status, active: l.active, endDate: fmtDate(l.endDate),
            accrual: acc ? { journalId: acc.journalId, amount: acc.amount.toFixed(2), remaining: acc.rest.toFixed(2) } : null,
            collectedThisMonth: core.money(collectedInMonth.find((c) => c.leaseId === l.id)?.amount?.toString() ?? 0).toFixed(2),
            outstanding: s ? s.accrued.minus(s.collected).toFixed(2) : '0.00',
            overdue: s?.overdue.toFixed(2) ?? '0.00',
            oldestOverdueDays: s?.oldestOverdueDays ?? null,
          };
        });
      const sum = (xs: string[]) => xs.reduce((a, x) => a.plus(x), core.money(0)).toFixed(2);

      // Ödediğimiz kiralar: masraf kartları
      const cat = await tx.expenseCategory.findFirst({ where: { name: PAID_RENT_CATEGORY } });
      const cards = cat ? (await tx.recurringExpense.findMany({ where: { categoryId: cat.id, active: true, ...(f.businessId ? { businessId: f.businessId } : {}) }, orderBy: { name: 'asc' } })).filter((c) => inScope(ctx.scope, c.businessId, c.branchId) && core.isDueInMonth(c, m)) : [];
      const rec = cards.length
        ? await tx.$queryRaw<{ cardId: string; journalId: string; amount: core.Decimal }[]>`
            SELECT j."recurringExpenseId" AS "cardId", j.id AS "journalId", SUM(l.amount) AS amount FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId"
            WHERE j."recurringExpenseId" = ANY(${cards.map((c) => c.id)}::uuid[]) AND j."recurringPeriod" = ${m} AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL AND l.kind IN ('OPEX','COGS')
            GROUP BY j."recurringExpenseId", j.id`
        : [];
      const cps = await tx.counterparty.findMany({ where: { id: { in: cards.map((c) => c.counterpartyId).filter(Boolean) as string[] } }, select: { id: true, name: true } });
      const paid = cards.map((c) => {
        const r = rec.find((x) => x.cardId === c.id);
        const due = core.dueDateOf(c, m);
        return {
          cardId: c.id, name: c.name, businessId: c.businessId, branchId: c.branchId, counterparty: cps.find((x) => x.id === c.counterpartyId)?.name ?? null,
          amount: c.amount?.toFixed(2) ?? null, amountMode: c.amountMode, dueDate: due, endMonth: c.endMonth,
          status: core.occurrenceStatus(due, today, !!r), recorded: r ? { journalId: r.journalId, amount: core.money(r.amount.toString()).toFixed(2) } : null,
        };
      });
      return {
        month: m,
        today,
        received,
        paid,
        totals: {
          expected: sum(received.filter((r) => activeIn(all.find((l) => l.id === r.leaseId)!, m)).map((r) => r.monthlyRent)),
          accrued: sum(received.map((r) => r.accrual?.amount ?? '0')),
          notAccrued: received.filter((r) => !r.accrual && r.active).length,
          collectedThisMonth: sum(received.map((r) => r.collectedThisMonth)),
          outstanding: sum(received.map((r) => r.outstanding)),
          overdue: sum(received.map((r) => r.overdue)),
          paidExpected: sum(paid.map((p) => p.amount ?? '0')),
          paidRecorded: sum(paid.map((p) => p.recorded?.amount ?? '0')),
          paidOpen: paid.filter((p) => !p.recorded).length,
        },
      };
    });
  }

  /** Bir sözleşmenin bir ayını tahakkuk ettirir: gelir (dönem) + kiracıdan alacak (vade = sözleşme ödeme günü) */
  @CenterStaff()
  @Post('kiralar/:id/tahakkuk')
  accrue(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = AccrueDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const l = await this.lease(tx, ctx, id);
      return this.accrueOne(tx, ctx, l, dto.period, dto.amount ?? l.monthlyRent.toFixed(2), `rent:${l.id}:${dto.period}:${dto.idempotencyKey}`, true);
    });
  }

  /** Seçili ayın tahakkuk edilmemiş tüm kiralarını sözleşme tutarıyla tahakkuk ettirir; mevcut olanları atlar */
  @CenterStaff()
  @Post('kiralar/toplu-tahakkuk')
  bulk(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = BulkDto.parse(body);
    return this.db.tx(
      ctx,
      async (tx) => {
        const leases = (await tx.leaseContract.findMany({ where: dto.businessId ? { businessId: dto.businessId } : {} })).filter((l) => inScope(ctx.scope, l.businessId) && activeIn(l, dto.period));
        let created = 0, skipped = 0;
        for (const l of leases) {
          const r = await this.accrueOne(tx, ctx, l, dto.period, l.monthlyRent.toFixed(2), `rent:${l.id}:${dto.period}:${dto.idempotencyKey}`, false);
          if (r.created) created++;
          else skipped++;
        }
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'lease.bulk_accrue', entity: 'lease_contract', entityId: null, data: { period: dto.period, created, skipped } } });
        return { created, skipped };
      },
      { timeoutMs: 60000 },
    );
  }

  /** Kira tahsilatı: kasa/banka girişi + kiracı alacağının kapanması (kısmi olabilir). Gelir yaratmaz. */
  @CenterStaff()
  @Post('kiralar/:id/tahsilat')
  collect(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = CollectDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const l = await this.lease(tx, ctx, id);
      const acc = await tx.moneyAccount.findUnique({ where: { id: dto.accountId } });
      if (!acc || (acc.kind !== 'BANK' && acc.kind !== 'CASH')) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
      if (acc.businessId !== l.businessId) throw new DomainError('Hesap sözleşmenin işletmesine ait değil', 'ACCOUNT_BUSINESS');
      const draft = core.collection({ businessId: l.businessId, branchId: acc.branchId, activityId: l.activityId, date: dto.date, moneyAccount: { key: acc.id, kind: acc.kind }, amount: dto.amount });
      return this.ledger.post(tx, ctx, draft, { idempotencyKey: `rentcol:${dto.idempotencyKey}`, leaseId: l.id, counterpartyId: l.counterpartyId, memo: ['Kira tahsilatı', l.lesseeName, dto.memo].filter(Boolean).join(' · ').slice(0, 300), allocation: 'CENTER' });
    });
  }

  private async accrueOne(tx: Tx, ctx: AuthContext, l: Lease, period: string, amt: string, key: string, strict: boolean) {
    if (!l.active) throw new DomainError('Pasif sözleşmeye tahakkuk girilemez', 'LEASE_INACTIVE');
    if (!activeIn(l, period)) throw new DomainError('Sözleşme bu ayda geçerli değil', 'OUT_OF_TERM');
    const existing = await tx.journal.findFirst({ where: { leaseId: l.id, rentPeriod: period, reversedById: null, reversalOfId: null }, select: { id: true, idempotencyKey: true } });
    if (existing) {
      if (existing.idempotencyKey === key || !strict) return { id: existing.id, created: false };
      throw new DomainError(`${l.lesseeName} için ${period} kirası zaten tahakkuk ettirildi. Yanlışsa kaydı ters çevirip yeniden girin.`, 'ALREADY_ACCRUED', 409);
    }
    const start = fmtDate(l.startDate)!;
    const due = dueOf(l, period);
    // Tahakkuk tarihi ödeme günüdür; sözleşme ay ortasında başlıyorsa başlangıç tarihi
    const date = due < start ? start : due;
    const draft = core.rentAccrual({ businessId: l.businessId, activityId: l.activityId, date, amount: amt });
    return this.ledger.post(tx, ctx, draft, { idempotencyKey: key, leaseId: l.id, rentPeriod: period, counterpartyId: l.counterpartyId, dueDate: date, memo: `${period} kira tahakkuku`, allocation: 'CENTER' });
  }

  /** Sözleşme başına tahakkuklar ve FIFO ile kalan tutarlar */
  private async accruals(tx: Tx, leaseIds: string[], today: string) {
    const out = new Map<string, { items: Accrual[]; accrued: core.Decimal; collected: core.Decimal; overdue: core.Decimal; oldestOverdueDays: number | null }>();
    if (!leaseIds.length) return out;
    const rows = await tx.$queryRaw<{ leaseId: string; journalId: string; type: string; rentPeriod: string | null; date: Date; dueDate: Date | null; amount: core.Decimal }[]>`
      SELECT j."leaseId", j.id AS "journalId", j.type, j."rentPeriod", j.date, j."dueDate", SUM(l.amount) AS amount
      FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId"
      WHERE j."leaseId" = ANY(${leaseIds}::uuid[]) AND l.kind = 'RECEIVABLE' AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
      GROUP BY j."leaseId", j.id, j.type, j."rentPeriod", j.date, j."dueDate"
      ORDER BY j.date, j."createdAt"`;
    for (const id of leaseIds) {
      const mine = rows.filter((r) => r.leaseId === id);
      const items: Accrual[] = [];
      let accrued = core.money(0), collected = core.money(0), advance = core.money(0);
      for (const r of mine) {
        const a = core.money(r.amount.toString());
        if (a.gt(0)) {
          const date = fmtDate(r.date)!;
          let rest = a;
          if (advance.gt(0)) {
            const use = core.Decimal.min(advance, rest);
            advance = advance.minus(use);
            rest = rest.minus(use);
          }
          items.push({ journalId: r.journalId, period: r.rentPeriod, date, due: fmtDate(r.dueDate) ?? date, amount: a, rest });
          accrued = accrued.plus(a);
        } else if (a.lt(0)) {
          let pay = a.abs();
          collected = collected.plus(pay);
          for (const it of items) {
            if (pay.isZero()) break;
            const use = core.Decimal.min(it.rest, pay);
            it.rest = it.rest.minus(use);
            pay = pay.minus(use);
          }
          advance = advance.plus(pay);
        }
      }
      // Ters çevrilen kayıt ve ters kaydı birlikte hesap dışıdır (net etkisi sıfır)
      const live = items;
      let overdue = core.money(0);
      let oldest: number | null = null;
      for (const it of live) {
        if (it.rest.gt(0) && it.due < today) {
          overdue = overdue.plus(it.rest);
          const d = core.daysBetween(it.due, today);
          if (oldest === null || d > oldest) oldest = d;
        }
      }
      out.set(id, { items: live, accrued, collected, overdue, oldestOverdueDays: oldest });
    }
    return out;
  }

  private async lease(tx: Tx, ctx: AuthContext, id: string) {
    const l = await tx.leaseContract.findUnique({ where: { id } });
    if (!l || !inScope(ctx.scope, l.businessId)) throw new NotFoundException({ message: 'Sözleşme bulunamadı', code: 'NOT_FOUND' });
    return l;
  }

  /** Kiracı carisi: seçilen (müşteri türünde) ya da kiracı adıyla bulunan/açılan müşteri */
  private async tenantCari(tx: Tx, ctx: AuthContext, counterpartyId: string | undefined, lesseeName: string) {
    if (counterpartyId) {
      const c = await tx.counterparty.findUnique({ where: { id: counterpartyId } });
      if (!c) throw new DomainError('Cari bulunamadı', 'INVALID_REFERENCE');
      if (c.kind === 'SUPPLIER') throw new DomainError(`${c.name} tedarikçi olarak tanımlı; kiracı müşteri veya müşteri+tedarikçi olmalı`, 'COUNTERPARTY_KIND');
      return c.id;
    }
    const same = (await tx.counterparty.findMany({ select: { id: true, name: true, kind: true } })).find((c) => normalizeName(c.name) === normalizeName(lesseeName));
    if (same) return same.kind === 'SUPPLIER' ? null : same.id;
    const c = await tx.counterparty.create({ data: { tenantId: ctx.tenantId, name: lesseeName.slice(0, 120), kind: 'CUSTOMER', note: 'Kira sözleşmesinden açıldı' } });
    return c.id;
  }
}
