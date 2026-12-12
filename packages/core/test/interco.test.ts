import { describe, expect, it } from 'vitest';
import { assertBalanced, intercoTransferLeg, money } from '../src';

describe('intercoTransferLeg', () => {
  it('gönderen ve alan bacakları kendi içinde dengeli, birlikte grup içi cari sıfırlanır, gelir yok', () => {
    const out = intercoTransferLeg({ date: '2026-11-03', businessId: 'A', counterpartyBusinessId: 'B', account: { key: 'bankA', kind: 'BANK' }, signed: '-20000' });
    const inn = intercoTransferLeg({ date: '2026-11-04', businessId: 'B', counterpartyBusinessId: 'A', account: { key: 'bankB', kind: 'BANK' }, signed: '20000' });
    assertBalanced(out);
    assertBalanced(inn);
    const ic = [...out.lines, ...inn.lines].filter((l) => l.kind === 'INTERCO').reduce((s, l) => s.plus(l.amount), money(0));
    expect(ic.toFixed(2)).toBe('0.00');
    expect([...out.lines, ...inn.lines].some((l) => l.kind === 'REVENUE' || l.kind === 'OPEX')).toBe(false);
    expect(() => intercoTransferLeg({ date: '2026-11-03', businessId: 'A', counterpartyBusinessId: 'A', account: { key: 'x', kind: 'BANK' }, signed: '5' })).toThrow();
  });
});
