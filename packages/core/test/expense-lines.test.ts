import { describe, expect, it } from 'vitest';
import { buildExpenseLines, checkExpenseLines, expenseSplit, extractSubscriberNo, splitByCategory, suggestExpenseCard, assertBalanced } from '../src';

const cats = [
  { id: 'tem', name: 'Temizlik malzemesi' },
  { id: 'mut', name: 'Mutfak malzemesi' },
  { id: 'amb', name: 'Ambalaj ve sarf' },
  { id: 'ele', name: 'Elektrik' },
];

describe('Paket 09.7 — çok kategorili masraf (sentetik)', () => {
  const lines = [
    { name: 'DETERJAN 5 LT', quantity: '2', unitPrice: '250.00', total: '500.00', vatRate: 20, checked: true },
    { name: 'SUT 1 LT', quantity: '10', unitPrice: '30.00', total: '300.00', vatRate: 1, checked: true },
    { name: 'KARTON BARDAK', quantity: '3', unitPrice: '150.00', total: '450.00', vatRate: 20, checked: true },
  ];

  it('500 temizlik + 300 mutfak + 450 ambalaj: satırlar başlık önerisi alır, toplam 1.250 tutar', () => {
    const r = buildExpenseLines(lines, cats);
    expect(r.map((l) => [l.categoryId, l.unit])).toEqual([['tem', 'lt'], ['mut', 'lt'], ['amb', 'adet']]);
    expect(checkExpenseLines(r, '1250.00')).toMatchObject({ ok: true, sum: '1250.00' });
    expect(checkExpenseLines(r, '1300.00')).toMatchObject({ ok: false, diff: '50.00' });
    expect(splitByCategory(r, '1250.00')).toEqual([{ categoryId: 'tem', amount: '500.00' }, { categoryId: 'amb', amount: '450.00' }, { categoryId: 'mut', amount: '300.00' }]);
  });

  it('defter: kasa bir kez 1.250 düşer, gider üç başlığa ayrı yazılır, kayıt dengeli', () => {
    const d = expenseSplit({ businessId: 'b', branchId: 's', date: '2026-12-17', moneyAccount: { key: 'kasa', kind: 'CASH' }, parts: [{ category: 'Temizlik malzemesi', amount: '500' }, { category: 'Mutfak malzemesi', amount: '300' }, { category: 'Ambalaj ve sarf', amount: '450' }] });
    const cash = d.lines.filter((l) => l.accountKey === 'kasa');
    expect(cash).toHaveLength(1);
    expect(cash[0].amount).toBe('-1250.00');
    expect(d.lines.filter((l) => l.kind === 'OPEX').map((l) => [l.category, l.amount])).toEqual([['Temizlik malzemesi', '500.00'], ['Mutfak malzemesi', '300.00'], ['Ambalaj ve sarf', '450.00']]);
    expect(d.lines.reduce((s, l) => s + Number(l.amount), 0)).toBe(0);
    expect(() => assertBalanced(d)).not.toThrow();
  });

  it('önceki onaylanmış satır adı başlığı belirler; stok kalemi yalnız ad birebir eşleşirse önerilir', () => {
    const r = buildExpenseLines(lines, cats, { history: [{ name: 'karton bardak', categoryId: 'mut' }], stockItems: [{ id: 'st1', name: 'Süt 1 lt' }] });
    expect(r[2]).toMatchObject({ categoryId: 'mut', categoryReason: 'Bu ürün daha önce bu başlıkla onaylandı' });
    expect(r[1].stockItemId).toBe('st1');
    expect(r[0].stockItemId).toBeNull();
  });
});

describe('Paket 09.7 — masraf kartı önerisi', () => {
  const base = { businessId: 'A', branchId: 'H', pendingThisPeriod: false, previousMatches: 0 };
  const cards = [
    { ...base, id: 'c1', name: 'Elektrik — Haliç', categoryId: 'ele', contractNo: '4001234567', counterpartyName: 'Örnek Elektrik Dağıtım A.Ş.', counterpartyTaxId: '1234567890', pendingThisPeriod: true },
    { ...base, id: 'c2', name: 'Elektrik — Maçka', branchId: 'M', categoryId: 'ele', contractNo: '4009999999', counterpartyName: 'Örnek Elektrik Dağıtım A.Ş.', counterpartyTaxId: '1234567890' },
    { ...base, id: 'c3', name: 'İnternet', categoryId: 'x', contractNo: null, counterpartyName: 'Örnek İletişim', counterpartyTaxId: '5555555555' },
  ];
  const text = 'ORNEK ELEKTRIK DAGITIM A.S.\nVKN 1234567890\nABONE NO: 4001234567\nODENECEK TUTAR 2.345,60';

  it('abone no + VKN + şube ile doğru şubenin kartı; bu ay bekleyen kayıt işaretli', () => {
    expect(extractSubscriberNo(text)).toBe('4001234567');
    const s = suggestExpenseCard({ text, vendorName: 'ORNEK ELEKTRIK DAGITIM A.S.', taxId: '1234567890', businessId: 'A', branchId: 'H' }, cards);
    expect(s).toMatchObject({ cardId: 'c1', pending: true });
    expect(s!.reasons.join(' ')).toMatch(/Abone/);
  });

  it('başka işletmenin veya başka şubenin kartı önerilmez; zayıf benzerlikte öneri yok', () => {
    expect(suggestExpenseCard({ text, vendorName: null, taxId: '1234567890', businessId: 'B', branchId: 'H' }, cards)).toBeNull();
    expect(suggestExpenseCard({ text: 'MARKET', vendorName: 'MARKET', taxId: null, businessId: 'A', branchId: 'H' }, cards)).toBeNull();
  });
});
