import { describe, expect, it } from 'vitest';
import { assertBalanced, breakEven, calendarTypeOf, cashCalendar, compareRange, fairCompare, partnerMove, simulateScenario } from '../src';

describe('Ortak hareketleri', () => {
  it('dengeli, gelir/gider satırı yok; dağıtım nakit hareketi üretmez', () => {
    const acc = { key: 'k', kind: 'BANK' as const };
    for (const type of ['PARTNER_CAPITAL', 'PARTNER_DEPOSIT', 'PARTNER_WITHDRAWAL'] as const) {
      const j = partnerMove({ type, businessId: 'b', date: '2026-12-01', amount: '1000', moneyAccount: acc });
      assertBalanced(j);
      expect(j.lines.some((l) => ['REVENUE', 'OPEX', 'COGS', 'CONTRA_REVENUE'].includes(l.kind))).toBe(false);
    }
    const d = partnerMove({ type: 'PROFIT_DISTRIBUTION', businessId: 'b', date: '2026-12-01', amount: '500' });
    assertBalanced(d);
    expect(d.lines.map((l) => l.kind).sort()).toEqual(['EQUITY', 'PARTNER']);
    expect(() => partnerMove({ type: 'PARTNER_CAPITAL', businessId: 'b', date: '2026-12-01', amount: '10' })).toThrow();
    expect(() => partnerMove({ type: 'PARTNER_DEPOSIT', businessId: 'b', date: '2026-12-01', amount: '0', moneyAccount: acc })).toThrow();
  });
});

describe('Başa baş', () => {
  it('katkı payı, başa baş cirosu ve günlük hedef', () => {
    const r = breakEven({ netRevenue: '100000', variableCosts: '40000', fixedCosts: '45000', days: 30, salesDays: 30, costsComplete: true });
    expect(r).toMatchObject({ status: 'final', contribution: '60000.00', contributionRatioPct: '60.0', breakEvenRevenue: '75000.00', marginOfSafety: '25000.00', dailyTarget: '2500.00' });
  });
  it('maliyet eksikse geçici; satış yoksa veya katkı eksiyse hesaplanmaz', () => {
    expect(breakEven({ netRevenue: '100', variableCosts: '0', fixedCosts: '50', days: 30, salesDays: 1, costsComplete: false }).status).toBe('provisional');
    expect(breakEven({ netRevenue: '0', variableCosts: '0', fixedCosts: '50', days: 30, salesDays: 0, costsComplete: true }).breakEvenRevenue).toBeNull();
    expect(breakEven({ netRevenue: '100', variableCosts: '120', fixedCosts: '50', days: 30, salesDays: 3, costsComplete: true }).status).toBe('not_computable');
    // Katkı tam sıfır: hedef yok; sabit gider yok: yanıltıcı sıfır hedef üretilmez
    const zero = breakEven({ netRevenue: '100', variableCosts: '100', fixedCosts: '50', days: 30, salesDays: 3, costsComplete: true });
    expect([zero.status, zero.dailyTarget, zero.monthlyTarget]).toEqual(['not_computable', null, null]);
    const noFixed = breakEven({ netRevenue: '100', variableCosts: '40', fixedCosts: '0', days: 30, salesDays: 3, costsComplete: true });
    expect([noFixed.status, noFixed.dailyTarget, noFixed.contribution]).toEqual(['not_computable', null, '60.00']);
  });
  it('günlük hedef gerçek çalışma gününe göre (satış günü); satış günü yoksa takvim günü', () => {
    const r = breakEven({ netRevenue: '100000', variableCosts: '40000', fixedCosts: '45000', days: 30, salesDays: 25, costsComplete: true });
    expect(r).toMatchObject({ monthlyTarget: '75000.00', dailyTarget: '3000.00', workingDays: 25, workingDaysBasis: 'sales_days' });
  });
});

describe('Senaryo', () => {
  const base = { revenue: '100000', variableCosts: '40000', salaries: '30000', rent: '10000', otherFixed: '5000', openingCash: '50000' };
  it('değişiklik yoksa sonuç tabanla aynı; maaş artışı sonucu düşürür; fiyat artışı değişken gideri değiştirmez', () => {
    const b = simulateScenario(base, { months: 3 });
    expect(b.months[0]).toMatchObject({ revenue: '100000.00', result: '15000.00', closingCash: '65000.00' });
    expect(b.totals.endCash).toBe('95000.00');
    expect(simulateScenario(base, { months: 1, salaryIncreasePct: 10 }).months[0].result).toBe('12000.00');
    const p = simulateScenario(base, { months: 1, priceChangePct: 10 }).months[0];
    expect(p).toMatchObject({ revenue: '110000.00', variableCosts: '40000.00', result: '25000.00' });
    const s = simulateScenario(base, { months: 1, salesChangePct: -20 }).months[0];
    expect(s).toMatchObject({ revenue: '80000.00', variableCosts: '32000.00', result: '3000.00' });
  });
  it('yatırım nakit çıkışıdır, sonuca girmez; yeni şube ve kapanış ilgili aydan itibaren', () => {
    const r = simulateScenario(base, { months: 2, investment: '100000' });
    expect(r.months[0]).toMatchObject({ result: '15000.00', cashFlow: '-85000.00', closingCash: '-35000.00' });
    expect(r.totals).toMatchObject({ lowestCash: '-35000.00', lowestMonth: 1 });
    const nb = simulateScenario(base, { months: 3, newBranch: { revenue: '20000', fixedCosts: '15000', startMonth: 2, investment: '30000' } });
    expect(nb.months[0].revenue).toBe('100000.00');
    expect(nb.months[1].revenue).toBe('120000.00');
    expect(nb.months[1].cashFlow).toBe('-18000.00');
    expect(nb.months[1].result).toBe('12000.00'); // 15000 + 20000 − 8000 değişken − 15000 sabit
    const cb = simulateScenario(base, { months: 2, closeBranch: { revenue: '30000', variableCosts: '12000', fixedCosts: '20000', fromMonth: 2 } });
    expect(cb.months[1].result).toBe('17000.00'); // 15000 − 30000 + 12000 + 20000
  });
});

describe('Finansal takvim', () => {
  it('günlük kapanış, kesin kapanış ve açık günü', () => {
    const days = cashCalendar('1000', [
      { date: '2026-12-17', amount: '-800', certainty: 'FIRM', type: 'SUPPLIER' },
      { date: '2026-12-18', amount: '-500', certainty: 'ESTIMATED', type: 'SALARY' },
      { date: '2026-12-19', amount: '600', certainty: 'ESTIMATED', type: 'POS' },
    ], '2026-12-16', 4);
    expect(days.map((d) => d.closing)).toEqual(['1000.00', '200.00', '-300.00', '300.00']);
    expect(days.map((d) => d.gap)).toEqual([false, false, true, false]);
    expect(days[3].firmClosing).toBe('200.00');
    expect(days[2].byType.SALARY).toBe('-500.00');
  });
  it('tür sınıflandırması', () => {
    expect(calendarTypeOf('PAYABLE', 'SGK işveren primi')).toBe('SGK');
    expect(calendarTypeOf('EXPENSE_CARD', 'Vergi, harç ve aidat')).toBe('TAX');
    expect(calendarTypeOf('PAYABLE', 'Kredi kartı ekstresi')).toBe('CREDIT_CARD');
    expect(calendarTypeOf('PAYABLE', 'Temizlik')).toBe('SUPPLIER');
    expect(calendarTypeOf('RECEIVABLE', 'Kira geliri')).toBe('RENT_INCOME');
    expect(calendarTypeOf('RENT', null)).toBe('RENT_INCOME');
    expect(calendarTypeOf('EXPENSE_CARD', 'İşyeri kirası (ödenen)')).toBe('RENT_EXPENSE');
  });
});

describe('Karşılaştırma aralıkları', () => {
  it('hafta, ay, geçen yıl, son 3 ay, özel', () => {
    expect(compareRange('week', '2026-12-16')).toMatchObject({ from: '2026-12-14', to: '2026-12-16', previousFrom: '2026-12-07', previousTo: '2026-12-09', days: 3 });
    expect(compareRange('month', '2026-03-31')).toMatchObject({ from: '2026-03-01', previousFrom: '2026-02-01', previousTo: '2026-02-28' });
    expect(compareRange('last_year', '2028-02-29')).toMatchObject({ previousFrom: '2027-02-01', previousTo: '2027-02-28' });
    expect(compareRange('last3', '2026-12-16')).toMatchObject({ from: '2026-09-01', to: '2026-11-30', previousFrom: '2026-06-01', previousTo: '2026-08-31' });
    expect(compareRange('custom', '2026-12-16', { from: '2026-12-01', to: '2026-12-10' })).toMatchObject({ previousFrom: '2026-11-21', previousTo: '2026-11-30', days: 10 });
    expect(() => compareRange('custom', '2026-12-16', { from: '2026-12-10', to: '2026-12-01' })).toThrow();
  });
  it('yeni birim ve eksik dönem için yüzde üretilmez; farklı gün sayısında günlük ortalama', () => {
    expect(fairCompare({ value: '1000', activeDays: 5, firstDay: '2026-12-10' }, { value: '0', activeDays: 0 }, { from: '2026-12-01', previousFrom: '2026-11-01', days: 16 })).toMatchObject({ percent: null, comparable: false });
    const r = fairCompare({ value: '1000', activeDays: 10, firstDay: '2026-12-01' }, { value: '1000', activeDays: 20 }, { from: '2026-12-01', previousFrom: '2026-11-01', days: 20 });
    expect(r).toMatchObject({ percent: '0.0', perDayPercent: '100.0', currentPerDay: '100.00' });
    expect(r.notes.join()).toMatch(/Satış günü farklı/);
  });
});
