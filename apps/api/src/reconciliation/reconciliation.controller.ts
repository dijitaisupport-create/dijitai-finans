import { Body, Controller, Get, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeBusiness, inScope, scopeFilter } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { accountBalance } from '../accounts/accounts.controller';

const CountDto = z.object({
  accountId: uuid,
  date: isoDate,
  counted: z.union([z.string(), z.number()]).transform((v) => String(v)).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Sayım tutarı geçersiz'),
});

/** Gün sonu kasa sayımı, POS kontrolü ve inceleme kuyruğu */
@Controller('mutabakat')
export class ReconciliationController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  /** Beklenen kasa = sayım günü sonu defter bakiyesi. Fark ayrıca kayda alınır ve incelemeye düşer. */
  @CenterStaff()
  @Post('kasa-sayim')
  count(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CountDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const acc = await tx.moneyAccount.findUnique({ where: { id: dto.accountId } });
      if (!acc || acc.kind !== 'CASH') throw new DomainError('Kasa hesabı seçin', 'ACCOUNT_KIND');
      if (!inScope(ctx.scope, acc.businessId, acc.branchId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
      const prev = await tx.cashCount.findUnique({ where: { tenantId_moneyAccountId_date: { tenantId: ctx.tenantId, moneyAccountId: acc.id, date: dateOf(dto.date) } } });
      if (prev) throw new DomainError('Bu kasa için bu tarihte sayım zaten girilmiş', 'DUPLICATE', 409);
      const expected = await accountBalance(tx, acc.id, dto.date);
      const r = core.cashCountDifference({ businessId: acc.businessId, branchId: acc.branchId, date: dto.date, cashKey: acc.id, expected, counted: dto.counted });
      let journalId: string | null = null;
      if (r.journal) {
        journalId = (await this.ledger.post(tx, ctx, r.journal, { idempotencyKey: `cashcount:${acc.id}:${dto.date}`, memo: `Kasa sayım farkı (beklenen ${expected}, sayılan ${core.money(dto.counted).toFixed(2)})` })).id;
        await tx.reviewItem.create({
          data: { tenantId: ctx.tenantId, businessId: acc.businessId, branchId: acc.branchId, kind: 'CASH_COUNT_DIFF', title: `${acc.name}: sayım farkı ${r.difference}`, amount: r.difference, refType: 'journal', refId: journalId },
        });
      }
      const cc = await tx.cashCount.create({ data: { tenantId: ctx.tenantId, moneyAccountId: acc.id, date: dateOf(dto.date), expected, counted: dto.counted, difference: r.difference, journalId, createdById: ctx.userId } });
      return { id: cc.id, expected, counted: core.money(dto.counted).toFixed(2), difference: r.difference, journalId };
    });
  }

  @CenterStaff()
  @Get('kasa-sayim')
  counts(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const list = await tx.cashCount.findMany({ orderBy: { date: 'desc' }, take: 100 });
      const accs = await tx.moneyAccount.findMany({ where: { id: { in: list.map((c) => c.moneyAccountId) } } });
      return list
        .map((c) => ({ c, a: accs.find((a) => a.id === c.moneyAccountId)! }))
        .filter(({ a }) => inScope(ctx.scope, a.businessId, a.branchId))
        .map(({ c, a }) => ({ id: c.id, account: a.name, businessId: a.businessId, date: fmtDate(c.date), expected: c.expected.toFixed(2), counted: c.counted.toFixed(2), difference: c.difference.toFixed(2), journalId: c.journalId }));
    });
  }

  /** İnceleme kuyruğu + anlık kontroller (bekleyen POS yaşı, grup içi fark, eksik kaynak) */
  @CenterStaff()
  @Get('kuyruk')
  queue(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const items = await tx.reviewItem.findMany({ where: { status: 'OPEN' }, orderBy: { createdAt: 'desc' }, take: 200 });
      const users = await tx.user.findMany({ where: { role: { in: ['CENTER_ADMIN', 'FINANCE_STAFF'] }, status: 'ACTIVE' }, select: { id: true, name: true } });
      const today = core.todayInTz();
      const posOld = await tx.$queryRaw<{ id: string; name: string; businessId: string; balance: string; oldest: Date }[]>`
        SELECT a.id, a.name, a."businessId", SUM(l.amount)::text balance, MIN(l.date) oldest
        FROM money_account a JOIN journal_line l ON l."moneyAccountId" = a.id
        WHERE a.kind = 'POS_PENDING' AND ${scopeFilter(ctx.scope, 'a')}
        GROUP BY a.id HAVING SUM(l.amount) > 0 AND MIN(l.date) FILTER (WHERE l.amount > 0) < (${today}::date - 3)`;
      const interco = await tx.$queryRaw<{ businessId: string; counterpartyBusinessId: string; balance: string }[]>`
        SELECT l."businessId", l."counterpartyBusinessId", SUM(l.amount)::text balance FROM journal_line l
        WHERE l.kind = 'INTERCO' AND ${scopeFilter(ctx.scope, 'l')} GROUP BY 1, 2`;
      // Karşılıklı bakiyeler toplamı sıfır değilse belirsiz fark vardır; gizlenmez
      const pairs = new Map<string, core.Decimal>();
      for (const r of interco) {
        const k = [r.businessId, r.counterpartyBusinessId].sort().join('|');
        pairs.set(k, (pairs.get(k) ?? new core.Decimal(0)).plus(r.balance));
      }
      const sources = await tx.dataSource.findMany();
      const yesterday = new Date(dateOf(today).getTime() - 86400000);
      const stale = sources.filter((s) => canSeeBusiness(ctx.scope, s.businessId) && (!s.coveredThrough || s.coveredThrough < yesterday));
      return {
        items: items
          .filter((i) => !i.businessId || inScope(ctx.scope, i.businessId, i.branchId))
          .map((i) => ({ id: i.id, kind: i.kind, title: i.title, amount: i.amount?.toFixed(2) ?? null, businessId: i.businessId, branchId: i.branchId, refType: i.refType, refId: i.refId, createdAt: i.createdAt, assignedTo: users.find((u) => u.id === i.assignedToId)?.name ?? null, assignedToId: i.assignedToId })),
        checks: [
          ...posOld.map((p) => ({ kind: 'POS_UNSETTLED', title: `${p.name}: ${fmtDate(p.oldest)} tarihinden beri bankaya geçmemiş POS`, amount: core.money(p.balance).toFixed(2), businessId: p.businessId })),
          ...[...pairs.entries()].filter(([, v]) => !v.isZero()).map(([k, v]) => ({ kind: 'INTERCO_MISMATCH', title: 'Grup içi cari bakiyeler eşleşmiyor', amount: v.toFixed(2), businessId: k.split('|')[0] })),
          ...stale.map((s) => ({ kind: 'SOURCE_STALE', title: `${s.name}: ${s.coveredThrough ? `${fmtDate(s.coveredThrough)} sonrası veri yok` : 'hiç veri alınmadı'}`, amount: null, businessId: s.businessId })),
        ],
        assignees: users,
      };
    });
  }

  @CenterStaff()
  @Post('kuyruk/:id/ata')
  assign(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ userId: uuid }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const item = await tx.reviewItem.findUnique({ where: { id } });
      if (!item || (item.businessId && !inScope(ctx.scope, item.businessId, item.branchId))) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
      const u = await tx.user.findUnique({ where: { id: dto.userId } });
      if (!u || u.role === 'OWNER') throw new DomainError('Sorumlu yalnız merkez ekibinden seçilebilir', 'INVALID_ASSIGNEE');
      await tx.reviewItem.update({ where: { id }, data: { assignedToId: u.id } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'review.assign', entity: 'review_item', entityId: id, data: { to: u.id } } });
      return { ok: true };
    });
  }

  @CenterStaff()
  @Post('kuyruk/:id/coz')
  resolve(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ resolution: z.string().trim().min(5, 'Çözüm açıklaması en az 5 karakter') }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const item = await tx.reviewItem.findUnique({ where: { id } });
      if (!item || (item.businessId && !inScope(ctx.scope, item.businessId, item.branchId))) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
      if (item.kind === 'INTERCO_UNVERIFIED') throw new DomainError('Grup içi transfer, transfer doğrulamasıyla kapanır', 'USE_TRANSFER_VERIFY');
      await tx.reviewItem.update({ where: { id }, data: { status: 'RESOLVED', resolution: dto.resolution, resolvedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'review.resolve', entity: 'review_item', entityId: id, data: dto } });
      return { ok: true };
    });
  }
}
