import { describe, expect, it } from 'vitest';
import { monthToDateComparison, fullMonthComparison, percentChange, compare, lastNMonths, monthRange, computeSummary, formatTRY, todayInTz } from '../src';

describe('dönemler', () => {
  it('ayın 1–11. günü, önceki ayın aynı aralığıyla', () => {
    const c = monthToDateComparison('2026-12-11');
    expect(c.current).toEqual({ from: '2026-12-01', to: '2026-12-11' });
    expect(c.previous).toEqual({ from: '2026-11-01', to: '2026-11-11' });
  });
  it('önceki ay daha kısaysa ay sonuna kırpar', () => {
    const c = monthToDateComparison('2026-03-31');
    expect(c.previous).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });
  it('ocak ayı için önceki yılın aralığı', () => {
    expect(monthToDateComparison('2027-01-05').previous).toEqual({ from: '2026-12-01', to: '2026-12-05' });
  });
  it('tam ay karşılaştırması', () => {
    expect(fullMonthComparison('2026-03').previous).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });
  it('12 ay listesi', () => {
    expect(lastNMonths('2026-12', 12)[0]).toBe('2026-01');
    expect(lastNMonths('2026-02', 3)).toEqual(['2025-12', '2026-01', '2026-02']);
  });
  it('geçersiz ay reddedilir', () => {
    expect(() => monthRange('2026-13')).toThrow();
  });
  it('Europe/Istanbul gün sınırı', () => {
    // 2026-12-11 21:30 UTC = 2026-12-12 00:30 İstanbul
    expect(todayInTz('Europe/Istanbul', new Date('2026-12-11T21:30:00Z'))).toBe('2026-12-12');
  });
});

describe('yüzde ve karşılaştırma', () => {
  it('önceki sıfırsa yüzde üretmez', () => {
    expect(percentChange('100', '0')).toBeNull();
    expect(compare('100', '0').percent).toBeNull();
  });
  it('negatif önceki değerde yön doğru', () => {
    expect(percentChange('-50', '-100')).toBe('50.0');
  });
  it('normal artış', () => {
    expect(compare('110', '100')).toEqual({ current: '110.00', previous: '100.00', difference: '10.00', percent: '10.0' });
  });
});

describe('özet metrikleri', () => {
  it('yönetimsel sonuç = net gelir − SMM − faaliyet gideri, iade bir kez düşülür', () => {
    const m = computeSummary(
      { REVENUE: '-1000', CONTRA_REVENUE: '50', COGS: '400', OPEX: '300' },
      { CASH: '200', BANK: '800', POS_PENDING: '100', PAYABLE: '-70', RECEIVABLE: '30' },
      { costsComplete: true, cashSourcesComplete: true },
    );
    expect(m.netRevenue.value).toBe('950.00');
    expect(m.managementResult.value).toBe('250.00');
    expect(m.availableCash.value).toBe('1000.00'); // POS bekleyen dahil değil
    expect(m.payables.value).toBe('70.00');
    expect(m.availableCash.measure).toBe('point_balance');
    expect(m.netRevenue.measure).toBe('period_total');
  });
  it('kapsamda hiç kayıt yoksa göstergeler sıfır değil eksik', () => {
    const m = computeSummary({}, {}, { costsComplete: false, cashSourcesComplete: false, noData: true });
    for (const v of Object.values(m)) {
      expect(v.value).toBeNull();
      expect(v.status).toBe('missing');
    }
    expect(m.availableCash.measure).toBe('point_balance');
  });
  it('tr-TR para biçimi', () => {
    expect(formatTRY('1234567.891').replace(/\s/g, ' ')).toMatch(/1\.234\.567,89/);
  });
});

describe('veri sağlığı eksikleri (Paket 05)', () => {
  it('sonucu etkileyen eksik varsa yönetimsel sonuç geçici, tutar aynı kalır', async () => {
    const { computeSummary } = await import('../src');
    const flows = { REVENUE: '-1000.00', OPEX: '300.00' };
    const ok = computeSummary(flows, {}, { costsComplete: true, cashSourcesComplete: true });
    expect(ok.managementResult).toMatchObject({ value: '700.00', status: 'final' });
    const gap = computeSummary(flows, {}, { costsComplete: true, cashSourcesComplete: true, resultGaps: ['Kafe: 2 bekleyen masraf onayı'] });
    expect(gap.managementResult).toMatchObject({ value: '700.00', status: 'provisional' });
    expect(gap.managementResult.note).toContain('Eksik veri: Kafe: 2 bekleyen masraf onayı');
  });
});
