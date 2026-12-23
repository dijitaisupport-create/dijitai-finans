import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, month, uuid } from '../common/validate';
import { missingDocuments } from '../documents/documents.controller';
import { leaseAccruals } from '../leases/leases.controller';
import { loanPlans } from '../loans/loans.controller';
import { Auth, CenterStaff, Roles, RequirePermission } from '../auth/decorators';
import { AuthContext, canSeeBusiness, hasPermission, inScope } from '../auth/context';

const LockDto = z.object({ businessId: uuid, month });

/** Dönem kapanışı: kilitli döneme kayıt veritabanı tetikleyicisiyle reddedilir */
@Controller('donemler')
export class PeriodsController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => (await tx.periodLock.findMany({ orderBy: [{ month: 'desc' }] })).filter((p) => canSeeBusiness(ctx.scope, p.businessId)).map((p) => ({ businessId: p.businessId, month: p.month, lockedAt: p.lockedAt })));
  }

  @Roles('CENTER_ADMIN')
  @RequirePermission('period_close')
  @Post('kilitle')
  lock(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = LockDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
      const open = await tx.reviewItem.count({ where: { businessId: dto.businessId, status: 'OPEN', createdAt: { lte: new Date() } } });
      const r = await tx.periodLock.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, month: dto.month, lockedById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'period.lock', entity: 'period_lock', entityId: r.id, data: { ...dto, openReviewItems: open } } });
      return { id: r.id, openReviewItems: open };
    });
  }
  /**
   * Ay kapanışı kontrol listesi: seçilen ay için işletme başına açık işler. Kilitlemeyi engellemez, kapanmadan önce
   * neyin eksik kaldığını gösterir. Yalnız sayı ve toplam döner; satır ayrıntısı ilgili ekrandadır.
   */
  @CenterStaff()
  @Get('kapanis')
  closing(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const m = z.object({ month: month.optional() }).parse(q).month ?? core.todayInTz().slice(0, 7);
    const today = core.todayInTz();
    const [y, mm] = m.split('-').map(Number);
    const from = `${m}-01`;
    const to = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    const lastDay = to < today ? to : today;
    const ended = to < today;
    return this.db.tx(ctx, async (tx) => {
      const businesses = (await tx.business.findMany({ orderBy: { name: 'asc' }, select: { id: true } })).filter((b) => canSeeBusiness(ctx.scope, b.id));
      const ids = businesses.map((b) => b.id);
      const locks = await tx.periodLock.findMany({ where: { month: m, businessId: { in: ids } } });
      const lockUsers = await tx.user.findMany({ where: { id: { in: locks.map((l) => l.lockedById).filter(Boolean) as string[] } }, select: { id: true, name: true } });
      const review = await tx.reviewItem.findMany({ where: { status: 'OPEN', businessId: { in: ids } }, select: { businessId: true, branchId: true } });
      const missing = await missingDocuments(tx, ctx, from, to);
      // Kasa sayımı: ay içindeki (bugüne kadar) gün sayısı × kasa; ay sonu sayımı ayrıca
      const cash = (await tx.moneyAccount.findMany({ where: { kind: 'CASH', businessId: { in: ids } }, select: { id: true, businessId: true, branchId: true } })).filter((a) => inScope(ctx.scope, a.businessId, a.branchId));
      const counts = cash.length ? await tx.cashCount.findMany({ where: { moneyAccountId: { in: cash.map((a) => a.id) }, date: { gte: new Date(from), lte: new Date(lastDay) } }, select: { moneyAccountId: true, date: true } }) : [];
      const days = lastDay >= from ? Number(lastDay.slice(8, 10)) : 0;
      // Ay sonunda bankaya geçmemiş POS
      const pos = await tx.$queryRaw<{ businessId: string; balance: core.Decimal }[]>`
        SELECT a."businessId", SUM(l.amount) AS balance FROM money_account a JOIN journal_line l ON l."moneyAccountId" = a.id AND l."tenantId" = a."tenantId"
        WHERE a.kind = 'POS_PENDING' AND a."collectionChannel" = 'CARD' AND a."businessId" = ANY(${ids}::uuid[]) AND l.date <= ${lastDay}::date
        GROUP BY a."businessId" HAVING SUM(l.amount) <> 0`;
      // Kira: dönemde vadesi gelen ama tahakkuk edilmemiş
      const leases = (await tx.leaseContract.findMany({ where: { active: true, businessId: { in: ids } } }));
      const accr = await leaseAccruals(tx, leases.map((l) => l.id), today);
      // Masraf kartları: bu ay vadesi gelen, kaydedilmemiş
      const cards = (await tx.recurringExpense.findMany({ where: { active: true, businessId: { in: ids } } })).filter((c) => inScope(ctx.scope, c.businessId, c.branchId) && core.isDueInMonth(c, m));
      const recorded = cards.length ? await tx.journal.findMany({ where: { recurringExpenseId: { in: cards.map((c) => c.id) }, recurringPeriod: m, reversedById: null, reversalOfId: null }, select: { recurringExpenseId: true } }) : [];
      const einv = await tx.eInvoice.groupBy({ by: ['businessId'], where: { status: 'PENDING', businessId: { in: ids }, issueDate: { lte: new Date(to) } }, _count: { _all: true } });
      const transfers = await tx.transfer.findMany({ where: { verificationStatus: 'UNVERIFIED', date: { gte: new Date(from), lte: new Date(to) }, OR: [{ fromBusinessId: { in: ids } }, { toBusinessId: { in: ids } }] }, select: { fromBusinessId: true, toBusinessId: true } });
      const sources = await tx.dataSource.findMany({ where: { businessId: { in: ids } } });
      const loans = await tx.loan.findMany({ where: { active: true, businessId: { in: ids } } });
      const plans = await loanPlans(tx, loans.map((l) => l.id), today);

      return {
        month: m,
        ended,
        canLock: ctx.role === 'CENTER_ADMIN' && hasPermission(ctx, 'period_close'),
        businesses: businesses.map(({ id }) => {
          const lock = locks.find((l) => l.businessId === id);
          const bizCash = cash.filter((a) => a.businessId === id);
          const counted = counts.filter((c) => bizCash.some((a) => a.id === c.moneyAccountId));
          const monthEndMissing = ended ? bizCash.filter((a) => !counted.some((c) => c.moneyAccountId === a.id && fmtDate(c.date) === to)).length : null;
          const notAccrued = leases.filter((l) => {
            if (l.businessId !== id) return false;
            const due = `${m}-${String(l.dueDay).padStart(2, '0')}`;
            const inTerm = fmtDate(l.startDate)! <= due && (!l.endDate || fmtDate(l.endDate)! >= due);
            return inTerm && !accr.get(l.id)?.items.some((a) => a.period === m);
          });
          const openCards = cards.filter((c) => c.businessId === id && !recorded.some((r) => r.recurringExpenseId === c.id));
          const posBal = pos.find((p) => p.businessId === id)?.balance;
          const staleSources = sources.filter((s) => s.businessId === id && (!s.coveredThrough || fmtDate(s.coveredThrough)! < lastDay));
          const checks = [
            { key: 'REVIEW', label: 'Açık inceleme kaydı', count: review.filter((r) => r.businessId === id && (!r.branchId || inScope(ctx.scope, id, r.branchId))).length, href: '/mutabakat' },
            { key: 'DOCUMENTS', label: 'Belgesi eksik kayıt', count: missing.filter((r) => r.businessId === id).length, href: `/belgeler?month=${m}` },
            { key: 'CASH_COUNT', label: bizCash.length ? `Kasa sayımı yapılmamış gün (${bizCash.length} kasa × ${days} gün)` : 'Kasa sayımı (tanımlı kasa yok)', count: bizCash.length ? bizCash.length * days - counted.length : 0, href: '/mutabakat' },
            ...(monthEndMissing !== null ? [{ key: 'CASH_MONTH_END', label: 'Ay sonu sayımı yapılmamış kasa', count: monthEndMissing, href: '/mutabakat' }] : []),
            { key: 'POS', label: 'Bankaya geçmemiş POS tutarı', count: posBal && !posBal.isZero() ? 1 : 0, amount: posBal && !posBal.isZero() ? posBal.toFixed(2) : null, href: '/mutabakat' },
            { key: 'RENT', label: 'Tahakkuk edilmemiş kira', count: notAccrued.length, href: '/kiralar' },
            { key: 'EXPENSE_CARDS', label: 'Kaydedilmemiş masraf kartı', count: openCards.length, href: '/masraf-kartlari' },
            { key: 'EINVOICE', label: 'Onay bekleyen e-Fatura', count: einv.find((g) => g.businessId === id)?._count._all ?? 0, href: '/e-fatura' },
            { key: 'TRANSFERS', label: 'Doğrulanmamış para transferi', count: transfers.filter((t) => t.fromBusinessId === id || t.toBusinessId === id).length, href: '/transferler' },
            { key: 'LOAN', label: 'Ödenmemiş kredi taksiti (ay sonuna kadar vadeli)', count: loans.filter((l) => l.businessId === id).flatMap((l) => plans.get(l.id) ?? []).filter((i) => i.status !== 'PAID' && i.dueDate <= lastDay).length, href: '/krediler' },
            { key: 'SOURCES', label: 'Ay sonuna kadar verisi gelmemiş kaynak', count: staleSources.length, href: '/aktarim', detail: staleSources.map((s) => s.name) },
          ];
          return {
            businessId: id,
            locked: lock ? { at: lock.lockedAt, by: lockUsers.find((u) => u.id === lock.lockedById)?.name ?? null } : null,
            openTotal: checks.reduce((s, c) => s + c.count, 0),
            checks,
          };
        }),
      };
    });
  }
}
