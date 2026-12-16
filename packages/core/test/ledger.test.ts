import { describe, expect, it } from "vitest";

describe('açılıştaki açık borç / alacak', () => {
  it('dengeli, gelir/gider üretmez, cari satırı taşır', async () => {
    const { openingOpenItem, assertBalanced } = await import('../src/ledger');
    const p = openingOpenItem({ businessId: 'b', date: '2027-01-01', side: 'PAYABLE', counterpartyId: 'c', amount: '12.500,00'.replace(/\./g, '').replace(',', '.') });
    expect(() => assertBalanced(p)).not.toThrow();
    expect(p.type).toBe('OPENING_PAYABLE');
    expect(p.lines.find((l) => l.kind === 'PAYABLE')).toMatchObject({ amount: '-12500.00', counterpartyId: 'c' });
    expect(p.lines.some((l) => ['REVENUE', 'OPEX', 'COGS'].includes(l.kind))).toBe(false);
    const r = openingOpenItem({ businessId: 'b', date: '2027-01-01', side: 'RECEIVABLE', counterpartyId: 'c', amount: '300' });
    expect(r.lines.find((l) => l.kind === 'RECEIVABLE')!.amount).toBe('300.00');
  });
});
