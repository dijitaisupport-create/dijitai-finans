import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { fmtDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeBusiness, hasPermission, inScope, scopeFilter } from '../auth/context';
import { openLines } from '../counterparties/counterparties.controller';
import { leaseAccruals } from '../leases/leases.controller';
import { loanPlans } from '../loans/loans.controller';

const HORIZONS = [7, 30, 90];
const SOURCE_LABEL: Record<string, string> = {
  RECEIVABLE: 'Vadeli alacak (kayıtlı)',
  PAYABLE: 'Vadeli borç (kayıtlı)',
  POS: 'Bankaya geçecek POS (komisyon öncesi)',
  RENT: 'Kira (tahakkuk edilmemiş ay, KDV hariç)',
  EXPENSE_CARD: 'Masraf kartı (kaydedilmemiş)',
  SALARY: 'Maaşlar (ödenmemiş ay)',
  LOAN: 'Kredi taksiti (anapara + faiz)',
};

interface Item extends core.ForecastItem { businessId: string; label: string }

/**
 * 7/30/90 günlük nakit tahmini. Kesin (kayıtlı vadeli alacak/borç) ve tahmini (kaydı olmayan beklenen) hareketler ayrıdır.
 * Kaynak eksikse ilgili kalem tahmine girmez ve "eksik" olarak bildirilir; sıfırla doldurulmaz.
 */
@Controller('nakit-tahmini')
export class ForecastController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  forecast(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    return this.compute(ctx, q, HORIZONS).then(({ allItems: _all, ...rest }) => rest);
  }

  /** Aynı hesap; Dijitai AI nakit ajanı 7/15/30/60/90 gün ve tüm kalemlerle kullanır (ikinci hesap motoru yok) */
  compute(ctx: AuthContext, q: Record<string, string>, horizons: number[]) {
    const HORIZONS = horizons;
    const f = z.object({ businessId: uuid.optional() }).parse(q);
    const today = core.todayInTz();
    const max = Math.max(...HORIZONS);
    const last = core.addDays(today, max);
    const payroll = hasPermission(ctx, 'payroll');
    return this.db.tx(ctx, async (tx) => {
      const bizOk = (id: string) => canSeeBusiness(ctx.scope, id) && (!f.businessId || id === f.businessId);
      const items: Item[] = [];
      const gaps: string[] = [];

      // Başlangıç: kullanılabilir banka + kasa (bugün itibarıyla); bekleyen POS ayrı kalem
      const acc = await tx.$queryRaw<{ id: string; kind: string; businessId: string; branchId: string | null; isAvailable: boolean; currency: string; balance: core.Decimal }[]>`
        SELECT a.id, a.kind::text, a."businessId", a."branchId", a."isAvailable", a.currency, COALESCE(SUM(l.amount) FILTER (WHERE l.date <= ${today}::date), 0) AS balance
        FROM money_account a LEFT JOIN journal_line l ON l."moneyAccountId" = a.id AND l."tenantId" = a."tenantId"
        WHERE a.active AND ${scopeFilter(ctx.scope, 'a')} GROUP BY a.id`;
      const mine = acc.filter((a) => bizOk(a.businessId) && inScope(ctx.scope, a.businessId, a.branchId));
      const foreign = mine.filter((a) => a.currency !== 'TRY');
      if (foreign.length) gaps.push(`${foreign.length} döviz hesabı doğrulanmış kur olmadan tahmine katılmadı`);
      const tryAcc = mine.filter((a) => a.currency === 'TRY');
      const opening = tryAcc.filter((a) => a.isAvailable && (a.kind === 'CASH' || a.kind === 'BANK')).reduce((s, a) => s.plus(a.balance), new core.Decimal(0));
      for (const a of tryAcc.filter((x) => x.kind === 'POS_PENDING' && new core.Decimal(x.balance).gt(0)))
        items.push({ date: core.addDays(today, 1), amount: a.balance.toString(), certainty: 'ESTIMATED', source: 'POS', businessId: a.businessId, label: SOURCE_LABEL.POS });

      // Kayıtlı vadeli alacak ve borçlar: cari + işletme bazında FIFO açık kalemler
      const lines = (await openLines(tx, ctx, today, { businessId: f.businessId })).filter((l) => bizOk(l.businessId));
      const groups = new Map<string, typeof lines>();
      for (const l of lines) {
        const k = `${l.kind}|${l.businessId}|${l.counterpartyId ?? '-'}`;
        groups.set(k, [...(groups.get(k) ?? []), l]);
      }
      for (const [k, g] of groups) {
        const [kind, businessId] = k.split('|');
        const sign = kind === 'RECEIVABLE' ? 1 : -1;
        const q2 = core.openQueue(g.map((l) => ({ date: fmtDate(l.date)!, dueDate: fmtDate(l.dueDate), amount: new core.Decimal(l.amount).mul(sign).toString() })), today);
        for (const it of q2.items) items.push({ date: it.due, amount: it.rest.mul(sign).toString(), certainty: 'FIRM', source: kind, businessId, label: SOURCE_LABEL[kind] });
      }

      // Kredi taksitleri: ödenmemiş taksitler vade tarihinde kesin çıkış
      const loans = (await tx.loan.findMany({ where: { active: true } })).filter((l) => bizOk(l.businessId));
      const plans = await loanPlans(tx, loans.map((l) => l.id), today);
      for (const l of loans) for (const i of plans.get(l.id) ?? []) {
        if (i.status === 'PAID') continue;
        items.push({ date: i.dueDate, amount: i.principal.plus(i.interest).neg().toString(), certainty: 'FIRM', source: 'LOAN', businessId: l.businessId, label: `${SOURCE_LABEL.LOAN} · ${l.name} ${i.no}. taksit` });
      }

      // Kira: ufuktaki ayların henüz tahakkuk edilmemiş kiraları (tahakkuk edilmiş olanlar zaten alacakta)
      const months: string[] = [];
      for (let m = today.slice(0, 7); m <= last.slice(0, 7); m = core.addDays(`${m}-28`, 7).slice(0, 7)) months.push(m);
      const leases = (await tx.leaseContract.findMany({ where: { active: true } })).filter((l) => bizOk(l.businessId));
      const accr = await leaseAccruals(tx, leases.map((l) => l.id), today);
      for (const l of leases) for (const m of months) {
        const due = `${m}-${String(l.dueDay).padStart(2, '0')}`;
        if (due < today || due > last) continue;
        if (fmtDate(l.startDate)! > due || (l.endDate && fmtDate(l.endDate)! < due)) continue;
        if (accr.get(l.id)?.items.some((a) => a.period === m)) continue;
        items.push({ date: due, amount: l.monthlyRent.toString(), certainty: 'ESTIMATED', source: 'RENT', businessId: l.businessId, label: `${SOURCE_LABEL.RENT} · ${l.lesseeName}` });
      }

      // Masraf kartları: ufukta vadesi gelen ve kaydedilmemiş; tutarı değişken kartlar sayılır ama toplama girmez
      const cards = (await tx.recurringExpense.findMany({ where: { active: true } })).filter((c) => bizOk(c.businessId) && inScope(ctx.scope, c.businessId, c.branchId));
      const recorded = cards.length ? await tx.journal.findMany({ where: { recurringExpenseId: { in: cards.map((c) => c.id) }, recurringPeriod: { in: months }, reversedById: null, reversalOfId: null }, select: { recurringExpenseId: true, recurringPeriod: true } }) : [];
      let unknownCards = 0;
      for (const c of cards) for (const m of months) {
        if (!core.isDueInMonth(c, m)) continue;
        const due = core.dueDateOf(c, m);
        if (due < today || due > last || recorded.some((r) => r.recurringExpenseId === c.id && r.recurringPeriod === m)) continue;
        if (!c.amount) { unknownCards++; continue; }
        items.push({ date: due, amount: c.amount.neg().toString(), certainty: 'ESTIMATED', source: 'EXPENSE_CARD', businessId: c.businessId, label: `${SOURCE_LABEL.EXPENSE_CARD} · ${c.name}` });
      }
      if (unknownCards) gaps.push(`${unknownCards} masraf kartı ödemesinin tutarı değişken; tahmine katılmadı`);

      // Maaş: yalnız bordro izniyle; maaş günü tanımlı olmadığından ay sonu varsayılır. Kişi değil işletme toplamı gösterilir.
      let salaryIncluded = false;
      if (payroll) {
        const emps = (await tx.employee.findMany({ where: { active: true } })).filter((e) => bizOk(e.businessId) && inScope(ctx.scope, e.businessId, e.branchId));
        // Eski kayıtlarda dönem alanı yoksa ödeme tarihinin ayı esas alınır (personel ekranıyla aynı kural)
        const paidRows = emps.length ? await tx.journal.findMany({ where: { employeeId: { in: emps.map((e) => e.id) }, reversedById: null, reversalOfId: null, OR: [{ salaryPeriod: { in: months } }, { salaryPeriod: null, date: { gte: new Date(`${months[0]}-01`) } }] }, select: { employeeId: true, salaryPeriod: true, date: true } }) : [];
        const paid = paidRows.map((p) => ({ employeeId: p.employeeId, salaryPeriod: p.salaryPeriod ?? fmtDate(p.date)!.slice(0, 7) }));
        for (const m of months) {
          const [y, mm] = m.split('-').map(Number);
          const due = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
          if (due < today || due > last) continue;
          const byBiz = new Map<string, core.Decimal>();
          for (const e of emps) {
            if (e.startDate && fmtDate(e.startDate)! > due) continue;
            if (e.endDate && fmtDate(e.endDate)! < `${m}-01`) continue;
            if (paid.some((p) => p.employeeId === e.id && p.salaryPeriod === m)) continue;
            byBiz.set(e.businessId, (byBiz.get(e.businessId) ?? new core.Decimal(0)).plus(e.monthlySalary));
          }
          for (const [businessId, total] of byBiz) items.push({ date: due, amount: total.neg().toString(), certainty: 'ESTIMATED', source: 'SALARY', businessId, label: `${SOURCE_LABEL.SALARY} · ${m}` });
        }
        salaryIncluded = true;
      } else gaps.push('Maaşlar bordro izni olmadığı için tahmine katılmadı');

      const result = core.forecastCash({ today, opening: opening.toString(), items, horizons: HORIZONS });
      const bySource = Object.keys(SOURCE_LABEL).map((source) => {
        const own = items.filter((i) => i.source === source && i.date >= today && i.date <= last);
        return { source, label: SOURCE_LABEL[source], count: own.length, total: own.reduce((s, i) => s.plus(i.amount), new core.Decimal(0)).toFixed(2) };
      }).filter((s) => s.count);
      return {
        today,
        ...result,
        salaryIncluded,
        gaps,
        bySource,
        upcoming: items
          .filter((i) => i.date >= today && i.date <= core.addDays(today, 30))
          .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
          .slice(0, 200)
          .map((i) => ({ date: i.date, amount: core.money(i.amount).toFixed(2), certainty: i.certainty, source: i.source, label: i.label, businessId: i.businessId })),
        allItems: items.filter((i) => i.date >= today && i.date <= last).map((i) => ({ date: i.date, amount: core.money(i.amount).toFixed(2), certainty: i.certainty, source: i.source, label: i.label, businessId: i.businessId })),
        overdueItems: items.filter((i) => i.date < today).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 100)
          .map((i) => ({ date: i.date, amount: core.money(i.amount).toFixed(2), source: i.source, label: i.label, businessId: i.businessId })),
      };
    });
  }
}
