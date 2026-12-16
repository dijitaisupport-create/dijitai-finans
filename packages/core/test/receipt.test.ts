import { describe, expect, it } from 'vitest';
import { matchReceiptsToInvoice } from '../src/receipt';

const rl = (receiptId: string, date: string, name: string, unit: string, open: string, unitPrice: string | null = null) => ({ receiptId, receiptDate: date, lineId: `${receiptId}-${name}`, name, unit, open, unitPrice });

describe('irsaliye ↔ fatura eşleştirmesi', () => {
  it('çoklu irsaliye tek faturada; birim dönüşümü (kg ↔ gr); eski irsaliyeden başlayarak dağıtım', () => {
    const r = matchReceiptsToInvoice({
      invoiceLines: [{ name: 'Kahve çekirdeği', unit: 'KGM', quantity: '15', unitPrice: '400' }],
      receiptLines: [rl('A', '2026-11-01', 'Kahve çekirdeği', 'KGM', '10', '400'), rl('B', '2026-11-05', 'Kahve Çekirdeği', 'GRM', '5000', '0.4')],
      unitPricePct: 15,
    });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ status: 'MATCH', received: '15.000', invoiced: '15.000', priceAlert: false });
    expect(r.rows[0].allocations).toEqual([{ receiptId: 'A', lineId: 'A-Kahve çekirdeği', quantity: '10.000' }, { receiptId: 'B', lineId: 'B-Kahve Çekirdeği', quantity: '5000.000' }]);
  });
  it('kısmi faturalama, fazla faturalama, irsaliyesiz kalem ve faturalanmamış kalem ayrılır', () => {
    const r = matchReceiptsToInvoice({
      invoiceLines: [
        { name: 'Süt', unit: 'LTR', quantity: '40', unitPrice: '30' },
        { name: 'Şeker', unit: 'KGM', quantity: '12', unitPrice: '50' },
        { name: 'Peçete', unit: 'C62', quantity: '100', unitPrice: '2' },
      ],
      receiptLines: [rl('A', '2026-11-01', 'Süt', 'LTR', '50', '30'), rl('A', '2026-11-01', 'Şeker', 'KGM', '10', '50'), rl('A', '2026-11-01', 'Bardak', 'C62', '500', '1')],
      unitPricePct: 15,
    });
    const by = (n: string) => r.rows.find((x) => x.name === n)!;
    expect(by('Süt')).toMatchObject({ status: 'PARTIAL', quantityDifference: '-10.000' });
    expect(by('Şeker')).toMatchObject({ status: 'OVER', quantityDifference: '2.000' });
    expect(by('Peçete').status).toBe('NO_RECEIPT');
    expect(by('Bardak').status).toBe('NOT_INVOICED');
    expect(r.summary).toMatchObject({ partial: 1, over: 1, noReceipt: 1, notInvoiced: 1 });
  });
  it('fiyat artışı eşiği aşarsa işaretlenir; irsaliyede fiyat yoksa uyarı yok', () => {
    const up = matchReceiptsToInvoice({ invoiceLines: [{ name: 'Un', unit: 'KGM', quantity: '10', unitPrice: '24' }], receiptLines: [rl('A', '2026-11-01', 'Un', 'KGM', '10', '20')], unitPricePct: 15 });
    expect(up.rows[0]).toMatchObject({ status: 'MATCH', priceChangePct: '20.0', priceAlert: true });
    const none = matchReceiptsToInvoice({ invoiceLines: [{ name: 'Un', unit: 'KGM', quantity: '10', unitPrice: '24' }], receiptLines: [rl('A', '2026-11-01', 'Un', 'KGM', '10', null)], unitPricePct: 15 });
    expect(none.rows[0]).toMatchObject({ priceChangePct: null, priceAlert: false });
  });
  it('faturada miktar yoksa dağıtım yapılmaz ve uyarı verilir', () => {
    const r = matchReceiptsToInvoice({ invoiceLines: [{ name: 'Un', unit: null, quantity: null, unitPrice: null }], receiptLines: [rl('A', '2026-11-01', 'Un', null as unknown as string, '10')], unitPricePct: 15 });
    expect(r.rows[0]).toMatchObject({ status: 'NO_QUANTITY', allocations: [] });
  });
});

describe('Türkçe birimler', () => {
  it('elle yazılan birim e-Fatura birim koduyla aynı temel birime düşer', async () => {
    const { baseUnitOf } = await import('../src/ubl');
    expect(baseUnitOf('adet').base).toBe(baseUnitOf('C62').base);
    expect(baseUnitOf('Kg').base).toBe('KGM');
    expect(baseUnitOf('gr').factor).toBe(0.001);
    expect(baseUnitOf('litre').base).toBe('LTR');
    expect(baseUnitOf('Litre').base).toBe('LTR');
    expect(baseUnitOf('koli').base).toBe('KOLI');
  });
});
