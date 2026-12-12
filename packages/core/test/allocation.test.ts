import { describe, expect, it } from 'vitest';
import { allocate } from '../src';

describe('Ortak gider dağıtımı', () => {
  it('kuruş yuvarlamasında toplam korunur', () => {
    const r = allocate('100', [{ key: 'a', weight: 1 }, { key: 'b', weight: 1 }, { key: 'c', weight: 1 }]);
    expect([...r.values()].map((v) => v.toFixed(2)).sort()).toEqual(['33.33', '33.33', '33.34']);
    expect([...r.values()].reduce((s, v) => s + Number(v), 0)).toBeCloseTo(100, 10);
  });
  it('ciro payına göre böler; sıfır ağırlıklı pay almaz', () => {
    const r = allocate('9000', [{ key: 'a', weight: '60000' }, { key: 'b', weight: '30000' }, { key: 'c', weight: 0 }]);
    expect(r.get('a')!.toFixed(2)).toBe('6000.00');
    expect(r.get('b')!.toFixed(2)).toBe('3000.00');
    expect(r.get('c')!.toFixed(2)).toBe('0.00');
  });
  it('toplam ağırlık sıfırsa veya negatif ağırlık varsa hata verir', () => {
    expect(() => allocate('10', [{ key: 'a', weight: 0 }])).toThrow();
    expect(() => allocate('10', [{ key: 'a', weight: -1 }, { key: 'b', weight: 2 }])).toThrow();
  });
});
