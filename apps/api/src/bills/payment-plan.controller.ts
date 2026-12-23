import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, type Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';

const PlanDto = z.object({
  installments: z.array(z.object({ dueDate: isoDate, amount })).min(2, 'En az iki taksit girin').max(60, 'En çok 60 taksit'),
});

/**
 * Sistem zinciri F4 — tedarikçi ödeme planı. Borç kaydının (tek borç satırı) tutarı tarihli taksitlere bölünür.
 * Defter değişmez; ödenecekler, yaşlandırma, nakit tahmini ve hatırlatmalar taksit vadelerini kullanır.
 */
@Controller('odeme-plani')
export class PaymentPlanController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get(':journalId')
  get(@Auth() ctx: AuthContext, @Param('journalId') journalId: string) {
    uuid.parse(journalId);
    return this.db.tx(ctx, async (tx) => {
      const p = await this.payable(tx, ctx, journalId);
      const inst = await tx.paymentPlanInstallment.findMany({ where: { journalId }, orderBy: { seq: 'asc' } });
      return { ...p, installments: inst.map((i) => ({ seq: i.seq, dueDate: fmtDate(i.dueDate), amount: i.amount.toFixed(2) })) };
    });
  }

  @CenterStaff()
  @RequirePermission('approve')
  @Put(':journalId')
  set(@Auth() ctx: AuthContext, @Param('journalId') journalId: string, @Body() body: unknown) {
    uuid.parse(journalId);
    const dto = PlanDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM journal WHERE id = ${journalId}::uuid FOR UPDATE`;
      const p = await this.payable(tx, ctx, journalId);
      const dates = dto.installments.map((i) => i.dueDate);
      for (let i = 0; i < dates.length; i++) {
        if (dates[i] < p.date) throw new DomainError(`${i + 1}. taksitin vadesi kayıt tarihinden (${p.date}) önce olamaz`, 'PLAN_DATE');
        if (i && dates[i] <= dates[i - 1]) throw new DomainError('Taksit vadeleri artan sırada ve farklı günlerde olmalı', 'PLAN_DATE');
      }
      const sum = dto.installments.reduce((s, i) => s.plus(core.money(i.amount)), new core.Decimal(0));
      if (dto.installments.some((i) => core.money(i.amount).lte(0))) throw new DomainError('Taksit tutarı sıfırdan büyük olmalı', 'PLAN_AMOUNT');
      if (!sum.eq(p.total)) throw new DomainError(`Taksitlerin toplamı (${core.formatTRY(sum.toFixed(2))}) borç tutarına (${core.formatTRY(p.total)}) eşit olmalı`, 'PLAN_SUM', 422, { sum: sum.toFixed(2), total: p.total });
      const before = await tx.paymentPlanInstallment.findMany({ where: { journalId }, orderBy: { seq: 'asc' } });
      await tx.paymentPlanInstallment.deleteMany({ where: { journalId } });
      await tx.paymentPlanInstallment.createMany({ data: dto.installments.map((i, n) => ({ tenantId: ctx.tenantId, journalId, seq: n + 1, dueDate: new Date(`${i.dueDate}T00:00:00Z`), amount: core.money(i.amount).toFixed(2), createdById: ctx.userId })) });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'payment_plan.set', entity: 'journal', entityId: journalId, data: { before: before.map((i) => [fmtDate(i.dueDate), i.amount.toFixed(2)]), after: dto.installments.map((i) => [i.dueDate, core.money(i.amount).toFixed(2)]) } } });
      return { journalId, count: dto.installments.length };
    });
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Delete(':journalId')
  remove(@Auth() ctx: AuthContext, @Param('journalId') journalId: string) {
    uuid.parse(journalId);
    return this.db.tx(ctx, async (tx) => {
      await this.payable(tx, ctx, journalId);
      const before = await tx.paymentPlanInstallment.findMany({ where: { journalId }, orderBy: { seq: 'asc' } });
      if (!before.length) return { journalId, removed: 0 };
      await tx.paymentPlanInstallment.deleteMany({ where: { journalId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'payment_plan.remove', entity: 'journal', entityId: journalId, data: { before: before.map((i) => [fmtDate(i.dueDate), i.amount.toFixed(2)]) } } });
      return { journalId, removed: before.length };
    });
  }

  /** Plan kurulabilecek borç kaydı: kapsamda, ters kaydı yapılmamış, tek borç (PAYABLE, alacaklı) satırlı */
  private async payable(tx: Tx, ctx: AuthContext, journalId: string) {
    const j = await tx.journal.findUnique({ where: { id: journalId } });
    if (!j) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
    const lines = await tx.journalLine.findMany({ where: { journalId, kind: 'PAYABLE' } });
    const neg = lines.filter((l) => l.amount.lt(0));
    if (!neg.length) throw new DomainError('Bu kayıt bir borç (ödenecek) kaydı değil', 'NOT_PAYABLE');
    if (!neg.every((l) => inScope(ctx.scope, l.businessId, l.branchId))) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
    if (neg.length !== 1 || lines.length !== 1) throw new DomainError('Ödeme planı yalnız tek borç satırlı kayıtta kurulur', 'PLAN_MULTI_LINE');
    if (j.reversedById || j.reversalOfId) throw new DomainError('Ters kaydı yapılmış kayda ödeme planı kurulmaz', 'REVERSED', 409);
    const l = neg[0];
    return { journalId, memo: j.memo, date: fmtDate(l.date)!, dueDate: fmtDate(j.dueDate), counterpartyId: l.counterpartyId, businessId: l.businessId, total: l.amount.neg().toFixed(2) };
  }
}
