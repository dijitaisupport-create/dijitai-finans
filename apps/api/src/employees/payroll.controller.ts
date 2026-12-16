import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, fmtDate, isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { openLines } from '../counterparties/counterparties.controller';

/** SGK kurumu cari adı; ilk tahakkukta oluşturulur */
export const SGK_PARTY = 'SGK (Sosyal Güvenlik Kurumu)';
const SGK_EMPLOYER = 'SGK işveren primi';
const SGK_EMPLOYEE = 'SGK işçi payı';

const SgkAccrualDto = z
  .object({
    businessId: uuid,
    period: month,
    /** Bordrodaki işçi payı ve işveren payı (elle; oran hesaplanmaz) */
    employeeShare: amount,
    employerShare: amount,
    date: isoDate,
    dueDate: isoDate,
    idempotencyKey: z.string().min(8).max(80),
  })
  .strict()
  .refine((d) => d.dueDate >= d.date, { message: 'Son ödeme tarihi tahakkuk tarihinden önce olamaz', path: ['dueDate'] });
const ReviewDto = z.object({ status: z.enum(['APPROVED', 'NEEDS_FIX']), note: z.string().trim().min(3, 'Açıklama yazın').max(300) }).strict();

const monthEnd = (m: string) => {
  const [y, mm] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
};

/**
 * SGK tahakkuku / kurum ödemesi / kalan borç ve elden maaş teslimlerinin uygunluk incelemesi.
 * Tüm tutarlar bordrodan elle girilir; sistem mevzuat oranı uygulamaz. Yalnız bordro izni olanlar görür.
 */
@Controller('personel')
export class PayrollController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @RequirePermission('payroll')
  @Get('sgk')
  sgk(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = z.object({ month: month.optional() }).strict().parse(raw);
    const today = core.todayInTz();
    const m = q.month ?? today.slice(0, 7);
    return this.db.tx(ctx, async (tx) => {
      const party = await tx.counterparty.findFirst({ where: { name: SGK_PARTY } });
      const businesses = (await tx.business.findMany({ where: { standalone: false }, orderBy: { name: 'asc' } })).filter((b) => inScope(ctx.scope, b.id));
      const accruals = party
        ? await tx.$queryRaw<{ journalId: string; businessId: string; period: string; date: Date; dueDate: Date | null; employee: string; employer: string }[]>`
            SELECT j.id AS "journalId", j."businessId", substring(j."documentNo" from 5) AS period, j.date, j."dueDate",
              COALESCE(SUM(l.amount) FILTER (WHERE l.category = ${SGK_EMPLOYEE}), 0)::text AS employee,
              COALESCE(SUM(l.amount) FILTER (WHERE l.category = ${SGK_EMPLOYER}), 0)::text AS employer
            FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.kind = 'OPEX'
            WHERE j."counterpartyId" = ${party.id}::uuid AND j."documentNo" LIKE 'SGK-%' AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
            GROUP BY j.id ORDER BY j.date`
        : [];
      const open = party ? await openLines(tx, ctx, today, { counterpartyId: party.id }) : [];
      const employees = await tx.employee.findMany({ where: { active: true } });
      const rows = businesses.map((b) => {
        const lines = open.filter((l) => l.businessId === b.id && l.kind === 'PAYABLE');
        const { items } = core.openQueue(lines.map((l) => ({ date: fmtDate(l.date)!, dueDate: fmtDate(l.dueDate), amount: core.money(l.amount.toString()).neg().toString(), ref: l.journalId })), today);
        const rest = new Map(items.map((i) => [i.ref!, i.rest]));
        const mine = accruals.filter((a) => a.businessId === b.id);
        const periods = mine.map((a) => {
          const total = core.money(a.employee).plus(a.employer);
          const left = rest.get(a.journalId) ?? core.money(0);
          return { journalId: a.journalId, period: a.period, date: fmtDate(a.date), dueDate: fmtDate(a.dueDate), employeeShare: core.money(a.employee).toFixed(2), employerShare: core.money(a.employer).toFixed(2), accrued: total.toFixed(2), paid: total.minus(left).toFixed(2), remaining: left.toFixed(2), overdue: !!a.dueDate && left.gt(0) && fmtDate(a.dueDate)! < today };
        });
        const cur = periods.find((p) => p.period === m) ?? null;
        const es = employees.filter((e) => e.businessId === b.id && inScope(ctx.scope, e.businessId, e.branchId));
        const cardEmployee = es.reduce((acc, e) => acc.plus(e.sgkEmployee?.toFixed(2) ?? 0), core.money(0));
        const cardEmployer = es.reduce((acc, e) => acc.plus(e.sgkMonthly?.toFixed(2) ?? 0), core.money(0));
        return {
          businessId: b.id,
          name: b.name,
          period: cur,
          /** Personel kartlarındaki aylık işçi + işveren payları (karşılaştırma; gider değildir) */
          fromCards: { employee: cardEmployee.toFixed(2), employer: cardEmployer.toFixed(2), missing: es.filter((e) => e.sgkMonthly === null || e.sgkEmployee === null).length, headcount: es.length },
          remainingTotal: periods.reduce((a, p) => a.plus(p.remaining), core.money(0)).toFixed(2),
          history: periods.slice(-6).reverse(),
        };
      });
      return {
        month: m,
        counterpartyId: party?.id ?? null,
        items: rows,
        totals: {
          accrued: rows.reduce((a, r) => a.plus(r.period?.accrued ?? 0), core.money(0)).toFixed(2),
          paid: rows.reduce((a, r) => a.plus(r.period?.paid ?? 0), core.money(0)).toFixed(2),
          remaining: rows.reduce((a, r) => a.plus(r.remainingTotal), core.money(0)).toFixed(2),
        },
      };
    });
  }

  /** SGK tahakkuku: işçi + işveren payı gider, SGK'ya borç. İşletme ve dönem başına bir kez (belge no SGK-YYYY-AA). */
  @CenterStaff()
  @RequirePermission('payroll')
  @Post('sgk-tahakkuk')
  accrue(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = SgkAccrualDto.parse(body);
    if (d.date.slice(0, 7) < d.period) throw new DomainError('Tahakkuk tarihi dönemden önce olamaz', 'DATES');
    return this.db.tx(ctx, async (tx) => {
      if (!inScope(ctx.scope, d.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const party = await this.sgkParty(tx, ctx);
      const emp = core.money(d.employeeShare);
      const er = core.money(d.employerShare);
      const total = emp.plus(er);
      if (total.lte(0)) throw new DomainError('Tahakkuk tutarı sıfır olamaz', 'AMOUNT');
      const line = (amt: core.Decimal, category: string) => ({ accountKey: 'OPEX', kind: 'OPEX' as const, businessId: d.businessId, branchId: null, amount: amt.toFixed(2), category });
      const draft: core.JournalDraft = {
        type: 'EXPENSE_ACCRUAL',
        date: d.date,
        lines: [
          ...(er.gt(0) ? [line(er, SGK_EMPLOYER)] : []),
          ...(emp.gt(0) ? [line(emp, SGK_EMPLOYEE)] : []),
          { accountKey: 'PAYABLE', kind: 'PAYABLE', businessId: d.businessId, branchId: null, amount: total.neg().toFixed(2) },
        ],
      };
      try {
        return await this.ledger.post(tx, ctx, draft, { idempotencyKey: `sgk:${d.idempotencyKey}`, counterpartyId: party.id, dueDate: d.dueDate, documentNo: `SGK-${d.period}`, memo: `${d.period} SGK tahakkuku`, allocation: 'CENTER' });
      } catch (e) {
        if (e instanceof DomainError && (e.getResponse() as { code?: string }).code === 'DUPLICATE_DOCUMENT') throw new DomainError(`Bu işletme için ${d.period} SGK tahakkuku zaten girildi. Yanlışsa kaydı ters çevirip yeniden girin.`, 'DUPLICATE_DOCUMENT', 409);
        throw e;
      }
    });
  }

  /**
   * Elden maaş teslimleri: belgesi (imzalı teslim tutanağı veya dekont), karttaki elden kısımla uyumu ve yetkili incelemesi.
   * Kontroller bilgi amaçlıdır; kaydı değiştirmez.
   */
  @CenterStaff()
  @RequirePermission('payroll')
  @Get('elden-teslimler')
  cashHandovers(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = z.object({ month: month.optional() }).strict().parse(raw);
    const m = q.month ?? core.todayInTz().slice(0, 7);
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ journalId: string; employeeId: string; date: Date; amount: string; accountId: string }[]>`
        SELECT j.id AS "journalId", j."employeeId", j.date, (-SUM(l.amount))::text AS amount, MIN(l."moneyAccountId"::text) AS "accountId"
        FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.category = ${core.SALARY_CASH_LABEL}
        WHERE j."employeeId" IS NOT NULL AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
          AND (j."salaryPeriod" = ${m} OR (j."salaryPeriod" IS NULL AND j.date BETWEEN ${`${m}-01`}::date AND ${monthEnd(m)}::date))
        GROUP BY j.id ORDER BY j.date`;
      const ids = rows.map((r) => r.journalId);
      const emps = new Map((await tx.employee.findMany({ where: { id: { in: rows.map((r) => r.employeeId) } } })).map((e) => [e.id, e]));
      const docs = new Set((await tx.document.findMany({ where: { journalId: { in: ids }, removedAt: null }, select: { journalId: true } })).map((x) => x.journalId));
      const reviews = new Map((await tx.payrollCashReview.findMany({ where: { journalId: { in: ids } } })).map((r) => [r.journalId, r]));
      const users = new Map((await tx.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const accounts = new Map((await tx.moneyAccount.findMany({ select: { id: true, name: true } })).map((a) => [a.id, a.name]));
      const items = rows
        .filter((r) => {
          const e = emps.get(r.employeeId);
          return e && inScope(ctx.scope, e.businessId, e.branchId);
        })
        .map((r) => {
          const e = emps.get(r.employeeId)!;
          const issues: string[] = [];
          if (!docs.has(r.journalId)) issues.push('Teslim belgesi (imzalı tutanak veya dekont) eklenmemiş');
          if (e.officialSalary === null) issues.push('Kartta resmi/elden ayrımı yok; elden tutar kontrol edilemedi');
          else {
            const expected = core.money(e.monthlySalary.toFixed(2)).minus(e.officialSalary.toFixed(2));
            if (core.money(r.amount).gt(expected)) issues.push(`Elden tutar karttaki elden kısımdan (${expected.toFixed(2)} TL) fazla`);
          }
          if (e.payChannel === 'BANK') issues.push('Kartta ödeme kanalı yalnız banka; elden ödeme beklenmiyor');
          const rv = reviews.get(r.journalId);
          return {
            journalId: r.journalId,
            employeeId: e.id,
            fullName: e.fullName,
            businessId: e.businessId,
            branchId: e.branchId,
            date: fmtDate(r.date),
            amount: core.money(r.amount).toFixed(2),
            account: accounts.get(r.accountId) ?? '—',
            hasDocument: docs.has(r.journalId),
            issues,
            review: rv ? { status: rv.status, note: rv.note, by: users.get(rv.reviewedById) ?? '—', at: rv.reviewedAt.toISOString() } : null,
          };
        });
      return {
        month: m,
        canReview: hasPermission(ctx, 'approve'),
        items,
        summary: { count: items.length, amount: core.sum(items.map((i) => i.amount)).toFixed(2), withIssues: items.filter((i) => i.issues.length).length, unreviewed: items.filter((i) => !i.review).length },
      };
    });
  }

  /** Yetkili inceleme: onay veya düzeltme isteği, gerekçe zorunlu. Bordro ve onay izni ister. */
  @CenterStaff()
  @RequirePermission('payroll', 'approve')
  @HttpCode(200)
  @Post('elden-teslimler/:journalId/inceleme')
  review(@Auth() ctx: AuthContext, @Param('journalId') journalId: string, @Body() body: unknown) {
    const jid = uuid.parse(journalId);
    const d = ReviewDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const j = await tx.journal.findUnique({ where: { id: jid } });
      if (!j || !j.employeeId) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
      const e = await tx.employee.findUnique({ where: { id: j.employeeId } });
      if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
      const cash = await tx.journalLine.count({ where: { journalId: jid, category: core.SALARY_CASH_LABEL } });
      if (!cash) throw new DomainError('Bu kayıtta elden maaş teslimi yok', 'NOT_CASH_SALARY');
      await tx.payrollCashReview.upsert({ where: { journalId: jid }, create: { tenantId: ctx.tenantId, journalId: jid, status: d.status, note: d.note, reviewedById: ctx.userId }, update: { status: d.status, note: d.note, reviewedById: ctx.userId, reviewedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'payroll.cash_review', entity: 'journal', entityId: jid, data: { status: d.status } } });
      return { ok: true };
    });
  }

  private async sgkParty(tx: Tx, ctx: AuthContext) {
    const ex = await tx.counterparty.findFirst({ where: { name: SGK_PARTY } });
    if (ex) return ex;
    return tx.counterparty.create({ data: { tenantId: ctx.tenantId, name: SGK_PARTY, kind: 'SUPPLIER' } });
  }
}

