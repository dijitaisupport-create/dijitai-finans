import { describe, expect, it } from 'vitest';
import { parseSimNfc, planDeliveryReceipt } from '../src/shipment';

const st = [
  { lineId: 's', name: 'Süt 1 L', expected: '30', accepted: '0' },
  { lineId: 'k', name: 'Kahve 1 kg', expected: '10', accepted: '0' },
];

describe('Paket 09.30 sevkiyat teslim alma', () => {
  it('eksiksiz: kalan miktar kabul edilir, fark yok', () => {
    const p = planDeliveryReceipt(st, 'FULL');
    expect(p.lines.map((l) => l.accepted)).toEqual(['30.000', '10.000']);
    expect(p).toMatchObject({ status: 'RECEIVED', hasDiff: false });
  });
  it('eksik + hasarlı + fazla: fazla ve hasarlı stoğa girmez; eksik = kalan − kabul − hasarlı', () => {
    const p = planDeliveryReceipt(st, 'WITH_DIFF', [{ lineId: 's', received: '32' }, { lineId: 'k', received: '8', damaged: '1' }]);
    expect(p.lines[0]).toMatchObject({ accepted: '30.000', excess: '2.000', missing: '0.000' });
    expect(p.lines[1]).toMatchObject({ accepted: '8.000', damaged: '1.000', missing: '1.000' });
    expect(p.diffText).toBe('Süt 1 L: 2 fazla; Kahve 1 kg: 1 eksik, 1 hasarlı');
    expect(p.status).toBe('RECEIVED');
  });
  it('kısmi: kalan açık kalır; ikinci teslimde kalan kabul edilince kapanır; ret yalnız kabul yokken', () => {
    const p1 = planDeliveryReceipt(st, 'PARTIAL', [{ lineId: 's', received: '30' }, { lineId: 'k', received: '4' }]);
    expect(p1).toMatchObject({ status: 'PARTIAL', hasDiff: false });
    const after = [{ ...st[0], accepted: '30' }, { ...st[1], accepted: '4' }];
    const p2 = planDeliveryReceipt(after, 'FULL');
    expect(p2.lines.map((l) => l.accepted)).toEqual(['0.000', '6.000']);
    expect(() => planDeliveryReceipt(after, 'REJECTED')).toThrow(/reddedilemez/);
    expect(planDeliveryReceipt(st, 'REJECTED')).toMatchObject({ status: 'REJECTED' });
  });
  it('geçersiz miktar ve yabancı satır reddedilir', () => {
    expect(() => planDeliveryReceipt(st, 'WITH_DIFF', [{ lineId: 's', received: '-1' }, { lineId: 'k', received: '1' }])).toThrow();
    expect(() => planDeliveryReceipt(st, 'WITH_DIFF', [{ lineId: 'x', received: '1' }])).toThrow(/ait değil/);
    expect(() => planDeliveryReceipt(st, 'WITH_DIFF', [{ lineId: 's', received: '1' }])).toThrow(/Kahve/);
  });
  it('simüle NFC iletisi ayrıştırılır; UID benzeri sabit metin kabul edilmez', () => {
    expect(parseSimNfc('DJN1.abcdefghijklmnop.12.abcdefghijklmnopqrstuvwx')).toMatchObject({ counter: 12 });
    expect(parseSimNfc('04A1B2C3D4E5F6')).toBeNull();
  });
});

import { contrastRatio, logoImageType, suggestTextColor } from '../src/pass-card';
describe('Dijitai Pass kart görünümü', () => {
  it('logo türünü baytlardan belirler, SVG reddedilir', () => {
    expect(logoImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(logoImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(logoImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
  });
  it('kontrast ve okunur yazı rengi', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
    expect(suggestTextColor('#7A1F2B')).toBe('#FFFFFF');
    expect(suggestTextColor('#F5D76E')).toBe('#111827');
  });
});
