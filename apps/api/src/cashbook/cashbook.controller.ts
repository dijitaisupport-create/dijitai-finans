import { Body, Controller, ForbiddenException, Get, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { assertApprovalLimit } from '../common/approval-limit';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, fmtDate, isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeInformal, hasPermission, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { TransactionsController } from '../transactions/transactions.controller';
import { ExpensesController } from '../expenses/expenses.controller';
import { recordCashCount } from '../reconciliation/reconciliation.controller';
import { accountBalance } from '../accounts/accounts.controller';
import { activityCode } from '../org/org.controller';

const PAYROLL = 'Personel maaşı';

const BookQuery = z
  .object({
    accountId: uuid.optional(),
    businessId: uuid.optional(),
    branchId: uuid.optional(),
    /** Yalnız belgesiz kasalar */
    informal: z.enum(['1', '0']).optional(),
    month: month.optional(),
    /** Hareket listesini tek güne daraltır (özet ay için kalır) */
    day: isoDate.optional(),
    today: isoDate.optional(),
    /** Serbest tarih aralığı (ay yerine). İkisi birlikte verilir. */
    from: isoDate.optional(),
    to: isoDate.optional(),
    /** Karşılaştırma: önceki eşit dönem (varsayılan) veya geçen yılın aynı tarihleri */
    compare: z.enum(['onceki', 'gecen-yil']).optional(),
    /** Rakamdan detaya geçiş: hareket listesini kasa grubuna (ve alt kaleme) daraltır */
    group: z.string().regex(/^[A-Z_]{2,20}$/).optional(),
    item: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine((q) => !!q.from === !!q.to, { message: 'Tarih aralığı için başlangıç ve bitiş birlikte girilmelidir' });

const DailyDto = z
  .object({
    accountId: uuid,
    date: isoDate,
    idempotencyKey: z.string().min(8).max(100),
    activityId: uuid.nullable().optional(),
    incomes: z.array(z.object({ incomeSourceId: uuid, amount, vehicleCount: z.number().int().min(0).max(100000).optional(), memo: z.string().trim().max(300).optional() })).max(30).default([]),
    expenses: z
      .array(
        z
          .object({ categoryId: uuid.optional(), recurringExpenseId: uuid.optional(), amount, memo: z.string().trim().max(300).optional(), invoiceless: z.boolean().optional() })
          .refine((e) => !!e.categoryId !== !!e.recurringExpenseId, { message: 'Masraf için gider kalemi veya masraf kartı seçin' }),
      )
      .max(50)
      .default([]),
    ownerDraw: z.object({ amount, memo: z.string().trim().max(300).optional() }).optional(),
    ownerContribution: z.object({ amount, memo: z.string().trim().max(300).optional() }).optional(),
    counted: z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Sayım tutarı geçersiz').optional(),
  })
  .refine((d) => d.incomes.length || d.expenses.length || d.ownerDraw || d.ownerContribution || d.counted !== undefined, { message: 'Kaydedilecek satır yok' });

interface Row {
  lineId: string;
  journalId: string;
  accountId: string;
  date: Date;
  amount: Prisma.Decimal;
  type: string;
  memo: string | null;
  invoiceless: boolean;
  reversalOfId: string | null;
  reversedById: string | null;
  leaseId: string | null;
  employeeId: string | null;
  recurringExpenseId: string | null;
  createdAt: Date;
  others: core.CashBookOther[] | null;
}

type Acc = { id: string; name: string; kind: string; businessId: string; branchId: string | null; informal: boolean };

/**
 * Kasa defteri: kasaya giren para (nereden), çıkan para (hangi kalem, masraf kartı, fatura, kira, maaş, elden nakit çıkışı),
 * anlık kalan ve geçen ayla karşılaştırma. Belgesiz kasalar ayrı izin ister; toplam rakamlar (panel) değişmez.
 */
@Controller('kasa-defteri')
export class CashBookController {
  private readonly entries: TransactionsController;
  private readonly cards: ExpensesController;
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {
    this.entries = new TransactionsController(db, ledger);
    this.cards = new ExpensesController(db, ledger);
  }

  /** Seçilen kasalar: tek hesap veya kapsamdaki kasalar (isteğe bağlı işletme/şube/yalnız belgesiz) */
  private async accounts(tx: Tx, ctx: AuthContext, q: z.infer<typeof BookQuery>): Promise<Acc[]> {
    const informalOk = canSeeInformal(ctx);
    if (q.accountId) {
      const a = await tx.moneyAccount.findUnique({ where: { id: q.accountId } });
      if (!a || !inScope(ctx.scope, a.businessId, a.branchId) || (a.kind !== 'CASH' && a.kind !== 'BANK')) throw new DomainError('Hesap bulunamadı', 'NOT_FOUND', 404);
      if (a.informal && !informalOk) throw new ForbiddenException({ message: 'Belgesiz kasa defteri "Belgesiz kasalar" izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'informal_cash' } });
      return [a];
    }
    if (q.informal === '1' && !informalOk) throw new ForbiddenException({ message: 'Belgesiz kasalar ayrı izin gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'informal_cash' } });
    const list = await tx.moneyAccount.findMany({ where: { kind: 'CASH', active: true }, orderBy: { name: 'asc' } });
    return list.filter(
      (a) =>
        inScope(ctx.scope, a.businessId, a.branchId) &&
        (!a.informal || informalOk) &&
        (q.informal !== '1' || a.informal) &&
        (!q.businessId || a.businessId === q.businessId) &&
        (!q.branchId || a.branchId === q.branchId),
    );
  }

  @CenterStaff()
  @Get()
  book(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = BookQuery.parse(raw);
    const today = q.today ?? core.todayInTz();
    const m = q.month ?? core.monthOf(today);
    if (m > core.monthOf(today)) throw new DomainError('Gelecek ay seçilemez', 'FUTURE_PERIOD', 422);
    if (q.day && core.monthOf(q.day) !== m) throw new DomainError('Gün seçilen ayın içinde olmalı', 'DAY_OUT_OF_MONTH', 422);
    const custom = !!(q.from && q.to);
    if (custom) {
      if (q.from! > q.to!) throw new DomainError('Bitiş tarihi başlangıçtan önce olamaz', 'RANGE_INVALID', 422);
      if (q.to! > today) throw new DomainError('Gelecek tarih seçilemez', 'FUTURE_PERIOD', 422);
      if (core.daysBetween(q.from!, q.to!) > 366) throw new DomainError('Tarih aralığı en fazla bir yıl olabilir', 'RANGE_TOO_LONG', 422);
      if (q.month || q.day) throw new DomainError('Tarih aralığı ile ay veya gün birlikte seçilemez', 'RANGE_CONFLICT', 422);
    }
    const isCurrent = !custom && m === core.monthOf(today);
    const cmp = custom
      ? core.rangeComparison({ from: q.from!, to: q.to! }, q.compare === 'gecen-yil' ? 'lastYear' : 'previous')
      : q.compare === 'gecen-yil'
        ? core.rangeComparison(isCurrent ? core.monthToDateComparison(today).current : core.monthRange(m), 'lastYear')
        : isCurrent ? core.monthToDateComparison(today) : core.fullMonthComparison(m);
    // Özel aralık veya geçen yıl karşılaştırmasında "önceki tam ay" sütunu anlamsızdır; karşılaştırma dönemiyle aynı tutulur
    const prevFull = custom || q.compare === 'gecen-yil' ? cmp.previous : core.monthRange(core.addMonths(m, -1));
    const periods = { current: cmp.current, previous: cmp.previous, previousFull: prevFull, label: cmp.label, kind: cmp.kind, custom };

    return this.db.tx(ctx, async (tx) => {
      const accs = await this.accounts(tx, ctx, q);
      const ids = accs.map((a) => a.id);
      const [cats, names] = await Promise.all([tx.expenseCategory.findMany({ select: { name: true, cashGroup: true } }), tx.moneyAccount.findMany({ select: { id: true, name: true } })]);
      const groupMap = new Map(cats.map((c) => [c.name, c.cashGroup as core.CashGroup]));
      const groupOf = (c: string) => groupMap.get(c);
      const nameOf = new Map(names.map((a) => [a.id, a.name]));
      const empty = { opening: '0.00', inflow: '0.00', outflow: '0.00', net: '0.00', closing: '0.00', expense: '0.00', groups: [] } as core.CashBookSummary;
      if (!ids.length) return { month: m, today, isCurrentMonth: isCurrent, periods, accounts: [], current: empty, previous: empty, previousFull: empty, todaySummary: null, comparison: [], expenseByCategory: [], lines: [], counts: [], countsInPeriod: [], pending: null, filter: null };
      // Yalnız gereken dönemler okunur (geçen yıl karşılaştırmasında aradaki bir yıl taranmaz)
      const windows = [periods.current, periods.previous, prevFull].filter((w, i, a) => a.findIndex((x) => x.from === w.from && x.to === w.to) === i);
      const dateFilter = Prisma.join(windows.map((w) => Prisma.sql`l.date BETWEEN ${w.from}::date AND ${w.to}::date`), ' OR ');

      const rows = await tx.$queryRaw<Row[]>`
        SELECT l.id AS "lineId", l."journalId", l."moneyAccountId" AS "accountId", l.date, l.amount, j.type, j.memo, j.invoiceless,
          j."reversalOfId", j."reversedById", j."leaseId", j."employeeId", j."recurringExpenseId", j."createdAt",
          (SELECT json_agg(json_build_object('kind', o.kind, 'category', o.category, 'moneyAccountId', o."moneyAccountId", 'counterpartyBusinessId', o."counterpartyBusinessId"))
             FROM journal_line o WHERE o."journalId" = l."journalId" AND o."tenantId" = l."tenantId" AND o.id <> l.id) AS others
        FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
        WHERE l."moneyAccountId" = ANY(${ids}::uuid[]) AND (${dateFilter})
        ORDER BY l.date, j."createdAt", l.id`;
      const openingAt = async (from: string) => (await tx.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "moneyAccountId" = ANY(${ids}::uuid[]) AND date < ${from}::date`)[0].s;

      const classified = rows.map((r) => {
        const cls = core.classifyCashLine({ amount: r.amount.toString(), journalType: r.type, reversal: !!r.reversalOfId, others: r.others ?? [], leaseId: r.leaseId }, groupOf);
        return { r, date: fmtDate(r.date)!, cls };
      });
      const summarize = async (range: core.DateRange) =>
        core.summarizeCashBook(
          await openingAt(range.from),
          classified.filter((x) => x.date >= range.from && x.date <= range.to).map((x) => ({ cls: x.cls, amount: x.r.amount.toString() })),
        );
      const [current, previous, previousFull] = [await summarize(periods.current), await summarize(periods.previous), await summarize(prevFull)];
      // Üst bilgi şeridi: bugün ne geldi, ne çıktı, ne kadar masraf yapıldı (yalnız içinde bulunulan ay)
      const todaySummary = isCurrent ? await summarize({ from: today, to: today }) : null;

      // Kalem karşılaştırması: aynı gruplar, aynı ölçü (dönem toplamı)
      const keys = core.CASH_FLOW_GROUPS.filter((g) => [current, previous, previousFull].some((s) => s.groups.some((x) => x.key === g.key)));
      const val = (s: core.CashBookSummary, k: string) => s.groups.find((x) => x.key === k)?.total ?? '0.00';
      const comparison = keys.map((g) => {
        const c = val(current, g.key);
        const p = val(previous, g.key);
        return { key: g.key, dir: g.dir, label: g.label, current: c, previous: p, previousFull: val(previousFull, g.key), difference: core.money(c).minus(p).toFixed(2), percent: core.money(p).isZero() ? null : core.percentChange(c, p) };
      });

      // Kategori bazlı masraf dağılımı: masraf gruplarının alt kalemleri, pay ve karşılaştırma dönemiyle fark
      const expenseItems = (s: core.CashBookSummary) => s.groups.filter((g) => core.CASH_EXPENSE_FLOW_GROUPS.includes(g.key as core.CashFlowGroup)).flatMap((g) => g.items.map((i) => ({ group: g.key, label: i.label, total: i.total, count: i.count })));
      const curItems = expenseItems(current);
      const prevItems = expenseItems(previous);
      const expTotal = core.money(current.expense);
      const expenseByCategory = curItems
        .map((i) => {
          const p = prevItems.find((x) => x.group === i.group && x.label === i.label)?.total ?? '0.00';
          return { ...i, share: expTotal.isZero() ? null : core.money(i.total).div(expTotal).times(100).toFixed(1), previous: p, difference: core.money(i.total).minus(p).toFixed(2) };
        })
        .concat(prevItems.filter((p) => !curItems.some((c) => c.group === p.group && c.label === p.label)).map((p) => ({ ...p, total: '0.00', count: 0, share: expTotal.isZero() ? null : '0.0', previous: p.total, difference: core.money(p.total).neg().toFixed(2) })))
        .sort((a, b) => Number(b.total) - Number(a.total) || Number(b.previous) - Number(a.previous));

      // Dönemdeki sayımlar ve fark kayıtları: kasa farkı satırı sayımın kendisine bağlanır
      const periodCounts = await tx.$queryRaw<{ id: string; moneyAccountId: string; date: Date; expected: Prisma.Decimal; counted: Prisma.Decimal; difference: Prisma.Decimal; journalId: string | null; diffStatus: string }[]>`
        SELECT id, "moneyAccountId", date, expected, counted, difference, "journalId", "diffStatus" FROM cash_count
        WHERE "moneyAccountId" = ANY(${ids}::uuid[]) AND date BETWEEN ${periods.current.from}::date AND ${periods.current.to}::date ORDER BY date DESC, "moneyAccountId" LIMIT 400`;
      const countsInPeriod = periodCounts.map((c) => ({ id: c.id, accountId: c.moneyAccountId, account: nameOf.get(c.moneyAccountId) ?? '—', date: fmtDate(c.date), expected: c.expected.toFixed(2), counted: c.counted.toFixed(2), difference: c.difference.toFixed(2), journalId: c.journalId, diffStatus: c.diffStatus }));
      const countJournal = new Map(periodCounts.filter((c) => c.journalId).map((c) => [c.journalId!, c.id]));

      const canPayroll = hasPermission(ctx, 'payroll');
      const listFrom = q.day ?? periods.current.from;
      const listTo = q.day ?? periods.current.to;
      const matches = (x: { cls: core.CashBookClass }) => (!q.group || x.cls.group === q.group) && (!q.item || x.cls.label === q.item);
      // Cari / ekstre: devreden bakiye + satır satır kalan (eskiden yeniye birikir, yeniden eskiye listelenir)
      const listOpening = await openingAt(listFrom);
      let running = core.money(listOpening);
      const listed = classified
        .filter((x) => x.date >= listFrom && x.date <= listTo)
        .map((x) => ({ ...x, balance: (running = running.plus(x.r.amount.toString())).toFixed(2) }))
        // Filtre kalan sütununu bozmaz: kalan tüm hareketlerle hesaplanır, sonra liste daraltılır
        .filter(matches);
      const lines = listed
        .reverse()
        .slice(0, 1000)
        .map(({ r, date, cls, balance }) => ({
          journalId: r.journalId,
          accountId: r.accountId,
          account: nameOf.get(r.accountId) ?? '—',
          date,
          type: r.type,
          group: cls.group,
          dir: cls.dir,
          label: cls.otherAccountId ? `${cls.label}: ${nameOf.get(cls.otherAccountId) ?? '—'}` : cls.label,
          memo: r.employeeId && !canPayroll ? null : r.memo,
          amount: core.money(r.amount.toString()).toFixed(2),
          invoiceless: r.invoiceless,
          fromCard: !!r.recurringExpenseId,
          isReversal: !!r.reversalOfId,
          reversed: !!r.reversedById,
          balance,
          cashCountId: countJournal.get(r.journalId) ?? null,
        }));

      const [balances, countRows] = await Promise.all([
        tx.$queryRaw<{ id: string; b: string }[]>`SELECT "moneyAccountId" id, SUM(amount)::text b FROM journal_line WHERE "moneyAccountId" = ANY(${ids}::uuid[]) AND date <= ${periods.current.to}::date GROUP BY 1`,
        tx.$queryRaw<{ moneyAccountId: string; date: Date; expected: Prisma.Decimal; counted: Prisma.Decimal; difference: Prisma.Decimal }[]>`
          SELECT DISTINCT ON ("moneyAccountId") "moneyAccountId", date, expected, counted, difference FROM cash_count
          WHERE "moneyAccountId" = ANY(${ids}::uuid[]) AND date <= ${periods.current.to}::date ORDER BY "moneyAccountId", date DESC`,
      ]);

      // Bu ay ödenmesi beklenen, henüz girilmemiş masraf kartları (kasaların işletme/şubeleri). Tahmindir; ödeme hesabı kartta yoktur.
      let pending: null | { items: { id: string; name: string; dueDate: string; expected: string | null; status: string }[]; total: string; unknown: number; projectedClosing: string } = null;
      if (isCurrent) {
        const bizSet = new Set(accs.map((a) => a.businessId));
        const branchSet = new Set(accs.map((a) => a.branchId).filter(Boolean) as string[]);
        const onlyBranches = accs.every((a) => a.branchId);
        const cards = (await tx.recurringExpense.findMany({ where: { active: true } })).filter(
          (c) => inScope(ctx.scope, c.businessId, c.branchId) && bizSet.has(c.businessId) && (onlyBranches ? !!c.branchId && branchSet.has(c.branchId) : true) && core.isDueInMonth(c, m),
        );
        const done = cards.length ? await tx.journal.findMany({ where: { recurringExpenseId: { in: cards.map((c) => c.id) }, recurringPeriod: m, reversedById: null, reversalOfId: null }, select: { recurringExpenseId: true } }) : [];
        const doneSet = new Set(done.map((d) => d.recurringExpenseId));
        const open = cards.filter((c) => !doneSet.has(c.id));
        const items = open.map((c) => {
          const due = core.dueDateOf(c, m);
          return { id: c.id, name: c.name, dueDate: due, expected: c.amount ? c.amount.toFixed(2) : null, status: core.occurrenceStatus(due, today, false) };
        });
        const total = core.sum(items.map((i) => i.expected ?? '0'));
        pending = { items: items.sort((a, b) => a.dueDate.localeCompare(b.dueDate)), total: total.toFixed(2), unknown: items.filter((i) => !i.expected).length, projectedClosing: core.money(current.closing).minus(total).toFixed(2) };
      }

      return {
        month: m,
        today,
        isCurrentMonth: isCurrent,
        periods,
        accounts: accs.map((a) => ({ id: a.id, name: a.name, kind: a.kind, businessId: a.businessId, branchId: a.branchId, informal: a.informal, balance: core.money(balances.find((b) => b.id === a.id)?.b ?? '0').toFixed(2) })),
        current,
        previous,
        previousFull,
        todaySummary,
        comparison,
        expenseByCategory,
        countsInPeriod,
        countDifferenceTotal: core.sum(countsInPeriod.map((c) => c.difference)).toFixed(2),
        filter: q.group ? { group: q.group, label: core.CASH_FLOW_GROUPS.find((g) => g.key === q.group)?.label ?? q.group, item: q.item ?? null } : null,
        lines,
        listOpening: core.money(listOpening).toFixed(2),
        counts: countRows.map((c) => ({ accountId: c.moneyAccountId, account: nameOf.get(c.moneyAccountId) ?? '—', date: fmtDate(c.date), expected: c.expected.toFixed(2), counted: c.counted.toFixed(2), difference: c.difference.toFixed(2) })),
        pending,
      };
    });
  }

  /** Günlük kasa girişi formunun önerileri: faaliyet, sık kullanılan gelir kaynakları, bu ay girilmemiş masraf kartları */
  @CenterStaff()
  @Get('gunluk-hazirlik')
  prepare(@Auth() ctx: AuthContext, @Query('accountId') accountId: string, @Query('date') dateRaw?: string) {
    uuid.parse(accountId);
    const date = dateRaw ? isoDate.parse(dateRaw) : core.todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const [acc] = await this.accounts(tx, ctx, { accountId });
      if (acc.kind !== 'CASH') throw new DomainError('Günlük giriş yalnız kasa için yapılır', 'ACCOUNT_KIND');
      const act = await tx.$queryRaw<{ activityId: string; n: number }[]>`
        SELECT r."activityId", COUNT(*)::int n FROM journal_line l JOIN journal_line r ON r."journalId" = l."journalId" AND r.kind = 'REVENUE'
        WHERE l."moneyAccountId" = ${acc.id}::uuid AND r."activityId" IS NOT NULL AND l.date > (${date}::date - 90)
        GROUP BY 1 ORDER BY 2 DESC LIMIT 1`;
      const used = await tx.$queryRaw<{ category: string; n: number }[]>`
        SELECT r.category, COUNT(*)::int n FROM journal_line l JOIN journal_line r ON r."journalId" = l."journalId" AND r.kind = 'REVENUE'
        WHERE l."moneyAccountId" = ${acc.id}::uuid AND r.category IS NOT NULL AND l.date > (${date}::date - 90)
        GROUP BY 1 ORDER BY 2 DESC LIMIT 5`;
      const sources = await tx.incomeSource.findMany({ where: { active: true }, orderBy: { name: 'asc' } });
      // Firmasız nakit biriminde geçmiş yoksa birimin kendi faaliyeti ve kendi gelir kaynağı önerilir
      const biz = await tx.business.findUnique({ where: { id: acc.businessId }, select: { name: true, standalone: true } });
      const own = (n: string) => !!biz?.standalone && n.toLocaleLowerCase('tr-TR').startsWith(biz.name.toLocaleLowerCase('tr-TR'));
      let suggestedActivityId: string | null = act[0]?.activityId ?? null;
      if (!suggestedActivityId && biz?.standalone) suggestedActivityId = (await tx.activity.findMany({ where: { active: true }, select: { id: true, name: true } })).find((a) => activityCode(a.name) === activityCode(biz.name))?.id ?? null;
      const m = core.monthOf(date);
      const cards = (await tx.recurringExpense.findMany({ where: { active: true, businessId: acc.businessId } })).filter(
        (c) => inScope(ctx.scope, c.businessId, c.branchId) && (!acc.branchId || !c.branchId || c.branchId === acc.branchId) && core.isDueInMonth(c, m),
      );
      const done = cards.length ? await tx.journal.findMany({ where: { recurringExpenseId: { in: cards.map((c) => c.id) }, recurringPeriod: m, reversedById: null, reversalOfId: null }, select: { recurringExpenseId: true } }) : [];
      const doneSet = new Set(done.map((d) => d.recurringExpenseId));
      const counted = await tx.cashCount.findFirst({ where: { moneyAccountId: acc.id, date: new Date(`${date}T00:00:00Z`) } });
      return {
        account: { id: acc.id, name: acc.name, businessId: acc.businessId, branchId: acc.branchId, informal: acc.informal },
        date,
        balanceBefore: await accountBalance(tx, acc.id, date),
        suggestedActivityId,
        /** Sık kullanılan kaynaklar önce (son 90 gün) */
        sources: sources
          .map((s) => ({ id: s.id, name: s.name, uses: used.find((u) => u.category === s.name)?.n ?? 0, own: own(s.name) }))
          .sort((a, b) => b.uses - a.uses || Number(b.own) - Number(a.own) || a.name.localeCompare(b.name, 'tr'))
          .map(({ id, name, uses, own: suggested }) => ({ id, name, uses, suggested })),
        cards: cards
          .filter((c) => !doneSet.has(c.id))
          .map((c) => ({ id: c.id, name: c.name, dueDate: core.dueDateOf(c, m), expected: c.amount ? c.amount.toFixed(2) : null, amountMode: c.amountMode })),
        countedToday: counted ? { counted: counted.counted.toFixed(2), difference: counted.difference.toFixed(2) } : null,
      };
    });
  }

  /**
   * Günlük kasa girişi: gelen paralar (kaynağıyla), masraflar (kalem veya masraf kartıyla), elden nakit çıkışı / girişi
   * ve gün sonu sayımı tek seferde, tek işlemde. Bir satır hata verirse hiçbiri kaydedilmez. Aynı anahtarla tekrar gönderim
   * yeni hareket üretmez.
   */
  @CenterStaff()
  @Post('gunluk')
  daily(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = DailyDto.parse(body);
    if (dto.date > core.todayInTz()) throw new DomainError('Gelecek tarihe kasa girişi yapılamaz', 'FUTURE_DATE', 422);
    return this.db.tx(ctx, async (tx) => {
      const [acc] = await this.accounts(tx, ctx, { accountId: dto.accountId });
      if (acc.kind !== 'CASH') throw new DomainError('Günlük giriş yalnız kasa için yapılır', 'ACCOUNT_KIND');
      const base = { businessId: acc.businessId, branchId: acc.branchId, allocation: acc.branchId ? undefined : ('CENTER' as const), date: dto.date, accountId: acc.id };
      const posted: { kind: string; id: string; created: boolean }[] = [];
      for (const [i, inc] of dto.incomes.entries()) {
        const r = await this.entries.createEntry(tx, ctx, { ...base, type: 'CASH_SALE', idempotencyKey: `${dto.idempotencyKey}:in:${i}`, amount: inc.amount, incomeSourceId: inc.incomeSourceId, activityId: dto.activityId ?? null, vehicleCount: inc.vehicleCount, memo: inc.memo });
        posted.push({ kind: 'income', ...r });
      }
      for (const [i, e] of dto.expenses.entries()) {
        await assertApprovalLimit(tx, ctx, e.amount, 'Bu gider satırı');
        if (e.recurringExpenseId) {
          const r = await this.cards.recordCard(tx, ctx, e.recurringExpenseId, { period: core.monthOf(dto.date), date: dto.date, amount: e.amount, mode: 'PAID', accountId: acc.id, idempotencyKey: `${dto.idempotencyKey}:card:${i}`, memo: e.memo, invoiceless: e.invoiceless });
          posted.push({ kind: 'card', ...r });
          continue;
        }
        const cat = await tx.expenseCategory.findUnique({ where: { id: e.categoryId! } });
        if (!cat || !cat.active) throw new DomainError('Gider kalemi bulunamadı veya pasif', 'INVALID_REFERENCE');
        if (cat.name === PAYROLL) throw new DomainError('Maaş ödemesi Personel ekranından girilir (bordro izni ve personel seçimi gerekir)', 'PAYROLL_SCREEN');
        const r = await this.entries.createEntry(tx, ctx, { ...base, type: cat.kind === 'COGS' ? 'COST_PAID' : 'EXPENSE_PAID', idempotencyKey: `${dto.idempotencyKey}:ex:${i}`, amount: e.amount, category: cat.name, activityId: dto.activityId ?? null, memo: e.memo, invoiceless: e.invoiceless });
        posted.push({ kind: 'expense', ...r });
      }
      if (dto.ownerContribution) posted.push({ kind: 'ownerIn', ...(await this.entries.createEntry(tx, ctx, { ...base, type: 'OWNER_CONTRIBUTION', idempotencyKey: `${dto.idempotencyKey}:owner-in`, amount: dto.ownerContribution.amount, memo: dto.ownerContribution.memo })) });
      if (dto.ownerDraw) await assertApprovalLimit(tx, ctx, dto.ownerDraw.amount, 'Elden nakit çıkışı');
      if (dto.ownerDraw) posted.push({ kind: 'ownerOut', ...(await this.entries.createEntry(tx, ctx, { ...base, type: 'OWNER_DRAW', idempotencyKey: `${dto.idempotencyKey}:owner-out`, amount: dto.ownerDraw.amount, memo: dto.ownerDraw.memo })) });
      let count: Awaited<ReturnType<typeof recordCashCount>> | null = null;
      if (dto.counted !== undefined) {
        const replay = posted.length > 0 && posted.every((p) => !p.created);
        const prev = await tx.cashCount.findFirst({ where: { moneyAccountId: acc.id, date: new Date(`${dto.date}T00:00:00Z`) } });
        // Aynı formun tekrar gönderimi: sayım zaten girilmişse yeniden denemede hata verme
        if (prev && (replay || !posted.length) && prev.counted.toFixed(2) === core.money(dto.counted).toFixed(2)) {
          count = { id: prev.id, expected: prev.expected.toFixed(2), counted: prev.counted.toFixed(2), difference: prev.difference.toFixed(2), journalId: prev.journalId, diffStatus: prev.diffStatus };
        } else {
          count = await recordCashCount(tx, ctx, this.ledger, acc.id, dto.date, dto.counted);
        }
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'cashbook.daily', entity: 'money_account', entityId: acc.id, data: { date: dto.date, posted: posted.length, created: posted.filter((p) => p.created).length, counted: dto.counted ?? null } } });
      return { posted: posted.length, created: posted.filter((p) => p.created).length, journalIds: posted.map((p) => p.id), count, balanceAfter: await accountBalance(tx, acc.id, dto.date) };
    });
  }
}
