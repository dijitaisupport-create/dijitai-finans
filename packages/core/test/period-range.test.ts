import { describe, expect, it } from 'vitest';
import { minusYear, rangeComparison } from '../src/period';

describe('serbest tarih aralığı karşılaştırması', () => {
  it('hemen önceki eşit uzunlukta dönem', () => {
    const c = rangeComparison({ from: '2026-12-10', to: '2026-12-16' }, 'previous');
    expect(c.previous).toEqual({ from: '2026-12-03', to: '2026-12-09' });
    expect(c.label).toContain('7 gün');
  });
  it('ay ve yıl sınırını geçer', () => {
    expect(rangeComparison({ from: '2026-01-01', to: '2026-01-31' }, 'previous').previous).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(rangeComparison({ from: '2026-03-01', to: '2026-03-01' }, 'previous').previous).toEqual({ from: '2026-02-28', to: '2026-02-28' });
  });
  it('geçen yıl aynı tarihler, 29 Şubat 28 Şubat olur', () => {
    expect(rangeComparison({ from: '2026-12-01', to: '2026-12-16' }, 'lastYear').previous).toEqual({ from: '2025-12-01', to: '2025-12-16' });
    expect(minusYear('2028-02-29')).toBe('2027-02-28');
  });
  it('ters aralık reddedilir', () => {
    expect(() => rangeComparison({ from: '2026-12-16', to: '2026-12-01' }, 'previous')).toThrow();
  });
});
