import { Body, Controller, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, dateOf, fmtDate, isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

const PAYROLL_CATEGORY = 'Personel maaşı';

const EmployeeCreate = z.object({
  businessId: uuid,
  branchId: uuid.nullable().optional(),
  fullName: z.string().trim().min(3, 'Ad soyad en az 3 karakter').max(120),
  title: z.string().trim().min(2).max(60),
  monthlySalary: amount,
  startDate: isoDate.optional(),
  note: z.string().trim().max(300).optional(),
});
const EmployeeUpdate = z.object({
  branchId: uuid.nullable().optional(),
  fullName: z.string().trim().min(3).max(120).optional(),
  title: z.string().trim().min(2).max(60).optional(),
  monthlySalary: amount.optional(),
  startDate: isoDate.nullable().optional(),
  endDate: isoDate.nullable().optional(),
  active: z.boolean().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
const PayDto = z.object({ period: month, date: isoDate, amount: amount.optional(), accountId: uuid, idempotencyKey: z.string().min(8).max(80), memo: z.string().trim().max(200).optional() });

/**
 * Personel kartları. Kart kullanıcı hesabı açmaz. Ad ve unvan merkez ekibine (kapsamındaki işletmeler),
 * maaş ve maaş ödemeleri yalnız bordro iznine görünür. Patron erişemez. Her işletme yalnız kendi personelinin maaşını öder.
 */
@Controller('personel')
export class EmployeesController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ businessId: uuid.optional(), month: month.optional() }).parse(q);
    const today = core.todayInTz();
    const m = f.month ?? today.slice(0, 7);
    const payroll = hasPermission(ctx, 'payroll');
    return this.db.tx(ctx, async (tx) => {
      const all = (await tx.employee.findMany({ where: f.businessId ? { businessId: f.businessId } : {}, orderBy: [{ active: 'desc' }, { fullName: 'asc' }] })).filter((e) => inScope(ctx.scope, e.businessId, e.branchId));
      const paid = payroll && all.length ? await this.paidIn(tx, all.map((e) => e.id), m) : [];
      const last = payroll && all.length
        ? await tx.$queryRaw<{ employeeId: string; date: Date; amount: core.Decimal }[]>`
            SELECT DISTINCT ON (j."employeeId") j."employeeId", j.date, SUM(l.amount) OVER (PARTITION BY j.id) AS amount
            FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.kind = 'OPEX'
            WHERE j."employeeId" = ANY(${all.map((e) => e.id)}::uuid[]) AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
            ORDER BY j."employeeId", j.date DESC`
        : [];
      const items = all.map((e) => {
        const p = paid.filter((x) => x.employeeId === e.id);
        const l = last.find((x) => x.employeeId === e.id);
        return {
          id: e.id, businessId: e.businessId, branchId: e.branchId, fullName: e.fullName, title: e.title, active: e.active,
          startDate: fmtDate(e.startDate), endDate: fmtDate(e.endDate), note: e.note,
          ...(payroll
            ? {
                monthlySalary: e.monthlySalary.toFixed(2),
                paidThisMonth: p.length ? p.reduce((s, x) => s.plus(x.amount.toString()), core.money(0)).toFixed(2) : null,
                lastPayment: l ? { date: fmtDate(l.date), amount: core.money(l.amount.toString()).toFixed(2) } : null,
              }
            : {}),
        };
      });
      const active = all.filter((e) => e.active);
      const byBusiness = Array.from(new Set(active.map((e) => e.businessId))).map((b) => {
        const es = active.filter((e) => e.businessId === b);
        return { businessId: b, headcount: es.length, ...(payroll ? { monthlyPayroll: es.reduce((s, e) => s.plus(e.monthlySalary.toString()), core.money(0)).toFixed(2), unpaid: es.filter((e) => !paid.some((p) => p.employeeId === e.id)).length } : {}) };
      });
      return { month: m, canSeePayroll: payroll, items, byBusiness, totals: { headcount: active.length, ...(payroll ? { monthlyPayroll: byBusiness.reduce((s, b) => s.plus(b.monthlyPayroll ?? 0), core.money(0)).toFixed(2), unpaid: byBusiness.reduce((s, b) => s + (b.unpaid ?? 0), 0) } : {}) } };
    });
  }

  @CenterStaff()
  @RequirePermission('payroll')
  @Post()
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = EmployeeCreate.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!inScope(ctx.scope, dto.businessId, dto.branchId ?? null)) throw new DomainError('Kapsam dışı işletme/şube', 'OUT_OF_SCOPE', 403);
      if (dto.branchId) await this.branchOf(tx, dto.branchId, dto.businessId, dto.startDate ?? core.todayInTz());
      const e = await tx.employee.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, branchId: dto.branchId ?? null, fullName: dto.fullName, title: dto.title, monthlySalary: dto.monthlySalary, startDate: dto.startDate ? dateOf(dto.startDate) : null, note: dto.note || null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'employee.create', entity: 'employee', entityId: e.id, data: { businessId: dto.businessId } } });
      return { id: e.id };
    });
  }

  /** İşletme değiştirilemez: başka işletmeye geçen personel için çıkış tarihi girilip yeni kart açılır (maaşı yeni işletme öder). */
  @CenterStaff()
  @RequirePermission('payroll')
  @Put(':id')
  update(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = EmployeeUpdate.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.load(tx, ctx, id);
      const start = dto.startDate === undefined ? fmtDate(e.startDate) : dto.startDate;
      const end = dto.endDate === undefined ? fmtDate(e.endDate) : dto.endDate;
      if (start && end && end < start) throw new DomainError('Çıkış tarihi giriş tarihinden önce olamaz', 'DATES');
      if (dto.branchId) {
        if (!inScope(ctx.scope, e.businessId, dto.branchId)) throw new DomainError('Kapsam dışı şube', 'OUT_OF_SCOPE', 403);
        await this.branchOf(tx, dto.branchId, e.businessId, core.todayInTz());
      }
      await tx.employee.update({
        where: { id },
        data: {
          branchId: dto.branchId === undefined ? undefined : dto.branchId, fullName: dto.fullName, title: dto.title, monthlySalary: dto.monthlySalary,
          startDate: dto.startDate === undefined ? undefined : dto.startDate ? dateOf(dto.startDate) : null,
          endDate: dto.endDate === undefined ? undefined : dto.endDate ? dateOf(dto.endDate) : null,
          // Çıkış tarihi girilen personel pasife alınır
          active: dto.active ?? (dto.endDate ? false : undefined),
          note: dto.note === undefined ? undefined : dto.note || null,
        },
      });
      // Denetim kaydında maaş tutarı tutulmaz; yalnız değişen alan adları
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'employee.update', entity: 'employee', entityId: id, data: { fields: Object.keys(dto) } } });
      return { ok: true };
    });
  }

  /** Maaş ödemesi: gider (Personel maaşı, personelin şubesi) + kasa/banka çıkışı. Bir personel için bir ay bir kez. */
  @CenterStaff()
  @RequirePermission('payroll')
  @Post(':id/maas')
  pay(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = PayDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.load(tx, ctx, id);
      if (!e.active) throw new DomainError('Pasif personele maaş ödemesi girilemez', 'EMPLOYEE_INACTIVE');
      if (dto.date.slice(0, 7) < dto.period) throw new DomainError('Maaş, ait olduğu aydan önce ödenmiş görünemez', 'DATES');
      const key = `salary:${dto.idempotencyKey}`;
      const existing = await this.paidIn(tx, [e.id], dto.period);
      if (existing.length) {
        if (existing.some((x) => x.idempotencyKey === key)) return { id: existing[0].journalId, created: false };
        throw new DomainError(`${e.fullName} için ${dto.period} maaşı zaten kaydedildi. Yanlışsa kaydı ters çevirip yeniden girin.`, 'ALREADY_PAID', 409);
      }
      const acc = await tx.moneyAccount.findUnique({ where: { id: dto.accountId } });
      if (!acc || (acc.kind !== 'BANK' && acc.kind !== 'CASH')) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
      if (acc.businessId !== e.businessId) throw new DomainError('Maaş, personelin bağlı olduğu işletmenin hesabından ödenir (pilot kuralı)', 'PAYROLL_CROSS_BUSINESS');
      const draft = core.expensePaid({ businessId: e.businessId, branchId: e.branchId, date: dto.date, moneyAccount: { key: acc.id, kind: acc.kind }, amount: dto.amount ?? e.monthlySalary.toFixed(2), category: PAYROLL_CATEGORY });
      return this.ledger.post(tx, ctx, draft, { idempotencyKey: key, employeeId: e.id, salaryPeriod: dto.period, memo: [`${dto.period} maaşı`, dto.memo].filter(Boolean).join(' · ').slice(0, 300), allocation: 'CENTER' });
    });
  }

  /** Bir ayın maaş ödemeleri: dönemi işaretli kayıt ya da dönemsiz (elle girilmiş) o ay içindeki ödeme */
  private async paidIn(tx: Tx, ids: string[], m: string) {
    const [y, mm] = m.split('-').map(Number);
    const end = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    return tx.$queryRaw<{ employeeId: string; journalId: string; idempotencyKey: string; amount: core.Decimal }[]>`
      SELECT j."employeeId", j.id AS "journalId", j."idempotencyKey", SUM(l.amount) AS amount
      FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.kind = 'OPEX'
      WHERE j."employeeId" = ANY(${ids}::uuid[]) AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
        AND (j."salaryPeriod" = ${m} OR (j."salaryPeriod" IS NULL AND j.date BETWEEN ${`${m}-01`}::date AND ${end}::date))
      GROUP BY j."employeeId", j.id, j."idempotencyKey"`;
  }

  private async branchOf(tx: Tx, branchId: string, businessId: string, date: string) {
    const a = await tx.$queryRaw<{ businessId: string }[]>`
      SELECT "businessId" FROM branch_assignment WHERE "branchId" = ${branchId}::uuid
        AND "validFrom" <= ${date}::date AND ("validTo" IS NULL OR "validTo" >= ${date}::date)`;
    if (a[0]?.businessId !== businessId) throw new DomainError('Şube bu tarihte personelin işletmesine bağlı değil', 'BRANCH_BUSINESS');
  }

  private async load(tx: Tx, ctx: AuthContext, id: string) {
    const e = await tx.employee.findUnique({ where: { id } });
    if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
    return e;
  }

}
