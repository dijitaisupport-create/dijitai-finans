import { describe, expect, it } from 'vitest';
import { cashSale, classifyCashLine, computeSummary, expensePaid, internalTransfer, JournalDraft, KindTotals, LEDGER_KINDS, MemoryLedger, ownerContribution, ownerDraw, reversal, summarizeCashBook, suggestCashGroup, CashGroup, salaryPaid } from '../src';

const KASA = { key: 'kasa', kind: 'CASH' as const };
const BANKA = { key: 'banka', kind: 'BANK' as const };
const groups: Record<string, CashGroup> = { Elektrik: 'BILL', 'İşyeri kirası (ödenen)': 'RENT', Temizlik: 'OTHER' };
const groupOf = (c: string) => groups[c];

/** Bellek defterinden bir para hesabının kasa defteri satırları */
function bookLines(js: (JournalDraft & { reversal?: boolean })[], key: string) {
  return js.flatMap((j) =>
    j.lines
      .filter((l) => l.accountKey === key)
      .map((l) => ({
        amount: l.amount,
        cls: classifyCashLine({ amount: l.amount, journalType: j.type, reversal: !!j.reversal, others: j.lines.filter((o) => o !== l).map((o) => ({ kind: o.kind, category: o.category, moneyAccountId: o.kind === 'CASH' || o.kind === 'BANK' ? o.accountKey : null })) }, groupOf),
      })),
  );
}

describe('Kasa defteri (belgesiz kasa senaryosu)', () => {
  it('Otopark: hasılat, fatura, kira, elden nakit çıkışı, bankaya yatırma → kalan doğru, gelir/gider karışmaz', () => {
    const dim = { businessId: 'A', branchId: 'otopark' };
    const js: (JournalDraft & { reversal?: boolean })[] = [
      cashSale({ ...dim, date: '2026-12-01', moneyAccount: KASA, amount: '6000', category: 'Otopark günlük hasılat' }),
      cashSale({ ...dim, date: '2026-12-02', moneyAccount: KASA, amount: '1500', category: 'Otopark abonelik' }),
      expensePaid({ ...dim, date: '2026-12-02', moneyAccount: KASA, amount: '800', category: 'Elektrik' }),
      expensePaid({ ...dim, date: '2026-12-03', moneyAccount: KASA, amount: '2000', category: 'İşyeri kirası (ödenen)' }),
      expensePaid({ ...dim, date: '2026-12-03', moneyAccount: KASA, amount: '150', category: 'Temizlik' }),
      ownerDraw({ ...dim, date: '2026-12-04', moneyAccount: KASA, amount: '3000' }),
      ownerContribution({ ...dim, date: '2026-12-05', moneyAccount: KASA, amount: '500' }),
      internalTransfer({ businessId: 'A', date: '2026-12-05', from: KASA, to: BANKA, amount: '1000' }),
    ];
    const s = summarizeCashBook('200', bookLines(js, 'kasa'));
    expect(s.inflow).toBe('8000.00'); // 6000 + 1500 + 500
    expect(s.outflow).toBe('6950.00'); // 800 + 2000 + 150 + 3000 + 1000
    expect(s.closing).toBe('1250.00');
    expect(s.expense).toBe('2950.00'); // masraf: elektrik + kira + temizlik; elden nakit ve transfer masraf değil
    const g = Object.fromEntries(s.groups.map((x) => [x.key, x]));
    expect(g.SALES.total).toBe('7500.00');
    expect(g.SALES.items.map((i) => i.label)).toEqual(['Otopark günlük hasılat', 'Otopark abonelik']);
    expect(g.BILL.total).toBe('800.00');
    expect(g.RENT.total).toBe('2000.00');
    expect(g.EXPENSE.total).toBe('150.00');
    expect(g.OWNER_OUT.total).toBe('3000.00');
    expect(g.OWNER_IN.total).toBe('500.00');
    expect(g.TRANSFER_OUT.total).toBe('1000.00');

    // Elden nakit çıkışı/girişi gelir/gider değildir: sonuç = 7.500 − 2.950
    const l = new MemoryLedger();
    js.forEach((j) => l.post(j));
    const t: KindTotals = {};
    for (const k of LEDGER_KINDS) t[k] = l.balance((x) => x.kind === k).toFixed(2);
    const m = computeSummary(t, t, { costsComplete: true, cashSourcesComplete: true });
    expect(m.managementResult.value).toBe('4550.00');
    expect(l.balance((x) => x.kind === 'OWNER').toFixed(2)).toBe('2500.00');
  });

  it('Ters kayıt ilk kaydın grubunda eksi görünür; kalan yine tutar', () => {
    const dim = { businessId: 'A' };
    const e = expensePaid({ ...dim, date: '2026-12-02', moneyAccount: KASA, amount: '800', category: 'Elektrik' });
    const d = ownerDraw({ ...dim, date: '2026-12-02', moneyAccount: KASA, amount: '300' });
    const js = [e, d, { ...reversal(e, '2026-12-03'), reversal: true }, { ...reversal(d, '2026-12-03'), reversal: true }];
    const s = summarizeCashBook('1000', bookLines(js, 'kasa'));
    const g = Object.fromEntries(s.groups.map((x) => [x.key, x]));
    expect(g.BILL.total).toBe('0.00');
    expect(g.OWNER_OUT.total).toBe('0.00');
    expect(g.OWNER_IN).toBeUndefined();
    expect(s.closing).toBe('1000.00');
    expect(s.inflow).toBe('0.00');
    expect(s.outflow).toBe('0.00');
  });

  it('Kalem adına göre kasa grubu önerisi', () => {
    expect(suggestCashGroup('Elektrik', 'OPEX')).toBe('BILL');
    expect(suggestCashGroup('Su', 'OPEX')).toBe('BILL');
    expect(suggestCashGroup('İşyeri kirası (ödenen)', 'OPEX')).toBe('RENT');
    expect(suggestCashGroup('Personel maaşı', 'OPEX')).toBe('PAYROLL');
    expect(suggestCashGroup('Kafe malzeme maliyeti', 'COGS')).toBe('SUPPLY');
    expect(suggestCashGroup('Temizlik', 'OPEX')).toBe('MAINT');
    expect(suggestCashGroup('Tadilat', 'OPEX')).toBe('MAINT');
    expect(suggestCashGroup('SGK işveren primi', 'OPEX')).toBe('SGK');
    expect(suggestCashGroup('Vergi, harç ve aidat', 'OPEX')).toBe('TAX');
    expect(suggestCashGroup('POS komisyonu', 'OPEX')).toBe('FEES');
    expect(suggestCashGroup('Banka masrafı ve komisyon', 'OPEX')).toBe('FEES');
    expect(suggestCashGroup('Muhasebe ve danışmanlık', 'OPEX')).toBe('OTHER');
  });
});

describe('Maaşın resmî ve elden kısmı', () => {
  it('Elden kısım kasa defterinde maaş gideri olarak görünür, transfer sayılmaz', () => {
    groups['Personel maaşı'] = 'PAYROLL';
    const j = salaryPaid({ businessId: 'A', date: '2026-12-31', moneyAccount: BANKA, gross: '30000', category: 'Personel maaşı', cash: { moneyAccount: KASA, amount: '8000' } });
    const kasa = bookLines([j], 'kasa');
    const banka = bookLines([j], 'banka');
    expect(kasa).toHaveLength(1);
    expect(kasa[0].cls.group).toBe('PAYROLL');
    expect(kasa[0].cls.contribution).toBe('8000.00');
    expect(banka[0].cls.group).toBe('PAYROLL');
    expect(banka[0].cls.contribution).toBe('22000.00');
  });
  it('Gerçek hesaplar arası transfer yine transfer', () => {
    const t = internalTransfer({ businessId: 'A', date: '2026-12-31', from: KASA, to: BANKA, amount: '500' });
    expect(bookLines([t], 'kasa')[0].cls.group).toBe('TRANSFER_OUT');
  });
});
