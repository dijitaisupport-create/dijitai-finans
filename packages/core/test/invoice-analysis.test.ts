import { describe, expect, it } from 'vitest';
import { analyzeInvoice, baseUnitOf, type InvoiceForAnalysis } from '../src/ubl';

const inv = (id: string, date: string, lines: [string, string, string, string][], o: Partial<InvoiceForAnalysis> = {}): InvoiceForAnalysis => {
  const ls = lines.map(([name, quantity, unit, amount]) => ({ name, quantity, unit, amount, unitPrice: null }));
  const total = ls.reduce((s, l) => s + Number(l.amount), 0).toFixed(2);
  return { id, number: id, date, currency: 'TRY', businessId: 'A', supplierKey: 'S1', supplierName: 'Tedarikçi 1', total, lines: ls, ...o };
};

describe('akıllı fatura analizi', () => {
  it('birim dönüşümü: gram ve kilogram aynı ürün', () => {
    expect(baseUnitOf('GRM')).toEqual({ base: 'KGM', factor: 0.001, label: 'kg' });
    const pool = [inv('p1', '2026-10-01', [['Kahve', '10', 'KGM', '1000']])];
    const cur = inv('c', '2026-11-01', [['Kahve', '10000', 'GRM', '1000']]);
    const a = analyzeInvoice(cur, [...pool, cur]);
    expect(a.lines[0].changePct).toBe('0.0');
    expect(a.alert).toBe(false);
  });

  it('son üç faturanın medyanı esas alınır, fiyat artışı uyarı ve parasal etki üretir', () => {
    const pool = [
      inv('p0', '2026-06-01', [['Süt', '100', 'LTR', '9000']]), // 90 — 4. eski, kullanılmaz
      inv('p1', '2026-08-01', [['Süt', '100', 'LTR', '2000']]), // 20
      inv('p2', '2026-09-01', [['Süt', '100', 'LTR', '2200']]), // 22
      inv('p3', '2026-10-01', [['Süt', '100', 'LTR', '2100']]), // 21
    ];
    const cur = inv('c', '2026-11-01', [['Süt', '100', 'LTR', '2625']]); // 26.25 → medyan 21'e göre %25
    const a = analyzeInvoice(cur, [...pool, cur]);
    const l = a.lines[0];
    expect(l.baseline?.price).toBe('21.0000');
    expect(l.baseline?.invoices.map((i) => i.id)).toEqual(['p3', 'p2', 'p1']);
    expect(l.changePct).toBe('25.0');
    expect(l.priceEffect).toBe('525.00');
    expect(l.quantityEffect).toBe('0.00');
    expect(l.status).toBe('ALERT');
    expect(a.total.driver).toBe('PRICE');
    expect(a.alert).toBe(true);
  });

  it('miktar artışı fiyat uyarısı değildir', () => {
    const pool = [inv('p1', '2026-09-01', [['Un', '10', 'KGM', '200']]), inv('p2', '2026-10-01', [['Un', '10', 'KGM', '200']])];
    const cur = inv('c', '2026-11-01', [['Un', '30', 'KGM', '600']]);
    const a = analyzeInvoice(cur, [...pool, cur]);
    expect(a.lines[0].status).toBe('OK');
    expect(a.total.changePct).toBe('200.0');
    expect(a.total.driver).toBe('QUANTITY');
    expect(a.lines[0].quantityEffect).toBe('400.00');
    expect(a.alert).toBe(false);
    expect(a.reasons[0]).toContain('miktardan');
  });

  it('iskonto etkin birim fiyata yansır; eşikler ayarlanabilir; küçük etki uyarı üretmez', () => {
    const pool = [inv('p1', '2026-10-01', [['Bardak', '100', 'C62', '100']])];
    const cur = inv('c', '2026-11-01', [['Bardak', '100', 'C62', '110']]); // %10, etki 10 TL
    expect(analyzeInvoice(cur, [...pool, cur]).alert).toBe(false);
    const strict = analyzeInvoice(cur, [...pool, cur], { unitPricePct: 5, totalPct: 5, estimatePct: 20, minEffect: 100 });
    expect(strict.lines[0].status).toBe('OK');
    expect(strict.lines[0].note).toContain('100 TL');
    const strict2 = analyzeInvoice(cur, [...pool, cur], { unitPricePct: 5, totalPct: 5, estimatePct: 20, minEffect: 5 });
    expect(strict2.alert).toBe(true);
  });

  it('geçmiş yoksa veya veri eksikse uyarı yok; farklı para birimi karşılaştırılmaz', () => {
    const cur = inv('c', '2026-11-01', [['Çay', '10', 'KGM', '5000']]);
    const usd = inv('u', '2026-10-01', [['Çay', '10', 'KGM', '100']], { currency: 'USD' });
    const a = analyzeInvoice(cur, [usd, cur]);
    expect(a.insufficient).toBe(true);
    expect(a.alert).toBe(false);
    expect(a.lines[0].status).toBe('NO_HISTORY');
    const noQty = { ...cur, lines: [{ name: 'Hizmet', quantity: '', unit: null, amount: '100', unitPrice: null }] };
    expect(analyzeInvoice(noQty, [noQty]).lines[0].status).toBe('INSUFFICIENT');
  });

  it('geçen yıl aynı dönem ve diğer tedarikçiler', () => {
    const ly = inv('ly', '2025-11-05', [['Şeker', '10', 'KGM', '300']]);
    const other = inv('o', '2026-10-15', [['Şeker', '10', 'KGM', '380']], { supplierKey: 'S2', supplierName: 'Tedarikçi 2' });
    const cur = inv('c', '2026-11-01', [['Şeker', '10', 'KGM', '400']]);
    const a = analyzeInvoice(cur, [ly, other, cur]);
    expect(a.lines[0].lastYear).toMatchObject({ number: 'ly', price: '30.0000' });
    expect(a.lines[0].lastYear?.changePct).toBe('33.3');
    expect(a.lines[0].others).toEqual([{ supplier: 'Tedarikçi 2', price: '38.0000', date: '2026-10-15' }]);
  });

  it('başka işletmenin geçmişi yalnız aynı işletmede yoksa kullanılır ve işaretlenir', () => {
    const b = inv('b', '2026-10-01', [['Su', '10', 'C62', '100']], { businessId: 'B' });
    const cur = inv('c', '2026-11-01', [['Su', '10', 'C62', '100']]);
    expect(analyzeInvoice(cur, [b, cur]).lines[0].baseline?.otherBusiness).toBe(true);
    const a = inv('a', '2026-10-02', [['Su', '10', 'C62', '120']]);
    const r = analyzeInvoice(cur, [b, a, cur]);
    expect(r.lines[0].baseline?.otherBusiness).toBe(false);
    expect(r.lines[0].baseline?.price).toBe('12.0000');
  });
});
