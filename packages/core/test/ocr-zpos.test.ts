import { describe, expect, it } from 'vitest';
import { extractReceipt, extractZPos, parseTrAmount, routeDocument, terminalHint } from '../src';

// Sentetik metinler (gerçek belge değildir). Gerçek belgelerle doğruluk ölçülmedi.
const Z = `SENTETIK KAFE LTD STI
Z RAPORU
TARIH 16.12.2026 SAAT 23:41
Z NO: 0187
FIS ADEDI 214
BRUT SATIS 88.600,00
IADE 350,00
NET TOPLAM 88.250,00
KDV %10 8.022,73
KUMULATIF TOPLAM 4.512.300,00`;

const POS = `ORNEK BANKA
UYE ISYERI NO 000123456
TERMINAL NO: PA781234
GUN SONU RAPORU
16/12/2026 23:55:10
BATCH NO 42
SATIS ADEDI 61
TOPLAM SATIS 32.600,00
IPTAL 100,00
NET TUTAR 32.500,00`;

describe('Z ve POS raporu okuma (sentetik)', () => {
  it('Z raporu: tarih, saat, rapor no, brüt, iade, net, adet; kümülatif toplam alınmaz', () => {
    const r = extractZPos(Z);
    expect(r.kind).toBe('Z');
    expect(r.fields.date.value).toBe('2026-12-16');
    expect(r.fields.time.value).toBe('23:41');
    expect(r.fields.reportNo.value).toBe('187');
    expect(r.fields.count.value).toBe(214);
    expect(r.fields.gross.value).toBe('88600.00');
    expect(r.fields.refund.value).toBe('350.00');
    expect(r.fields.net.value).toBe('88250.00');
    expect(r.fields.net.confidence).toBeGreaterThanOrEqual(90);
    expect(r.issues).toEqual([]);
  });

  it('POS gün sonu: terminalin yalnız son 4 hanesi, batch no, net; tam terminal numarası dönmez', () => {
    const r = extractZPos(POS);
    expect(r.kind).toBe('POS');
    expect(r.fields.terminal.value).toBe('1234');
    expect(JSON.stringify(r)).not.toContain('PA781234');
    expect(r.fields.reportNo.value).toBe('42');
    expect(r.fields.time.value).toBe('23:55');
    expect(r.fields.net.value).toBe('32500.00');
    expect(r.fields.count.value).toBe(61);
  });

  it('çelişkili tutarlar düşük güven ve uyarı üretir; net okunamazsa elle giriş istenir', () => {
    const bad = extractZPos(Z.replace('NET TOPLAM 88.250,00', 'NET TOPLAM 80.000,00'));
    expect(bad.fields.net.confidence).toBeLessThan(60);
    expect(bad.issues.join(' ')).toMatch(/tutmuyor/);
    const none = extractZPos('Z RAPORU\nZ NO 1');
    expect(none.fields.net.value).toBeNull();
    expect(none.issues.join(' ')).toMatch(/elle/);
  });

  it('gerçek motorda görülen okuma hataları: "TIADE" iade sayılır, "KDV &20" KDV %20 sayılır', () => {
    expect(extractZPos('Z RAPORU\nBRUT SATIS 1.000,00\nTIADE 100,00\nNET TOPLAM 900,00').fields.refund.value).toBe('100.00');
    const r = extractReceipt('BAKIM HIZMETI 2.000,00\nKDV &20 400,00\nGENEL TOPLAM 2.400,00');
    expect(r.vat.value).toEqual([{ rate: 20, amount: '400.00' }]);
    expect(r.vatTotal).toMatchObject({ value: '400.00', confidence: 55 });
  });

  it('terminal ipucu: eşleşme yalnız öneri; iki cihaz aynı son 4 haneyse belirsiz, hiçbiri atanmaz', () => {
    const r = extractZPos(POS);
    expect(terminalHint(r, [{ id: 'a', last4: '1234' }, { id: 'b', last4: '9999' }])).toEqual({ status: 'MATCH', terminalIds: ['a'] });
    expect(terminalHint(r, [{ id: 'a', last4: '1234' }, { id: 'b', last4: '1234' }]).status).toBe('AMBIGUOUS');
    expect(terminalHint(r, [{ id: 'b', last4: '9999' }]).status).toBe('MISMATCH');
    expect(terminalHint(extractZPos('GUN SONU\nNET TUTAR 10,00'), [{ id: 'a', last4: '1234' }]).status).toBe('UNKNOWN');
  });
});

describe('tutar biçimleri', () => {
  it('1.250,00 ve 1250,00 ve 1.250 aynı tutardır', () => {
    expect(parseTrAmount('1.250,00')).toBe('1250.00');
    expect(parseTrAmount('1250,00')).toBe('1250.00');
    expect(parseTrAmount('1.250')).toBe('1250.00');
    expect(parseTrAmount('1250.50')).toBe('1250.50');
    expect(extractReceipt('TEMIZLIK MALZ 1.250,00\nTOPLAM 1.250,00').total.value).toBe('1250.00');
    expect(extractReceipt('TEMIZLIK MALZ 1250,00\nTOPLAM 1250,00').total.value).toBe('1250.00');
  });

  it('fişte saat okunur (yalnız bilgi)', () => {
    const r = extractReceipt('ORNEK MARKET LTD STI\nTARIH 16.12.2026 SAAT 14:05\nDETERJAN 120,00\nTOPLAM 120,00\nNAKIT 120,00');
    expect(r.time.value).toBe('14:05');
    // Tutar "12.50" saat sayılmaz
    expect(extractReceipt('SU 12.50\nTOPLAM 12.50').time.value).toBeNull();
  });
});

describe('belge yönlendirme', () => {
  it('belge türüne göre hedef iş akışı', () => {
    expect(routeDocument('Z_RAPORU').route).toBe('DAY_END');
    expect(routeDocument('POS_SLIP').route).toBe('PAYMENT_PROOF');
    expect(routeDocument('DEKONT').route).toBe('PAYMENT_PROOF');
    expect(routeDocument('IRSALIYE').route).toBe('DELIVERY');
    expect(routeDocument('DIGER').route).toBe('REVIEW');
    expect(routeDocument(null).route).toBe('REVIEW');
  });

  it('fatura: hizmet → masraf taslağı, malzeme → satın alma/mal kabulü, ayırt edilemezse inceleme', () => {
    const svc = extractReceipt('TEMIZLIK HIZMETI 1.250,00\nTOPLAM 1.250,00');
    expect(routeDocument('FATURA', svc, 'TEMIZLIK HIZMETI').route).toBe('EXPENSE_DRAFT');
    const mat = extractReceipt('KAHVE 5 KG 2.000,00\nTOPLAM 2.000,00');
    expect(routeDocument('FATURA', mat, 'KAHVE 5 KG').route).toBe('PURCHASE_MATCH');
    expect(routeDocument('FATURA', null, 'MUHTELIF').route).toBe('REVIEW');
  });

  it('çoklu KDV, iskonto, iade ve bölünmüş ödeme incelemeye işaretlenir', () => {
    const text = 'MARKET LTD\nSU %1 10,00\nDETERJAN %20 100,00\nINDIRIM 5,00\nKDV %1 0,10\nKDV %20 16,67\nTOPKDV 16,77\nTOPLAM 105,00\nNAKIT 50,00\nKREDI KARTI 55,00';
    const r = routeDocument('FIS', extractReceipt(text), text);
    expect(r.route).toBe('EXPENSE_DRAFT');
    expect(r.review).toEqual(expect.arrayContaining(['Birden fazla KDV oranı var', 'İskonto/indirim var', 'Birden fazla ödeme yöntemi (bölünmüş ödeme)']));
    const ret = 'MARKET\nIADE 20,00\nTOPLAM 20,00';
    expect(routeDocument('FIS', extractReceipt(ret), ret).review).toContain('İade veya iptal satırı var');
    const plain = 'MARKET\nDETERJAN 120,00\nTOPLAM 120,00\nNAKIT 120,00';
    expect(routeDocument('FIS', extractReceipt(plain), plain).review).toEqual([]);
  });
});

describe('Paket 09.6 — Z raporu ödeme dağılımı ve POS cihaz eşleşmesi (sentetik)', () => {
  const Z2 = `SENTETIK KAFE HALIC
Z RAPORU
TARIH 16.12.2026 SAAT 23:41
Z NO: 0188
FIS ADEDI 120
TOPLAM SATIS 88.600,00
IADE 350,00
INDIRIM 120,00
NET TOPLAM 88.250,00
NAKIT 25.000,00
KREDI KARTI 59.250,00
YEMEK KARTI 4.000,00
KDV %10 6.500,00
KDV %20 2.150,00
KUMULATIF NAKIT 1.200.000,00`;

  it('Z raporu nakit satış toplamı, kart, yemek kartı, indirim, KDV dağılımı ve işletme okunur', () => {
    const r = extractZPos(Z2);
    expect(r.kind).toBe('Z');
    expect(r.fields.business.value).toBe('SENTETIK KAFE HALIC');
    expect(r.fields.cash.value).toBe('25000.00');
    expect(r.fields.card.value).toBe('59250.00');
    expect(r.fields.mealCard.value).toBe('4000.00');
    expect(r.fields.discount.value).toBe('120.00');
    expect(r.fields.vat.value).toEqual([{ rate: 10, tax: '6500.00' }, { rate: 20, tax: '2150.00' }]);
    expect(r.fields.cash.confidence).toBeGreaterThanOrEqual(90);
    expect(r.issues).toEqual([]);
  });

  it('ödeme dağılımı net satışı tutmazsa nakit düşük güvenle uyarı verir (sıfır kabul edilmez)', () => {
    const r = extractZPos(Z2.replace('NAKIT 25.000,00', 'NAKIT 35.000,00'));
    expect(r.fields.cash.value).toBe('35000.00');
    expect(r.fields.cash.confidence).toBeLessThan(60);
    expect(r.issues.join(' ')).toMatch(/tutmuyor/);
    const none = extractZPos('Z RAPORU\nZ NO 3\nNET TOPLAM 100,00');
    expect(none.fields.cash.value).toBeNull();
  });

  it('POS raporu: banka, üye işyeri yalnız son 4 hane; tam numara dönmez', () => {
    const r = extractZPos(POS.replace('ORNEK BANKA', 'AKBANK T.A.S.'));
    expect(r.fields.bank.value).toBe('Akbank');
    expect(r.fields.merchant.value).toBe('3456');
    expect(JSON.stringify(r)).not.toContain('000123456');
    expect(r.fields.business.value).toBeNull();
  });

  it('birden fazla POS cihazı: terminal son 4 haneyle doğru cihaz, terminal yoksa bankanın tek cihazı', async () => {
    const { matchDevice } = await import('../src');
    const devices = [
      { id: 'a', last4: '1234', bank: 'Akbank' },
      { id: 'b', last4: '9876', bank: 'Garanti BBVA' },
      { id: 'c', last4: '5555', bank: 'Garanti BBVA' },
    ];
    expect(matchDevice(extractZPos(POS), devices)).toMatchObject({ status: 'MATCH', terminalId: 'a' });
    expect(matchDevice(extractZPos(POS.replace('PA781234', 'PA789999')), devices).status).toBe('MISMATCH');
    const noTerm = POS.replace('TERMINAL NO: PA781234\n', '').replace('ORNEK BANKA', 'AKBANK');
    expect(matchDevice(extractZPos(noTerm, 'POS_SLIP'), devices)).toMatchObject({ status: 'BANK_ONLY', terminalId: 'a' });
    const garanti = noTerm.replace('AKBANK', 'GARANTI BBVA');
    expect(matchDevice(extractZPos(garanti, 'POS_SLIP'), devices)).toMatchObject({ status: 'UNKNOWN', terminalId: null });
  });
});

describe('Paket 09.6 — gün sonu kaynak karşılaştırması', () => {
  it('Z, POS ve manuel giriş aynı satışı tekrar oluşturmaz; yalnız fark listelenir, aynı cihazın iki raporu toplanır', async () => {
    const { compareDayEndSources } = await import('../src');
    const base = { cashSales: '25000.00', totalSales: '88250.00', pos: [{ terminalId: 'a', name: 'Akbank', entered: '32500.00' }, { terminalId: 'b', name: 'Garanti', entered: '30750.00' }] };
    expect(compareDayEndSources({ ...base, zRead: { net: '88250.00', cash: '25000.00' }, posReads: [{ terminalId: 'a', net: '32500.00' }, { terminalId: 'b', net: '18750.00' }, { terminalId: 'b', net: '12000.00' }] })).toEqual([]);
    const d = compareDayEndSources({ ...base, zRead: { net: '88250.00', cash: '24000.00' }, posReads: [{ terminalId: 'a', net: '32000.00' }, { terminalId: 'b', net: '18750.00' }, { terminalId: 'b', net: null }] });
    expect(d.map((x) => x.key)).toEqual(['Z_CASH', 'POS:a']);
    expect(d[0].diff).toBe('1000.00');
  });
});
