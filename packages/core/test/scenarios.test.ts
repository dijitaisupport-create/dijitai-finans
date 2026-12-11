import { describe, expect, it } from 'vitest';
import {
  MemoryLedger, cardSale, posSettlement, cashSale, expensePaid, openingBalance, cashCountDifference,
  rentAccrual, collection, internalTransfer, intercoTransfer, assertBalanced, reversal, computeSummary, sum, KindTotals, LEDGER_KINDS,
} from '../src';

const KASA = { key: 'kasa', kind: 'CASH' as const };
const BANKA = { key: 'banka', kind: 'BANK' as const };

function totals(l: MemoryLedger, pred: (date: string) => boolean = () => true): KindTotals {
  const out: KindTotals = {};
  for (const k of LEDGER_KINDS) out[k] = l.balance((x, j) => x.kind === k && pred(j.date)).toFixed(2);
  return out;
}

describe('CLAUDE.md §7 kabul senaryoları (defter düzeyi)', () => {
  it('Kafe 10.000 kart satışı, ertesi gün 9.750 banka girişi', () => {
    const l = new MemoryLedger();
    l.post(cardSale({ businessId: 'A', date: '2026-11-01', posKey: 'pos', amount: '10000' }));
    l.post(posSettlement({ businessId: 'A', date: '2026-11-02', posKey: 'pos', bankKey: 'banka', gross: '10000', net: '9750' }));
    const m = computeSummary(totals(l), totals(l), { costsComplete: true, cashSourcesComplete: true });
    expect(m.grossRevenue.value).toBe('10000.00');
    expect(l.balance((x) => x.category === 'POS komisyonu').toFixed(2)).toBe('250.00');
    expect(m.posPending.value).toBe('0.00');
    expect(l.journals.filter((j) => j.type === 'SALE')).toHaveLength(1);
    expect(m.availableCash.value).toBe('9750.00');
  });

  it('Otopark 6.000 nakit, 1.000 gider, açılış 500; sayım 5.400 → fark −100', () => {
    const l = new MemoryLedger();
    l.post(openingBalance({ businessId: 'A', date: '2026-11-01', account: KASA, amount: '500' }));
    l.post(cashSale({ businessId: 'A', date: '2026-11-01', moneyAccount: KASA, amount: '6000' }));
    l.post(expensePaid({ businessId: 'A', date: '2026-11-01', moneyAccount: KASA, amount: '1000', category: 'Temizlik' }));
    const expected = l.balance((x) => x.accountKey === 'kasa');
    expect(expected.toFixed(2)).toBe('5500.00');
    const r = cashCountDifference({ businessId: 'A', date: '2026-11-01', cashKey: 'kasa', expected, counted: '5400' });
    expect(r.difference).toBe('-100.00');
    l.post(r.journal!);
    expect(l.balance((x) => x.accountKey === 'kasa').toFixed(2)).toBe('5400.00');
    // Açılış bakiyesi gelir değildir
    const m = computeSummary(totals(l), totals(l), { costsComplete: true, cashSourcesComplete: true });
    expect(m.grossRevenue.value).toBe('6000.00');
  });

  it('Aylık kira 30.000, tahsilat 18.000', () => {
    const l = new MemoryLedger();
    l.post(rentAccrual({ businessId: 'A', date: '2026-11-01', amount: '30000' }));
    l.post(collection({ businessId: 'A', date: '2026-11-10', moneyAccount: BANKA, amount: '18000' }));
    const m = computeSummary(totals(l), totals(l), { costsComplete: true, cashSourcesComplete: true });
    expect(m.grossRevenue.value).toBe('30000.00');
    expect(m.availableCash.value).toBe('18000.00');
    expect(m.receivables.value).toBe('12000.00');
  });

  it('Kasadan bankaya 8.000: toplam nakit ve sonuç değişmez', () => {
    const l = new MemoryLedger();
    l.post(openingBalance({ businessId: 'A', date: '2026-11-01', account: KASA, amount: '10000' }));
    const before = computeSummary(totals(l), totals(l), { costsComplete: true, cashSourcesComplete: true });
    l.post(internalTransfer({ businessId: 'A', date: '2026-11-02', from: KASA, to: BANKA, amount: '8000' }));
    const after = computeSummary(totals(l), totals(l), { costsComplete: true, cashSourcesComplete: true });
    expect(after.availableCash.value).toBe(before.availableCash.value);
    expect(after.managementResult.value).toBe(before.managementResult.value);
    expect(l.balance((x) => x.accountKey === 'banka').toFixed(2)).toBe('8000.00');
  });

  it('A → B 20.000 iç fon transferi: zıt değişim, grup net sıfır, gelir yok', () => {
    const l = new MemoryLedger();
    l.post(intercoTransfer({ date: '2026-11-03', fromBusinessId: 'A', toBusinessId: 'B', from: { key: 'bankaA', kind: 'BANK' }, to: { key: 'bankaB', kind: 'BANK' }, amount: '20000' }));
    const cashA = l.balance((x) => x.businessId === 'A' && (x.kind === 'BANK' || x.kind === 'CASH'));
    const cashB = l.balance((x) => x.businessId === 'B' && (x.kind === 'BANK' || x.kind === 'CASH'));
    expect(cashA.toFixed(2)).toBe('-20000.00');
    expect(cashB.toFixed(2)).toBe('20000.00');
    expect(cashA.plus(cashB).toFixed(2)).toBe('0.00');
    expect(l.balance((x) => x.kind === 'REVENUE').toFixed(2)).toBe('0.00');
    // Grup içi cari, iki taraf kapsamdaysa birbirini götürür
    expect(l.balance((x) => x.kind === 'INTERCO').toFixed(2)).toBe('0.00');
  });

  it('Satış var, maliyet verisi yok → kâr kesinleşmez', () => {
    const l = new MemoryLedger();
    l.post(cashSale({ businessId: 'A', date: '2026-11-01', moneyAccount: KASA, amount: '5000' }));
    const m = computeSummary(totals(l), totals(l), { costsComplete: false, cashSourcesComplete: true, missingSources: ['Maliyet (Kasım 2026)'] });
    expect(m.managementResult.status).toBe('provisional');
    expect(m.managementResult.note).toContain('Maliyet');
  });
});

describe('Defter bütünlüğü', () => {
  it('dengesiz kaydı reddeder', () => {
    expect(() => assertBalanced({ type: 'X', date: '2026-01-01', lines: [
      { accountKey: 'kasa', kind: 'CASH', businessId: 'A', amount: '100.00' },
      { accountKey: 'REVENUE', kind: 'REVENUE', businessId: 'A', amount: '-99.99' },
    ] })).toThrow(/dengesiz/);
  });
  it('işletmeler arası satırları işletme bazında dengeler', () => {
    expect(() => assertBalanced({ type: 'X', date: '2026-01-01', lines: [
      { accountKey: 'kasa', kind: 'CASH', businessId: 'A', amount: '100.00' },
      { accountKey: 'REVENUE', kind: 'REVENUE', businessId: 'B', amount: '-100.00' },
    ] })).toThrow(/dengesiz/);
  });
  it('ters kayıt etkiyi sıfırlar', () => {
    const l = new MemoryLedger();
    const j = cashSale({ businessId: 'A', date: '2026-11-01', moneyAccount: KASA, amount: '123.45' });
    l.post(j);
    l.post(reversal(j, '2026-11-02'));
    expect(l.balance(() => true).toFixed(2)).toBe('0.00');
    expect(l.balance((x) => x.kind === 'REVENUE').toFixed(2)).toBe('0.00');
  });
  it('kesin ondalık aritmetik (0.1 + 0.2)', () => {
    expect(sum(['0.10', '0.20']).toFixed(2)).toBe('0.30');
    expect(sum(Array(1000).fill('0.01')).toFixed(2)).toBe('10.00');
  });
  it('komisyon bir kez tanınır, banka girişi brütü aşamaz', () => {
    const j = posSettlement({ businessId: 'A', date: '2026-11-02', posKey: 'pos', bankKey: 'banka', gross: '100', net: '100' });
    expect(j.lines.filter((x) => x.kind === 'OPEX')).toHaveLength(0);
    expect(() => posSettlement({ businessId: 'A', date: '2026-11-02', posKey: 'pos', bankKey: 'banka', gross: '100', net: '101' })).toThrow();
  });
});
