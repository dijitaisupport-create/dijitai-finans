import { describe, expect, it } from 'vitest';
import { forecastCash, openQueue } from '../src';

describe('Nakit tahmini', () => {
  it('kesin ve tahmini hareketleri ayırır, vadesi geçenleri projeksiyona katmaz, en düşük noktayı bulur', () => {
    const r = forecastCash({
      today: '2026-12-12',
      opening: '10000',
      horizons: [7, 30],
      items: [
        { date: '2026-12-10', amount: '500', certainty: 'FIRM', source: 'RECEIVABLE' }, // vadesi geçmiş, sayılmaz
        { date: '2026-12-13', amount: '-12000', certainty: 'FIRM', source: 'PAYABLE' },
        { date: '2026-12-15', amount: '30000', certainty: 'ESTIMATED', source: 'RENT' },
        { date: '2026-12-25', amount: '-4000', certainty: 'ESTIMATED', source: 'EXPENSE_CARD' },
        { date: '2027-02-01', amount: '-99999', certainty: 'FIRM', source: 'PAYABLE' }, // ufuk dışı
      ],
    });
    expect(r.opening).toBe('10000.00');
    expect(r.overdue).toEqual({ in: '500.00', out: '0.00', count: 1 });
    const [w, m] = r.horizons;
    expect(w).toMatchObject({ firmOut: '12000.00', estimatedIn: '30000.00', estimatedOut: '0.00', closingFirm: '-2000.00', closingWithEstimates: '28000.00' });
    expect(w.lowest).toEqual({ date: '2026-12-13', amount: '-2000.00' });
    expect(m).toMatchObject({ closingFirm: '-2000.00', closingWithEstimates: '24000.00' });
    expect(r.weeks.at(-1)!.closing).toBe('24000.00');
  });

  it('FIFO açık kalemleri kısmi ödemeyle kalan tutar ve vadesiyle döner', () => {
    const q = openQueue([
      { date: '2026-11-01', dueDate: '2026-11-30', amount: '1000' },
      { date: '2026-11-05', dueDate: '2026-12-20', amount: '2000' },
      { date: '2026-11-10', amount: '-1500' },
    ], '2026-12-12');
    expect(q.items.map((i) => [i.due, i.rest.toFixed(2)])).toEqual([['2026-12-20', '1500.00']]);
    expect(q.advance.toFixed(2)).toBe('0.00');
  });
});

import { assertBalanced, employeeAdvance, salaryPaid } from '../src';
describe('Personel avansı ve kesinti', () => {
  const acc = { key: 'kasa', kind: 'CASH' as const };
  it('avans gider değildir; maaşta kesinti gideri değiştirmez, ödenen nakdi azaltır', () => {
    const adv = employeeAdvance({ businessId: 'A', date: '2026-12-05', moneyAccount: acc, amount: '5000' });
    assertBalanced(adv);
    expect(adv.lines.find((l) => l.kind === 'OPEX')).toBeUndefined();
    const sal = salaryPaid({ businessId: 'A', date: '2026-12-31', moneyAccount: acc, gross: '30000', deduction: '5000', category: 'Personel maaşı' });
    assertBalanced(sal);
    expect(sal.lines.find((l) => l.kind === 'OPEX')!.amount).toBe('30000.00');
    expect(sal.lines.find((l) => l.kind === 'CASH')!.amount).toBe('-25000.00');
    expect(sal.lines.find((l) => l.kind === 'ADVANCE')!.amount).toBe('-5000.00');
    expect(() => salaryPaid({ businessId: 'A', date: '2026-12-31', moneyAccount: acc, gross: '1000', deduction: '1500', category: 'x' })).toThrow();
    const full = salaryPaid({ businessId: 'A', date: '2026-12-31', moneyAccount: acc, gross: '1000', deduction: '1000', category: 'x' });
    assertBalanced(full);
    expect(full.lines.some((l) => l.kind === 'CASH')).toBe(false);
  });
  it('maaş resmi (banka) ve elden (kasa) olarak bölünür; gider brüt tutar kalır', () => {
    const bank = { key: 'banka', kind: 'BANK' as const };
    const sal = salaryPaid({ businessId: 'A', date: '2026-12-31', moneyAccount: bank, gross: '40000', deduction: '2000', category: 'Personel maaşı', cash: { moneyAccount: acc, amount: '10000' } });
    assertBalanced(sal);
    expect(sal.lines.find((l) => l.kind === 'OPEX')!.amount).toBe('40000.00');
    expect(sal.lines.find((l) => l.kind === 'BANK')).toMatchObject({ amount: '-28000.00', category: 'Resmi maaş ödemesi' });
    expect(sal.lines.find((l) => l.kind === 'CASH')).toMatchObject({ amount: '-10000.00', category: 'Elden maaş ödemesi' });
    const allCash = salaryPaid({ businessId: 'A', date: '2026-12-31', moneyAccount: bank, gross: '5000', category: 'x', cash: { moneyAccount: acc, amount: '5000' } });
    expect(allCash.lines.some((l) => l.kind === 'BANK')).toBe(false);
    expect(() => salaryPaid({ businessId: 'A', date: '2026-12-31', moneyAccount: bank, gross: '5000', deduction: '1000', category: 'x', cash: { moneyAccount: acc, amount: '4500' } })).toThrow();
  });
});

import { loanDisbursement, loanInstallmentPaid } from '../src';
describe('Kredi', () => {
  const acc = { key: 'banka', kind: 'BANK' as const };
  it('kredi kullanımı gelir değildir; taksitte yalnız faiz gider olur', () => {
    const d = loanDisbursement({ businessId: 'A', date: '2026-12-01', moneyAccount: acc, amount: '100000' });
    assertBalanced(d);
    expect(d.lines.some((l) => l.kind === 'REVENUE')).toBe(false);
    const t = loanInstallmentPaid({ businessId: 'A', date: '2027-01-01', moneyAccount: acc, principal: '8000', interest: '2500' });
    assertBalanced(t);
    expect(t.lines.find((l) => l.kind === 'OPEX')).toMatchObject({ amount: '2500.00', category: 'Kredi faizi' });
    expect(t.lines.find((l) => l.kind === 'LOAN')!.amount).toBe('8000.00');
    expect(t.lines.find((l) => l.kind === 'BANK')!.amount).toBe('-10500.00');
  });
});
