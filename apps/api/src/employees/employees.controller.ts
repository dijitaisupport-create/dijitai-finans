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
  /** Net maaşın elden ödenen kısmı (0 = tamamı resmî) */
  cashSalary: amount.optional(),
  /** Aylık işveren SGK ve vergi maliyeti (elle) */
  sgkMonthly: amount.nullable().optional(),
  startDate: isoDate.optional(),
  note: z.string().trim().max(300).optional(),
});
const EmployeeUpdate = z.object({
  branchId: uuid.nullable().optional(),
  fullName: z.string().trim().min(3).max(120).optional(),
  title: z.string().trim().min(2).max(60).optional(),
  monthlySalary: amount.optional(),
  cashSalary: amount.optional(),
  sgkMonthly: amount.nullable().optional(),
  startDate: isoDate.nullable().optional(),
  endDate: isoDate.nullable().optional(),
  active: z.boolean().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
const PayDto = z.object({
  period: month, date: isoDate, amount: amount.optional(), deduction: amount.optional(), accountId: uuid,
  /** Elden ödenen kısım ve kasası (verilmezse tamamı accountId'den) */
  cashAmount: amount.optional(), cashAccountId: uuid.optional(),
  idempotencyKey: z.string().min(8).max(80), memo: z.string().trim().max(200).optional(),
});
const AdvanceDto = z.object({ date: isoDate, amount, accountId: uuid, idempotencyKey: z.string().min(8).max(80), memo: z.string().trim().max(200).optional() });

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
      const adv = payroll ? await this.advanceBalances(tx, all.map((e) => e.id)) : new Map<string, core.Decimal>();
      const items = all.map((e) => {
        const p = paid.filter((x) => x.employeeId === e.id);
        const l = last.find((x) => x.employeeId === e.id);
        return {
          id: e.id, businessId: e.businessId, branchId: e.branchId, fullName: e.fullName, title: e.title, active: e.active,
          startDate: fmtDate(e.startDate), endDate: fmtDate(e.endDate), note: e.note,
          ...(payroll
            ? {
                monthlySalary: e.monthlySalary.toFixed(2),
                cashSalary: e.cashSalary.toFixed(2),
                officialSalary: e.monthlySalary.minus(e.cashSalary).toFixed(2),
                sgkMonthly: e.sgkMonthly?.toFixed(2) ?? null,
                paidThisMonth: p.length ? p.reduce((s, x) => s.plus(x.amount.toString()), core.money(0)).toFixed(2) : null,
                lastPayment: l ? { date: fmtDate(l.date), amount: core.money(l.amount.toString()).toFixed(2) } : null,
                advanceBalance: (adv.get(e.id) ?? core.money(0)).toFixed(2),
              }
            : {}),
        };
      });
      const active = all.filter((e) => e.active);
      const byBusiness = Array.from(new Set(active.map((e) => e.businessId))).map((b) => {
        const es = active.filter((e) => e.businessId === b);
        return { businessId: b, headcount: es.length, ...(payroll ? { monthlyPayroll: es.reduce((s, e) => s.plus(e.monthlySalary.toString()), core.money(0)).toFixed(2), unpaid: es.filter((e) => !paid.some((p) => p.employeeId === e.id)).length } : {}) };
      });
      // Şube bazında: kişi sayısı ve (bordro izniyle) maaş, resmî/elden kırılımı, SGK ve toplam maliyet
      const unitKeys = Array.from(new Set(active.map((e) => `${e.businessId}|${e.branchId ?? ''}`)));
      const D = (x: core.Decimal.Value) => core.money(x.toString());
      const byBranch = unitKeys.map((k) => {
        const [businessId, branchId] = k.split('|');
        const es = active.filter((e) => e.businessId === businessId && (e.branchId ?? '') === branchId);
        if (!payroll) return { businessId, branchId: branchId || null, headcount: es.length };
        const salary = es.reduce((a, e) => a.plus(D(e.monthlySalary)), core.money(0));
        const cash = es.reduce((a, e) => a.plus(D(e.cashSalary)), core.money(0));
        const sgk = es.reduce((a, e) => a.plus(D(e.sgkMonthly ?? 0)), core.money(0));
        const sgkMissing = es.filter((e) => e.sgkMonthly === null).length;
        return {
          businessId, branchId: branchId || null, headcount: es.length,
          monthlyPayroll: salary.toFixed(2), official: salary.minus(cash).toFixed(2), cash: cash.toFixed(2),
          sgk: sgk.toFixed(2), sgkMissing, totalCost: salary.plus(sgk).toFixed(2),
          paidThisMonth: paid.filter((p) => es.some((e) => e.id === p.employeeId)).reduce((a, p) => a.plus(p.amount.toString()), core.money(0)).toFixed(2),
        };
      });
      return { month: m, canSeePayroll: payroll, items, byBusiness, byBranch, totals: { headcount: active.length, ...(payroll ? { monthlyPayroll: byBusiness.reduce((s, b) => s.plus(b.monthlyPayroll ?? 0), core.money(0)).toFixed(2), unpaid: byBusiness.reduce((s, b) => s + (b.unpaid ?? 0), 0) } : {}) } };
    });
  }

  @CenterStaff()
  @RequirePermission('payroll')
  @Post()
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = EmployeeCreate.parse(body);
    if (dto.cashSalary && core.money(dto.cashSalary).gt(dto.monthlySalary)) throw new DomainError('Elden ödenen kısım aylık net maaştan büyük olamaz', 'CASH_SALARY');
    return this.db.tx(ctx, async (tx) => {
      if (!inScope(ctx.scope, dto.businessId, dto.branchId ?? null)) throw new DomainError('Kapsam dışı işletme/şube', 'OUT_OF_SCOPE', 403);
      if (dto.branchId) await this.branchOf(tx, dto.branchId, dto.businessId, dto.startDate ?? core.todayInTz());
      const e = await tx.employee.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, branchId: dto.branchId ?? null, fullName: dto.fullName, title: dto.title, monthlySalary: dto.monthlySalary, cashSalary: dto.cashSalary ?? '0', sgkMonthly: dto.sgkMonthly ?? null, startDate: dto.startDate ? dateOf(dto.startDate) : null, note: dto.note || null } });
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
      const sal = core.money(dto.monthlySalary ?? e.monthlySalary.toFixed(2));
      if (core.money(dto.cashSalary ?? e.cashSalary.toFixed(2)).gt(sal)) throw new DomainError('Elden ödenen kısım aylık net maaştan büyük olamaz', 'CASH_SALARY');
      if (dto.branchId) {
        if (!inScope(ctx.scope, e.businessId, dto.branchId)) throw new DomainError('Kapsam dışı şube', 'OUT_OF_SCOPE', 403);
        await this.branchOf(tx, dto.branchId, e.businessId, core.todayInTz());
      }
      await tx.employee.update({
        where: { id },
        data: {
          branchId: dto.branchId === undefined ? undefined : dto.branchId, fullName: dto.fullName, title: dto.title, monthlySalary: dto.monthlySalary,
          cashSalary: dto.cashSalary, sgkMonthly: dto.sgkMonthly === undefined ? undefined : dto.sgkMonthly,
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
      const gross = core.money(dto.amount ?? e.monthlySalary.toFixed(2));
      const deduction = core.money(dto.deduction ?? 0);
      if (deduction.gt(0)) {
        const open = (await this.advanceBalances(tx, [e.id])).get(e.id) ?? core.money(0);
        if (deduction.gt(open)) throw new DomainError(`Kesinti açık avanstan (${open.toFixed(2)} TL) fazla olamaz`, 'DEDUCTION_EXCEEDS_ADVANCE');
        if (deduction.gt(gross)) throw new DomainError('Kesinti maaştan fazla olamaz', 'DEDUCTION_EXCEEDS_SALARY');
      }
      // Elden kısım: ayrı kasadan; tutar verilmezse karttaki elden kısım (kasa seçildiyse)
      let cashPart: { moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: string } | null = null;
      const cashAmt = core.money(dto.cashAmount ?? (dto.cashAccountId ? e.cashSalary.toFixed(2) : 0));
      if (cashAmt.gt(0)) {
        if (!dto.cashAccountId) throw new DomainError('Elden ödenen kısım için kasa seçin', 'CASH_ACCOUNT_REQUIRED');
        const ca = await tx.moneyAccount.findUnique({ where: { id: dto.cashAccountId } });
        if (!ca || ca.kind !== 'CASH') throw new DomainError('Elden ödeme yalnız kasadan yapılır', 'ACCOUNT_KIND');
        if (ca.businessId !== e.businessId) throw new DomainError('Maaş, personelin bağlı olduğu işletmenin hesabından ödenir (pilot kuralı)', 'PAYROLL_CROSS_BUSINESS');
        if (cashAmt.gt(gross.minus(deduction))) throw new DomainError('Elden ödenen kısım net ödenecek tutardan büyük olamaz', 'CASH_EXCEEDS_NET');
        cashPart = { moneyAccount: { key: ca.id, kind: 'CASH' }, amount: cashAmt.toFixed(2) };
      }
      const draft = core.salaryPaid({ businessId: e.businessId, branchId: e.branchId, date: dto.date, moneyAccount: { key: acc.id, kind: acc.kind }, gross: gross.toFixed(2), deduction: deduction.toFixed(2), category: PAYROLL_CATEGORY, cashPart });
      const official = gross.minus(deduction).minus(cashAmt);
      const memo = [`${dto.period} maaşı`, cashPart ? `resmî ${official.toFixed(2)}, elden ${cashAmt.toFixed(2)}` : null, deduction.gt(0) ? `avans kesintisi ${deduction.toFixed(2)}` : null, dto.memo].filter(Boolean).join(' · ').slice(0, 300);
      return this.ledger.post(tx, ctx, draft, { idempotencyKey: key, employeeId: e.id, salaryPeriod: dto.period, memo, allocation: 'CENTER' });
    });
  }

  /** Personel avansı: avans alacağı doğar, gider oluşmaz. Yalnız personelin işletmesinin kasası/bankasından. */
  @CenterStaff()
  @RequirePermission('payroll')
  @Post(':id/avans')
  advance(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.advanceMove(ctx, id, body, 'ADVANCE');
  }

  /** Avansın nakit olarak geri ödenmesi (gelir değildir); açık avansı aşamaz */
  @CenterStaff()
  @RequirePermission('payroll')
  @Post(':id/avans-iade')
  repay(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.advanceMove(ctx, id, body, 'REPAY');
  }

  /** Personelin avans hareketleri ve açık bakiyesi */
  @CenterStaff()
  @RequirePermission('payroll')
  @Get(':id/avanslar')
  advances(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.load(tx, ctx, id);
      const rows = await tx.$queryRaw<{ journalId: string; type: string; date: Date; memo: string | null; amount: core.Decimal }[]>`
        SELECT j.id AS "journalId", j.type, j.date, j.memo, SUM(l.amount) AS amount
        FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.kind = 'ADVANCE'
        WHERE j."employeeId" = ${e.id}::uuid AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
        GROUP BY j.id ORDER BY j.date, j."createdAt"`;
      const balance = rows.reduce((s, r) => s.plus(r.amount.toString()), core.money(0));
      return {
        balance: balance.toFixed(2),
        items: rows.map((r) => ({ journalId: r.journalId, date: fmtDate(r.date), kind: r.type === 'EMPLOYEE_ADVANCE' ? 'ADVANCE' : r.type === 'ADVANCE_REPAYMENT' ? 'REPAYMENT' : 'DEDUCTION', memo: r.memo, amount: core.money(r.amount.toString()).toFixed(2) })),
      };
    });
  }

  private advanceMove(ctx: AuthContext, id: string, body: unknown, mode: 'ADVANCE' | 'REPAY') {
    uuid.parse(id);
    const dto = AdvanceDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.load(tx, ctx, id);
      const key = `${mode === 'ADVANCE' ? 'advance' : 'advance-repay'}:${dto.idempotencyKey}`;
      const prior = await tx.journal.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: key } }, select: { id: true } });
      if (prior) return { id: prior.id, created: false };
      if (mode === 'ADVANCE' && !e.active) throw new DomainError('Pasif personele avans verilemez', 'EMPLOYEE_INACTIVE');
      const acc = await tx.moneyAccount.findUnique({ where: { id: dto.accountId } });
      if (!acc || (acc.kind !== 'BANK' && acc.kind !== 'CASH')) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
      if (acc.businessId !== e.businessId) throw new DomainError('Avans, personelin bağlı olduğu işletmenin hesabından verilir (pilot kuralı)', 'PAYROLL_CROSS_BUSINESS');
      if (mode === 'REPAY') {
        const open = (await this.advanceBalances(tx, [e.id])).get(e.id) ?? core.money(0);
        if (core.money(dto.amount).gt(open)) throw new DomainError(`İade açık avanstan (${open.toFixed(2)} TL) fazla olamaz`, 'REPAYMENT_EXCEEDS_ADVANCE');
      }
      const p = { businessId: e.businessId, branchId: e.branchId, date: dto.date, moneyAccount: { key: acc.id, kind: acc.kind }, amount: dto.amount };
      const draft = mode === 'ADVANCE' ? core.employeeAdvance(p) : core.advanceRepayment(p);
      const memo = [mode === 'ADVANCE' ? 'Personel avansı' : 'Avans iadesi', dto.memo].filter(Boolean).join(' · ').slice(0, 300);
      return this.ledger.post(tx, ctx, draft, { idempotencyKey: key, employeeId: e.id, memo, allocation: 'CENTER' });
    });
  }

  /** Açık avans bakiyesi (ters kaydı olmayan avans, iade ve kesintiler) */
  private async advanceBalances(tx: Tx, ids: string[]) {
    const rows = ids.length ? await tx.$queryRaw<{ employeeId: string; balance: core.Decimal }[]>`
      SELECT j."employeeId", SUM(l.amount) AS balance
      FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.kind = 'ADVANCE'
      WHERE j."employeeId" = ANY(${ids}::uuid[]) AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
      GROUP BY j."employeeId"` : [];
    return new Map(rows.map((r) => [r.employeeId, core.money(r.balance.toString())]));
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
