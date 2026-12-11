import { Body, Controller, Get, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

const TransferDto = z.object({
  fromAccountId: uuid,
  toAccountId: uuid,
  amount,
  date: isoDate,
  purpose: z.enum(['Fon transferi', 'Kasa-banka aktarımı', 'Borç ödemesi (grup içi)', 'Diğer']).default('Fon transferi'),
  memo: z.string().trim().max(300).optional(),
  idempotencyKey: z.string().min(8).max(100),
});

/** Para transferleri. Stok transferi ayrı iş akışıdır (bkz. /stok). */
@Controller('transferler')
export class TransfersController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const list = await tx.transfer.findMany({ orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 300 });
      const journals = await tx.journal.findMany({ where: { transferId: { in: list.map((t) => t.id) }, reversalOfId: null }, select: { id: true, transferId: true, reversedById: true } });
      return list
        .filter((t) => (ctx.scope.all || ctx.scope.businessIds.includes(t.fromBusinessId) || ctx.scope.businessIds.includes(t.toBusinessId)))
        .map((t) => {
          const j = journals.find((x) => x.transferId === t.id);
          return { id: t.id, kind: t.kind, fromAccountId: t.fromAccountId, toAccountId: t.toAccountId, fromBusinessId: t.fromBusinessId, toBusinessId: t.toBusinessId, amount: t.amount.toFixed(2), date: fmtDate(t.date), purpose: t.purpose, verificationStatus: t.verificationStatus, journalId: j?.id ?? null, reversed: !!j?.reversedById };
        });
    });
  }

  /**
   * Aynı işletme: karşılıklı iki hareket, otomatik doğrulanır.
   * Farklı işletmeler: bağlı kayıt, ayrı taraflar, doğrulanana kadar inceleme kuyruğunda.
   */
  @CenterStaff()
  @Post()
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = TransferDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const existing = await tx.journal.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: `transfer:${dto.idempotencyKey}` } } });
      if (existing) return { id: existing.transferId, journalId: existing.id, created: false };
      const [from, to] = await Promise.all([tx.moneyAccount.findUnique({ where: { id: dto.fromAccountId } }), tx.moneyAccount.findUnique({ where: { id: dto.toAccountId } })]);
      if (!from || !to) throw new DomainError('Hesap bulunamadı', 'INVALID_REFERENCE');
      if (from.id === to.id) throw new DomainError('Kaynak ve hedef hesap aynı olamaz', 'SAME_ACCOUNT');
      for (const a of [from, to]) {
        if (a.kind !== 'CASH' && a.kind !== 'BANK') throw new DomainError('Transfer yalnız kasa ve banka hesapları arasında yapılabilir', 'ACCOUNT_KIND');
        if (!inScope(ctx.scope, a.businessId, a.branchId)) throw new DomainError(`${a.name} hesabı kapsamınız dışında`, 'OUT_OF_SCOPE', 403);
      }
      if (from.currency !== to.currency) throw new DomainError('Farklı para birimleri arasında doğrulanmış kur olmadan transfer yapılamaz', 'CURRENCY');
      const fromBal = await tx.$queryRaw<{ b: string }[]>`SELECT COALESCE(SUM(amount),0)::text b FROM journal_line WHERE "moneyAccountId" = ${from.id}::uuid AND date <= ${dto.date}::date`;
      if (core.money(fromBal[0].b).lt(dto.amount)) throw new DomainError(`Kaynak hesap bakiyesi yetersiz (${core.money(fromBal[0].b).toFixed(2)})`, 'INSUFFICIENT_BALANCE');

      const interco = from.businessId !== to.businessId;
      const t = await tx.transfer.create({
        data: {
          tenantId: ctx.tenantId,
          kind: interco ? 'INTERCO' : 'INTERNAL',
          fromAccountId: from.id,
          toAccountId: to.id,
          fromBusinessId: from.businessId,
          toBusinessId: to.businessId,
          amount: dto.amount,
          date: dateOf(dto.date),
          purpose: dto.purpose,
          verificationStatus: interco ? 'UNVERIFIED' : 'VERIFIED',
          createdById: ctx.userId,
        },
      });
      const fromRef = { key: from.id, kind: from.kind as 'CASH' | 'BANK' };
      const toRef = { key: to.id, kind: to.kind as 'CASH' | 'BANK' };
      const draft = interco
        ? core.intercoTransfer({ date: dto.date, fromBusinessId: from.businessId, toBusinessId: to.businessId, from: fromRef, to: toRef, amount: dto.amount })
        : core.internalTransfer({ businessId: from.businessId, date: dto.date, from: fromRef, to: toRef, amount: dto.amount, branchId: from.branchId, toBranchId: to.branchId });
      const j = await this.ledger.post(tx, ctx, draft, { idempotencyKey: `transfer:${dto.idempotencyKey}`, memo: dto.memo ?? dto.purpose, transferId: t.id });
      if (interco) {
        await tx.reviewItem.create({
          data: { tenantId: ctx.tenantId, businessId: from.businessId, kind: 'INTERCO_UNVERIFIED', title: `İşletmeler arası transfer doğrulanmadı: ${dto.purpose}`, amount: dto.amount, refType: 'transfer', refId: t.id },
        });
      }
      return { id: t.id, journalId: j.id, created: true, verificationStatus: t.verificationStatus };
    });
  }

  @CenterStaff()
  @RequirePermission('approve')
  @Post(':id/dogrula')
  verify(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ decision: z.enum(['VERIFIED', 'REJECTED']), note: z.string().trim().max(300).optional() }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const t = await tx.transfer.findUnique({ where: { id } });
      if (!t) throw new NotFoundException({ message: 'Transfer bulunamadı', code: 'NOT_FOUND' });
      if (!inScope(ctx.scope, t.fromBusinessId) || !inScope(ctx.scope, t.toBusinessId)) throw new DomainError('İki tarafı da kapsamınızda olmayan transferi doğrulayamazsınız', 'OUT_OF_SCOPE', 403);
      if (t.verificationStatus !== 'UNVERIFIED') throw new DomainError('Transfer zaten sonuçlandırılmış', 'ALREADY_DONE');
      if (t.createdById === ctx.userId) throw new DomainError('Kendi girdiğiniz transferi doğrulayamazsınız (görevler ayrılığı)', 'FOUR_EYES', 403);
      await tx.transfer.update({ where: { id }, data: { verificationStatus: dto.decision, verifiedById: ctx.userId } });
      await tx.reviewItem.updateMany({ where: { refType: 'transfer', refId: id, status: 'OPEN' }, data: { status: 'RESOLVED', resolution: dto.decision === 'VERIFIED' ? 'Doğrulandı' : `Reddedildi: ${dto.note ?? ''}`, resolvedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: `transfer.${dto.decision.toLowerCase()}`, entity: 'transfer', entityId: id, data: { note: dto.note ?? null } } });
      return { id, verificationStatus: dto.decision };
    });
  }
}
