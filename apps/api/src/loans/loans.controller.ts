import { Body, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

/** Sıfır olabilen tutar (taksitte anapara veya faiz sıfır olabilir) */
const money0 = z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Tutar sıfır veya pozitif, en fazla 2 ondalıklı olmalı');
const CreateDto = z
  .object({
    businessId: uuid,
    name: z.string().trim().min(2).max(80),
    lender: z.string().trim().min(2).max(80),
    principal: amount,
    startDate: isoDate,
    note: z.string().trim().max(300).optional(),
    /** NEW: para bugün hesaba girdi; EXISTING: devam eden kredi, kalan anapara açılış kaydıyla girilir */
    mode: z.enum(['NEW', 'EXISTING']),
    accountId: uuid.optional(),
    installments: z.array(z.object({ dueDate: isoDate, principal: money0, interest: money0 })).min(1).max(360),
  })
  .superRefine((v, c) => {
    if (v.mode === 'NEW' && !v.accountId) c.addIssue({ code: 'custom', path: ['accountId'], message: 'Kredinin yattığı hesabı seçin' });
  });
const PayDto = z.object({ date: isoDate, accountId: uuid, idempotencyKey: z.string().min(8).max(80) });

type InstStatus = 'PAID' | 'OVERDUE' | 'DUE';

/**
 * Krediler ve taksit planı. Kredi tanımı merkez yöneticisindedir; taksit ödemesi kapsamdaki finans ekibine açıktır.
 * Anapara faaliyet sonucuna girmez, faiz "Kredi faizi" gideridir. Patron erişemez.
 */
@Controller('krediler')
export class LoansController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ businessId: uuid.optional() }).parse(q);
    const today = core.todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const loans = (await tx.loan.findMany({ where: f.businessId ? { businessId: f.businessId } : {}, orderBy: [{ active: 'desc' }, { startDate: 'desc' }] })).filter((l) => canSeeBusiness(ctx.scope, l.businessId));
      const plans = await loanPlans(tx, loans.map((l) => l.id), today);
      const items = loans.map((l) => {
        const ins = plans.get(l.id) ?? [];
        const paid = ins.filter((i) => i.status === 'PAID');
        const open = ins.filter((i) => i.status !== 'PAID');
        const overdue = open.filter((i) => i.status === 'OVERDUE');
        const next = open[0];
        return {
          id: l.id, businessId: l.businessId, name: l.name, lender: l.lender, principal: l.principal.toFixed(2), startDate: fmtDate(l.startDate), active: l.active, note: l.note,
          installmentCount: ins.length, paidCount: paid.length,
          remainingPrincipal: open.reduce((s, i) => s.plus(i.principal), core.money(0)).toFixed(2),
          remainingInterest: open.reduce((s, i) => s.plus(i.interest), core.money(0)).toFixed(2),
          paidInterest: paid.reduce((s, i) => s.plus(i.interest), core.money(0)).toFixed(2),
          next: next ? { no: next.no, dueDate: next.dueDate, total: next.principal.plus(next.interest).toFixed(2) } : null,
          overdue: { count: overdue.length, amount: overdue.reduce((s, i) => s.plus(i.principal).plus(i.interest), core.money(0)).toFixed(2) },
        };
      });
      const sum = (k: 'remainingPrincipal' | 'remainingInterest') => items.filter((i) => i.active).reduce((s, i) => s.plus(i[k]), core.money(0)).toFixed(2);
      return { today, items, totals: { remainingPrincipal: sum('remainingPrincipal'), remainingInterest: sum('remainingInterest'), overdueCount: items.reduce((s, i) => s + i.overdue.count, 0) } };
    });
  }

  @CenterStaff()
  @Get(':id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    const today = core.todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const l = await this.load(tx, ctx, id);
      const ins = (await loanPlans(tx, [l.id], today)).get(l.id) ?? [];
      return {
        id: l.id, businessId: l.businessId, name: l.name, lender: l.lender, principal: l.principal.toFixed(2), startDate: fmtDate(l.startDate), active: l.active, note: l.note, disbursementJournalId: l.disbursementJournalId,
        installments: ins.map((i) => ({ id: i.id, no: i.no, dueDate: i.dueDate, principal: i.principal.toFixed(2), interest: i.interest.toFixed(2), total: i.principal.plus(i.interest).toFixed(2), status: i.status, journalId: i.journalId, paidDate: i.paidDate })),
      };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post()
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CreateDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const plan = [...dto.installments].sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
      const planPrincipal = plan.reduce((s, i) => s.plus(i.principal), core.money(0));
      if (!planPrincipal.eq(core.money(dto.principal))) throw new DomainError(`Taksitlerin anapara toplamı (${planPrincipal.toFixed(2)}) kredi tutarına (${core.money(dto.principal).toFixed(2)}) eşit olmalı`, 'PLAN_MISMATCH');
      if (plan.some((i) => i.dueDate < dto.startDate)) throw new DomainError('Taksit vadesi kredi başlangıcından önce olamaz', 'DATES');
      if (plan.some((i) => core.money(i.principal).plus(i.interest).lte(0))) throw new DomainError('Taksit tutarı sıfır olamaz', 'PLAN_ZERO');
      let acc: { id: string; kind: 'CASH' | 'BANK' } | null = null;
      if (dto.mode === 'NEW') {
        const a = await tx.moneyAccount.findUnique({ where: { id: dto.accountId! } });
        if (!a || (a.kind !== 'BANK' && a.kind !== 'CASH') || a.businessId !== dto.businessId) throw new DomainError('Kredinin yattığı hesap bu işletmenin banka veya kasa hesabı olmalı', 'ACCOUNT_KIND');
        acc = { id: a.id, kind: a.kind };
      }
      const loan = await tx.loan.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, name: dto.name, lender: dto.lender, principal: dto.principal, startDate: dateOf(dto.startDate), note: dto.note || null, createdById: ctx.userId } });
      await tx.loanInstallment.createMany({ data: plan.map((i, n) => ({ tenantId: ctx.tenantId, loanId: loan.id, no: n + 1, dueDate: dateOf(i.dueDate), principal: i.principal, interest: i.interest })) });
      const draft = acc
        ? core.loanDisbursement({ businessId: dto.businessId, date: dto.startDate, moneyAccount: { key: acc.id, kind: acc.kind }, amount: dto.principal })
        : core.loanOpening({ businessId: dto.businessId, date: dto.startDate, amount: dto.principal });
      const j = await this.ledger.post(tx, ctx, draft, { idempotencyKey: `loan-open:${loan.id}`, memo: `${dto.name} · ${dto.lender}${acc ? '' : ' (kalan anapara açılışı)'}`, allocation: 'CENTER' });
      await tx.loan.update({ where: { id: loan.id }, data: { disbursementJournalId: j.id } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'loan.create', entity: 'loan', entityId: loan.id, data: { businessId: dto.businessId, mode: dto.mode, installments: plan.length } } });
      return { id: loan.id };
    });
  }

  /** Taksit ödemesi: bir taksit için tek geçerli kayıt; yanlışsa ters kayıtla geri alınıp yeniden ödenir */
  @CenterStaff()
  @Post(':id/taksit/:no/ode')
  pay(@Auth() ctx: AuthContext, @Param('id') id: string, @Param('no') noRaw: string, @Body() body: unknown) {
    uuid.parse(id);
    const no = z.coerce.number().int().positive().parse(noRaw);
    const dto = PayDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const l = await this.load(tx, ctx, id);
      const inst = await tx.loanInstallment.findUnique({ where: { tenantId_loanId_no: { tenantId: ctx.tenantId, loanId: l.id, no } } });
      if (!inst) throw new NotFoundException({ message: 'Taksit bulunamadı', code: 'NOT_FOUND' });
      const key = `loan-pay:${dto.idempotencyKey}`;
      const existing = await tx.journal.findFirst({ where: { loanInstallmentId: inst.id, reversedById: null, reversalOfId: null }, select: { id: true, idempotencyKey: true } });
      if (existing) {
        if (existing.idempotencyKey === key) return { id: existing.id, created: false };
        throw new DomainError(`${no}. taksit zaten ödendi. Yanlışsa ödeme kaydını ters çevirip yeniden girin.`, 'ALREADY_PAID', 409);
      }
      const acc = await tx.moneyAccount.findUnique({ where: { id: dto.accountId } });
      if (!acc || (acc.kind !== 'BANK' && acc.kind !== 'CASH')) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
      if (acc.businessId !== l.businessId) throw new DomainError('Taksit, krediyi kullanan işletmenin hesabından ödenir', 'LOAN_CROSS_BUSINESS');
      const draft = core.loanInstallmentPaid({ businessId: l.businessId, date: dto.date, moneyAccount: { key: acc.id, kind: acc.kind }, principal: inst.principal.toFixed(2), interest: inst.interest.toFixed(2) });
      return this.ledger.post(tx, ctx, draft, { idempotencyKey: key, loanInstallmentId: inst.id, memo: `${l.name} · ${no}. taksit`, allocation: 'CENTER' });
    });
  }

  private async load(tx: Tx, ctx: AuthContext, id: string) {
    const l = await tx.loan.findUnique({ where: { id } });
    if (!l || !canSeeBusiness(ctx.scope, l.businessId)) throw new NotFoundException({ message: 'Kredi bulunamadı', code: 'NOT_FOUND' });
    return l;
  }
}

/** Taksit planı ve durumları (ödeme = ters kaydı olmayan bağlı kayıt) */
export async function loanPlans(tx: Tx, loanIds: string[], today: string) {
  const out = new Map<string, { id: string; no: number; dueDate: string; principal: core.Decimal; interest: core.Decimal; status: InstStatus; journalId: string | null; paidDate: string | null }[]>();
  if (!loanIds.length) return out;
  const ins = await tx.loanInstallment.findMany({ where: { loanId: { in: loanIds } }, orderBy: [{ loanId: 'asc' }, { no: 'asc' }] });
  const pays = ins.length ? await tx.journal.findMany({ where: { loanInstallmentId: { in: ins.map((i) => i.id) }, reversedById: null, reversalOfId: null }, select: { id: true, loanInstallmentId: true, date: true } }) : [];
  for (const i of ins) {
    const p = pays.find((x) => x.loanInstallmentId === i.id);
    const due = fmtDate(i.dueDate)!;
    const row = { id: i.id, no: i.no, dueDate: due, principal: core.money(i.principal.toString()), interest: core.money(i.interest.toString()), status: (p ? 'PAID' : due < today ? 'OVERDUE' : 'DUE') as InstStatus, journalId: p?.id ?? null, paidDate: p ? fmtDate(p.date) : null };
    out.set(i.loanId, [...(out.get(i.loanId) ?? []), row]);
  }
  return out;
}
