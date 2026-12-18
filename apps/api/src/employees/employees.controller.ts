import { Body, Controller, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, dateOf, fmtDate, isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { syncQuickLoginForEmployee } from '../auth/quick-login.service';
import { assertQuota } from '../common/quota';

const PAYROLL_CATEGORY = 'Personel maaşı';

const EmployeeCreate = z.object({
  businessId: uuid,
  branchId: uuid.nullable().optional(),
  fullName: z.string().trim().min(3, 'Ad soyad en az 3 karakter').max(120),
  title: z.string().trim().min(2).max(60),
  monthlySalary: amount,
  /** Maaşın resmi (bordrolu) kısmı; kalan elden ödenir */
  officialSalary: amount.nullable().optional(),
  /** Aylık SGK işveren maliyeti (bordrodan; sistem hesaplamaz) */
  sgkMonthly: amount.nullable().optional(),
  grossSalary: amount.nullable().optional(),
  bonusMonthly: amount.nullable().optional(),
  mealAllowance: amount.nullable().optional(),
  transportAllowance: amount.nullable().optional(),
  /** Aylık SGK işçi payı (bordrodan; sistem hesaplamaz) */
  sgkEmployee: amount.nullable().optional(),
  payChannel: z.enum(['BANK', 'CASH', 'MIXED']).nullable().optional(),
  startDate: isoDate.optional(),
  note: z.string().trim().max(300).optional(),
});
const EmployeeUpdate = z.object({
  branchId: uuid.nullable().optional(),
  fullName: z.string().trim().min(3).max(120).optional(),
  title: z.string().trim().min(2).max(60).optional(),
  monthlySalary: amount.optional(),
  officialSalary: amount.nullable().optional(),
  sgkMonthly: amount.nullable().optional(),
  grossSalary: amount.nullable().optional(),
  bonusMonthly: amount.nullable().optional(),
  mealAllowance: amount.nullable().optional(),
  transportAllowance: amount.nullable().optional(),
  /** Aylık SGK işçi payı (bordrodan; sistem hesaplamaz) */
  sgkEmployee: amount.nullable().optional(),
  payChannel: z.enum(['BANK', 'CASH', 'MIXED']).nullable().optional(),
  /** Maaş değişikliğinin geçerli olduğu tarih ve gerekçesi (geçmişe yazılır) */
  effectiveFrom: isoDate.optional(),
  changeReason: z.string().trim().max(200).optional(),
  startDate: isoDate.nullable().optional(),
  endDate: isoDate.nullable().optional(),
  active: z.boolean().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
const PayDto = z.object({
  period: month,
  date: isoDate,
  amount: amount.optional(),
  deduction: amount.optional(),
  /** Resmi kısmın ödendiği hesap (genelde banka) */
  accountId: uuid,
  /** Elden ödenen kısım ve hesabı (genelde kasa); verilmezse net tutarın tamamı resmi sayılır */
  cashAmount: amount.optional(),
  cashAccountId: uuid.optional(),
  idempotencyKey: z.string().min(8).max(80),
  memo: z.string().trim().max(200).optional(),
}).refine((d) => !d.cashAmount || Number(d.cashAmount) === 0 || !!d.cashAccountId, { message: 'Elden ödenen kısım için kasa seçin', path: ['cashAccountId'] });
const officialOk = (monthly: string, official: string | null | undefined) => {
  if (official && core.money(official).gt(monthly)) throw new DomainError('Resmi kısım aylık net maaştan büyük olamaz', 'OFFICIAL_EXCEEDS_SALARY');
};
const PAY_FIELDS = ['monthlySalary', 'officialSalary', 'grossSalary', 'bonusMonthly', 'mealAllowance', 'transportAllowance', 'sgkEmployee', 'sgkMonthly', 'payChannel'] as const;
const grossOk = (net: string, gross: string | null | undefined) => {
  if (gross && core.money(gross).lt(net)) throw new DomainError('Brüt ücret net ücretten küçük olamaz', 'GROSS_BELOW_NET');
};
type PayRow = { monthlySalary: { toString(): string }; officialSalary: { toString(): string } | null; grossSalary: { toString(): string } | null; bonusMonthly: { toString(): string } | null; mealAllowance: { toString(): string } | null; transportAllowance: { toString(): string } | null; sgkEmployee: { toString(): string } | null; sgkMonthly: { toString(): string } | null; payChannel: string | null };
const historyRow = (e: PayRow) => ({ monthlySalary: e.monthlySalary.toString(), officialSalary: e.officialSalary?.toString() ?? null, grossSalary: e.grossSalary?.toString() ?? null, bonusMonthly: e.bonusMonthly?.toString() ?? null, mealAllowance: e.mealAllowance?.toString() ?? null, transportAllowance: e.transportAllowance?.toString() ?? null, sgkEmployee: e.sgkEmployee?.toString() ?? null, sgkEmployer: e.sgkMonthly?.toString() ?? null, payChannel: e.payChannel });
/** İşverene aylık maliyet: brüt (yoksa net) + prim + yemek + yol + işveren SGK. Brüt yoksa eksik işaretlenir, uydurulmaz. */
export const employerCost = (e: PayRow) => core.money(e.grossSalary?.toString() ?? e.monthlySalary.toString()).plus(e.bonusMonthly?.toString() ?? 0).plus(e.mealAllowance?.toString() ?? 0).plus(e.transportAllowance?.toString() ?? 0).plus(e.sgkMonthly?.toString() ?? 0);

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
      const split = payroll && all.length ? await this.paidSplit(tx, all.map((e) => e.id), m) : new Map<string, { official: string; cash: string; other: string }>();
      const items = all.map((e) => {
        const p = paid.filter((x) => x.employeeId === e.id);
        const l = last.find((x) => x.employeeId === e.id);
        return {
          id: e.id, businessId: e.businessId, branchId: e.branchId, fullName: e.fullName, title: e.title, active: e.active,
          startDate: fmtDate(e.startDate), endDate: fmtDate(e.endDate), note: e.note,
          jobRoleId: e.jobRoleId, extraRoleIds: e.extraRoleIds, department: e.department, managerId: e.managerId, weeklyTargetMinutes: e.weeklyTargetMinutes, hasAccess: !!e.userId,
          ...(payroll
            ? {
                monthlySalary: e.monthlySalary.toFixed(2),
                officialSalary: e.officialSalary?.toFixed(2) ?? null,
                cashSalary: e.officialSalary ? core.money(e.monthlySalary.toFixed(2)).minus(e.officialSalary.toFixed(2)).toFixed(2) : null,
                sgkMonthly: e.sgkMonthly?.toFixed(2) ?? null,
                grossSalary: e.grossSalary?.toFixed(2) ?? null,
                bonusMonthly: e.bonusMonthly?.toFixed(2) ?? null,
                mealAllowance: e.mealAllowance?.toFixed(2) ?? null,
                transportAllowance: e.transportAllowance?.toFixed(2) ?? null,
                sgkEmployee: e.sgkEmployee?.toFixed(2) ?? null,
                payChannel: e.payChannel,
                employerCost: employerCost(e).toFixed(2),
                paidSplit: split.get(e.id) ?? null,
                paidThisMonth: p.length ? p.reduce((s, x) => s.plus(x.amount.toString()), core.money(0)).toFixed(2) : null,
                lastPayment: l ? { date: fmtDate(l.date), amount: core.money(l.amount.toString()).toFixed(2) } : null,
                advanceBalance: (adv.get(e.id) ?? core.money(0)).toFixed(2),
              }
            : {}),
        };
      });
      const active = all.filter((e) => e.active);
      const sumOf = (es: typeof active, f: (e: (typeof active)[number]) => string | null | undefined) => es.reduce((acc, e) => acc.plus(f(e) ?? 0), core.money(0)).toFixed(2);
      const byBusiness = Array.from(new Set(active.map((e) => e.businessId))).map((b) => {
        const es = active.filter((e) => e.businessId === b);
        return { businessId: b, headcount: es.length, ...(payroll ? { monthlyPayroll: sumOf(es, (e) => e.monthlySalary.toFixed(2)), unpaid: es.filter((e) => !paid.some((p) => p.employeeId === e.id)).length } : {}) };
      });
      // Şube ciro (net satış, aynı ay): personel maliyeti / ciro ve çalışan başına ciro için
      const [yy, mo] = m.split('-').map(Number);
      const monthEnd = new Date(Date.UTC(yy, mo, 0)).toISOString().slice(0, 10);
      const rev = await tx.$queryRaw<{ businessId: string; branchId: string | null; net: string }[]>`
        SELECT l."businessId", l."branchId", (-SUM(l.amount))::text AS net FROM journal_line l
        WHERE l.kind IN ('REVENUE','CONTRA_REVENUE') AND l.date BETWEEN ${`${m}-01`}::date AND ${monthEnd}::date
        GROUP BY 1, 2`;
      const revenueOf = (businessId: string, branchId: string | null) => rev.filter((r) => r.businessId === businessId && (r.branchId ?? '') === (branchId ?? '')).reduce((a, r) => a.plus(r.net), core.money(0));
      // Şube bazında: kaç kişi, net maaş (resmi/elden), SGK maliyeti, toplam maliyet, bu ay ödenen. Maaş rakamları bordro izni ister.
      const unitKey = (e: (typeof active)[number]) => `${e.businessId}|${e.branchId ?? ''}`;
      const byBranch = Array.from(new Set(active.map(unitKey))).map((k) => {
        const es = active.filter((e) => unitKey(e) === k);
        const [businessId, branchId] = k.split('|');
        const revenue = revenueOf(businessId, branchId || null);
        const base = { businessId, branchId: branchId || null, headcount: es.length, revenue: revenue.toFixed(2), revenuePerEmployee: es.length ? revenue.div(es.length).toFixed(2) : null };
        if (!payroll) return base;
        const net = core.money(sumOf(es, (e) => e.monthlySalary.toFixed(2)));
        const withSplit = es.filter((e) => e.officialSalary !== null);
        const official = core.money(sumOf(withSplit, (e) => e.officialSalary!.toFixed(2)));
        const cashPart = core.money(sumOf(withSplit, (e) => e.monthlySalary.toFixed(2))).minus(official);
        const sgk = core.money(sumOf(es, (e) => e.sgkMonthly?.toFixed(2)));
        const paidHere = es.reduce((acc, e) => acc.plus(paid.filter((p) => p.employeeId === e.id).reduce((x, p) => x.plus(p.amount.toString()), core.money(0))), core.money(0));
        const cost = es.reduce((acc, e) => acc.plus(employerCost(e)), core.money(0));
        const sumOpt = (f: (e: (typeof es)[number]) => { toFixed(n: number): string } | null) => core.money(sumOf(es, (e) => f(e)?.toFixed(2)));
        const advance = es.reduce((acc, e) => acc.plus(adv.get(e.id) ?? 0), core.money(0));
        return {
          ...base,
          gross: sumOpt((e) => e.grossSalary).toFixed(2),
          grossMissing: es.filter((e) => e.grossSalary === null).length,
          bonus: sumOpt((e) => e.bonusMonthly).toFixed(2),
          meal: sumOpt((e) => e.mealAllowance).toFixed(2),
          transport: sumOpt((e) => e.transportAllowance).toFixed(2),
          advance: advance.toFixed(2),
          sgkEmployee: sumOpt((e) => e.sgkEmployee).toFixed(2),
          /** Personel maliyeti / net satış (%); ciro yoksa hesaplanmaz */
          costToRevenuePct: revenue.gt(0) ? cost.div(revenue).times(100).toDecimalPlaces(1).toFixed(1) : null,
          monthlyPayroll: net.toFixed(2),
          official: official.toFixed(2),
          cash: cashPart.toFixed(2),
          /** Resmi/elden ayrımı girilmemiş personelin maaş toplamı (uydurulmaz, ayrı gösterilir) */
          unsplit: net.minus(official).minus(cashPart).toFixed(2),
          splitMissing: es.length - withSplit.length,
          sgk: sgk.toFixed(2),
          sgkMissing: es.filter((e) => !e.sgkMonthly).length,
          /** İşverene toplam maliyet: brüt (yoksa net) + prim + yemek + yol + işveren SGK */
          totalCost: cost.toFixed(2),
          paidThisMonth: paidHere.toFixed(2),
          unpaid: es.filter((e) => !paid.some((p) => p.employeeId === e.id)).length,
        };
      });
      const t = (k: 'monthlyPayroll' | 'official' | 'cash' | 'unsplit' | 'sgk' | 'totalCost' | 'paidThisMonth' | 'gross' | 'bonus' | 'meal' | 'transport' | 'advance' | 'sgkEmployee' | 'revenue') => byBranch.reduce((acc, b) => acc.plus((b as Record<string, unknown>)[k] as string ?? 0), core.money(0)).toFixed(2);
      return {
        month: m,
        canSeePayroll: payroll,
        items,
        byBusiness,
        byBranch,
        totals: {
          headcount: active.length,
          ...(payroll
            ? { gross: t('gross'), grossMissing: active.filter((e) => e.grossSalary === null).length, bonus: t('bonus'), meal: t('meal'), transport: t('transport'), advance: t('advance'), sgkEmployee: t('sgkEmployee'), revenue: t('revenue'), costToRevenuePct: core.money(t('revenue')).gt(0) ? core.money(t('totalCost')).div(t('revenue')).times(100).toDecimalPlaces(1).toFixed(1) : null, revenuePerEmployee: active.length ? core.money(t('revenue')).div(active.length).toFixed(2) : null, monthlyPayroll: t('monthlyPayroll'), official: t('official'), cash: t('cash'), unsplit: t('unsplit'), splitMissing: active.filter((e) => e.officialSalary === null).length, sgk: t('sgk'), sgkMissing: active.filter((e) => !e.sgkMonthly).length, totalCost: t('totalCost'), paidThisMonth: t('paidThisMonth'), unpaid: byBusiness.reduce((acc, b) => acc + (b.unpaid ?? 0), 0) }
            : {}),
        },
      };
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
      officialOk(dto.monthlySalary, dto.officialSalary);
      grossOk(dto.monthlySalary, dto.grossSalary);
      await assertQuota(tx, 'activeEmployee');
      const e = await tx.employee.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, branchId: dto.branchId ?? null, fullName: dto.fullName, title: dto.title, monthlySalary: dto.monthlySalary, officialSalary: dto.officialSalary ?? null, sgkMonthly: dto.sgkMonthly ?? null, grossSalary: dto.grossSalary ?? null, bonusMonthly: dto.bonusMonthly ?? null, mealAllowance: dto.mealAllowance ?? null, transportAllowance: dto.transportAllowance ?? null, sgkEmployee: dto.sgkEmployee ?? null, payChannel: dto.payChannel ?? null, startDate: dto.startDate ? dateOf(dto.startDate) : null, note: dto.note || null } });
      await tx.employeePayHistory.create({ data: { tenantId: ctx.tenantId, employeeId: e.id, effectiveFrom: dateOf(dto.startDate ?? core.todayInTz()), ...historyRow(e), reason: 'İşe giriş', changedById: ctx.userId } });
      await tx.employeeAssignment.create({ data: { tenantId: ctx.tenantId, employeeId: e.id, effectiveFrom: dateOf(dto.startDate ?? core.todayInTz()), businessId: e.businessId, branchId: e.branchId, reason: 'İşe giriş', changedById: ctx.userId } });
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
      officialOk(dto.monthlySalary ?? e.monthlySalary.toFixed(2), dto.officialSalary === undefined ? e.officialSalary?.toFixed(2) : dto.officialSalary);
      grossOk(dto.monthlySalary ?? e.monthlySalary.toFixed(2), dto.grossSalary === undefined ? e.grossSalary?.toFixed(2) : dto.grossSalary);
      if (dto.branchId) {
        if (!inScope(ctx.scope, e.businessId, dto.branchId)) throw new DomainError('Kapsam dışı şube', 'OUT_OF_SCOPE', 403);
        await this.branchOf(tx, dto.branchId, e.businessId, core.todayInTz());
      }
      if (dto.active === true && !e.active) await assertQuota(tx, 'activeEmployee');
      await tx.employee.update({
        where: { id },
        data: {
          branchId: dto.branchId === undefined ? undefined : dto.branchId, fullName: dto.fullName, title: dto.title, monthlySalary: dto.monthlySalary,
          officialSalary: dto.officialSalary, sgkMonthly: dto.sgkMonthly,
          grossSalary: dto.grossSalary, bonusMonthly: dto.bonusMonthly, mealAllowance: dto.mealAllowance, transportAllowance: dto.transportAllowance, sgkEmployee: dto.sgkEmployee, payChannel: dto.payChannel,
          startDate: dto.startDate === undefined ? undefined : dto.startDate ? dateOf(dto.startDate) : null,
          endDate: dto.endDate === undefined ? undefined : dto.endDate ? dateOf(dto.endDate) : null,
          // Çıkış tarihi girilen personel pasife alınır
          active: dto.active ?? (dto.endDate ? false : undefined),
          note: dto.note === undefined ? undefined : dto.note || null,
        },
      });
      // Maaşla ilgili alan değiştiyse geçmişe yeni satır (eski değerler önceki satırda kalır)
      const after = await tx.employee.findUniqueOrThrow({ where: { id } });
      // Paket 09.23: ayrılan/pasife alınan personelin hızlı giriş kartı ve oturumları kapanır
      await syncQuickLoginForEmployee(tx, ctx.tenantId, e, after, ctx.userId);
      // Paket 09.8: şube değişikliği görev/şube tarihçesine
      if (e.branchId !== after.branchId) await tx.employeeAssignment.create({ data: { tenantId: ctx.tenantId, employeeId: id, effectiveFrom: dateOf(dto.effectiveFrom ?? core.todayInTz()), businessId: after.businessId, branchId: after.branchId, jobRoleId: after.jobRoleId, department: after.department, reason: dto.changeReason || null, changedById: ctx.userId } });
      const changed = PAY_FIELDS.filter((k) => String(e[k] ?? '') !== String(after[k] ?? ''));
      if (changed.length) await tx.employeePayHistory.create({ data: { tenantId: ctx.tenantId, employeeId: id, effectiveFrom: dateOf(dto.effectiveFrom ?? core.todayInTz()), ...historyRow(after), reason: dto.changeReason || null, changedById: ctx.userId } });
      // Denetim kaydında maaş tutarı tutulmaz; yalnız değişen alan adları
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'employee.update', entity: 'employee', entityId: id, data: { fields: Object.keys(dto) } } });
      return { ok: true };
    });
  }

  /** Maaş değişiklik geçmişi (yalnız bordro izni) */
  @CenterStaff()
  @RequirePermission('payroll')
  @Get(':id/maas-gecmisi')
  history(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      await this.load(tx, ctx, id);
      const rows = await tx.employeePayHistory.findMany({ where: { employeeId: id }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] });
      const users = new Map((await tx.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const d = (v: { toFixed(n: number): string } | null) => v?.toFixed(2) ?? null;
      return {
        items: rows.map((r) => ({ id: r.id, effectiveFrom: fmtDate(r.effectiveFrom), monthlySalary: r.monthlySalary.toFixed(2), officialSalary: d(r.officialSalary), grossSalary: d(r.grossSalary), bonusMonthly: d(r.bonusMonthly), mealAllowance: d(r.mealAllowance), transportAllowance: d(r.transportAllowance), sgkEmployee: d(r.sgkEmployee), sgkEmployer: d(r.sgkEmployer), payChannel: r.payChannel, reason: r.reason, changedBy: r.changedById ? (users.get(r.changedById) ?? '—') : null, createdAt: r.createdAt.toISOString() })),
      };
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
      const cashPart = core.money(dto.cashAmount ?? 0);
      let cash: { moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: string } | null = null;
      if (cashPart.gt(0)) {
        const cacc = await tx.moneyAccount.findUnique({ where: { id: dto.cashAccountId! } });
        if (!cacc || (cacc.kind !== 'BANK' && cacc.kind !== 'CASH')) throw new DomainError('Elden ödeme için kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
        if (cacc.businessId !== e.businessId) throw new DomainError('Maaş, personelin bağlı olduğu işletmenin hesabından ödenir (pilot kuralı)', 'PAYROLL_CROSS_BUSINESS');
        if (cashPart.gt(gross.minus(deduction))) throw new DomainError('Elden ödenen kısım net ödenecek tutardan büyük olamaz', 'CASH_EXCEEDS_NET');
        cash = { moneyAccount: { key: cacc.id, kind: cacc.kind }, amount: cashPart.toFixed(2) };
      }
      const draft = core.salaryPaid({ businessId: e.businessId, branchId: e.branchId, date: dto.date, moneyAccount: { key: acc.id, kind: acc.kind }, gross: gross.toFixed(2), deduction: deduction.toFixed(2), category: PAYROLL_CATEGORY, cash });
      const memo = [`${dto.period} maaşı`, cash ? `elden ${cashPart.toFixed(2)}` : null, deduction.gt(0) ? `avans kesintisi ${deduction.toFixed(2)}` : null, dto.memo].filter(Boolean).join(' · ').slice(0, 300);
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

  /** Bu ay ödenen maaşın resmi / elden kısmı (para satırı etiketlerinden; etiketsiz eski kayıtlar "ayrımsız") */
  private async paidSplit(tx: Tx, ids: string[], m: string) {
    const [y, mm] = m.split('-').map(Number);
    const end = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    const rows = await tx.$queryRaw<{ employeeId: string; category: string | null; amount: core.Decimal }[]>`
      SELECT j."employeeId", l.category, -SUM(l.amount) AS amount
      FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.kind IN ('CASH','BANK')
      WHERE j."employeeId" = ANY(${ids}::uuid[]) AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL AND j.type = 'EXPENSE'
        AND (j."salaryPeriod" = ${m} OR (j."salaryPeriod" IS NULL AND j.date BETWEEN ${`${m}-01`}::date AND ${end}::date))
      GROUP BY 1, 2`;
    const out = new Map<string, { official: string; cash: string; other: string }>();
    for (const r of rows) {
      const cur = out.get(r.employeeId) ?? { official: '0.00', cash: '0.00', other: '0.00' };
      const k = r.category === core.SALARY_CASH_LABEL ? 'cash' : r.category === core.SALARY_OFFICIAL_LABEL ? 'official' : 'other';
      cur[k] = core.money(cur[k]).plus(r.amount.toString()).toFixed(2);
      out.set(r.employeeId, cur);
    }
    return out;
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
