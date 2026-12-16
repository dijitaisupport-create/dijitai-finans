import { describe, expect, it } from 'vitest';
import { compareSales, dayEndTotals, expectedAtCount, validateDayEnd } from '../src/branch-dayend';

const T = ['t1', 't2', 't3'];

describe('Şube gün sonu bildirimi', () => {
  it('nakit 25.000 + üç POS 32.500 + 18.750 + 12.000 = 63.250; toplam satış 88.250', () => {
    const input = { cashSales: '25000', pos: [{ terminalId: 't1', amount: '32500' }, { terminalId: 't2', amount: '18750' }, { terminalId: 't3', amount: '12000' }], other: [] };
    expect(validateDayEnd(input, T)).toEqual([]);
    expect(dayEndTotals(input)).toMatchObject({ cash: '25000.00', pos: '63250.00', other: '0.00', total: '88250.00' });
  });

  it('boş ile sıfır ayrıdır: nakit boşsa ve cihaz yanıtsızsa gönderilmez; "işlem yok" ve 0 kabul', () => {
    const p = validateDayEnd({ cashSales: null, pos: [{ terminalId: 't1', amount: null }], other: [] }, ['t1', 't2']);
    expect(p.map((x) => x.field)).toEqual(['cashSales', 'pos.0', 'terminal.t2']);
    expect(validateDayEnd({ cashSales: '0', pos: [{ terminalId: 't1', amount: '0' }, { terminalId: 't2', amount: null, noActivity: true }], other: [] }, ['t1', 't2'])).toEqual([]);
    expect(validateDayEnd({ cashSales: '0', pos: [{ terminalId: 't1', amount: '10', noActivity: true }], other: [] }, ['t1'])[0].message).toMatch(/tutar yazılmaz/);
  });

  it('aynı cihazın iki kapanışı ayrı referansla toplanır; aynı referans reddedilir; tanımsız cihaz reddedilir', () => {
    const ok = { cashSales: '0', pos: [{ terminalId: 't1', amount: '100', closeRef: 'B1' }, { terminalId: 't1', amount: '50', closeRef: 'B2' }], other: [] };
    expect(validateDayEnd(ok, ['t1'])).toEqual([]);
    expect(dayEndTotals(ok).byTerminal).toEqual([{ terminalId: 't1', amount: '150.00', closes: 2, noActivity: false }]);
    expect(validateDayEnd({ cashSales: '0', pos: [{ terminalId: 't1', amount: '100' }, { terminalId: 't1', amount: '50' }], other: [] }, ['t1'])[0].message).toMatch(/ayrı rapor/);
    expect(validateDayEnd({ cashSales: '0', pos: [{ terminalId: 'x', amount: '1' }], other: [] }, [])[0].message).toMatch(/tanımlı değil/);
  });

  it('POS toplamına dahil online satış ikinci kez eklenmez; yemek kartı eklenir', () => {
    const t = dayEndTotals({ cashSales: '1000', pos: [{ terminalId: 't1', amount: '2000' }], other: [{ channel: 'ONLINE', amount: '500', includedInPos: true }, { channel: 'MEAL_CARD', amount: '300' }] });
    expect(t).toMatchObject({ pos: '2000.00', other: '300.00', total: '3300.00', onlineInPos: '500.00' });
    expect(validateDayEnd({ cashSales: '0', pos: [], other: [{ channel: 'MEAL_CARD', amount: '1', includedInPos: true }] }, [])[0].message).toMatch(/Yalnız online/);
  });

  it('sayım anında beklenen: teslim sayımdan önceyse 7.500, sonraysa 27.500; sıfır teslim', () => {
    // Açılış 5.000 + nakit satış 25.000 − nakit masraf 2.500 − teslim 20.000 = 7.500 (POS kasayı değiştirmez)
    expect(expectedAtCount('7500', [])).toBe('7500.00');
    expect(expectedAtCount('7500', [{ direction: 'OUT', amount: '20000' }])).toBe('27500.00');
    expect(expectedAtCount('27500', [])).toBe('27500.00');
  });

  it('kaynak karşılaştırması', () => {
    expect(compareSales('88250', null)).toEqual({ status: 'NO_SOURCE', difference: null });
    expect(compareSales('88250', '88250.00')).toEqual({ status: 'MATCH', difference: '0.00' });
    expect(compareSales('88250', '88000')).toEqual({ status: 'DIFFERENT', difference: '-250.00' });
  });
});
