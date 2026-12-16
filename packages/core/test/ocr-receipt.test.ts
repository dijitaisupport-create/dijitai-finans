import { describe, expect, it } from 'vitest';
import { extractReceipt, isValidVkn, matchCounterparty, suggestCategory, suggestPaidFrom } from '../src';

const CLEAN = `ÖRNEK GIDA TİC LTD ŞTİ (SENTETİK)
ATATÜRK CAD NO 5 KADIKÖY
KADIKÖY V.D. VKN: 1234567890
TARİH: 14.12.2026  SAAT: 13:45
FİŞ NO: 0042
2 AD X 35,00
SÜT 1 LT              %1   *70,00
KAĞIT BARDAK          %20  *125,50
3 AD X 12,50
SİMİT                 %1   *37,50
DETERJAN 1 KG         %20  *89,90
İNDİRİM                    *-10,00
KDV %1                     *1,06
KDV %20                    *35,90
TOPKDV                     *36,96
TOPLAM                    *312,90
KREDİ KARTI               *312,90`;

// Gerçek okuyucunun (tesseract, sentetik fotoğraf) ürettiği gürültülü metin
const NOISY = `ORNEK GIDA TIC LTD STİ (SENTETİK)
ATATURK CAD NO 5 KADIKOY

KADIKOY V.D. VKN: 1234567890
TARIH: 14.12.2026 SAAT: 13:45

FIS NO: 0042

2 AD X 35,00

SUT 1 LT S1 *70,00
KAGIT BARDAK 5620 NE 125750
3 AD X 12,50

SIMIT S1 *37,50
DETERJAN 1 KG 520 *89,90
INDIRIM *— 10700
KDV S1 SI BS)
KDV 520 335790
TOPKDV *36,96
TOPLAM *312790
KREDİ KARTI *312,90`;

describe('fiş okuma alanları', () => {
  it('temiz fişte tüm alanlar ve çapraz kontrol', () => {
    const r = extractReceipt(CLEAN);
    expect(r.vendorName.value).toContain('ÖRNEK GIDA');
    expect(r.vendorName.confidence).toBeGreaterThanOrEqual(80);
    expect(r.taxId).toMatchObject({ value: '1234567890', confidence: 92 });
    expect(r.documentNo.value).toBe('0042');
    expect(r.date.value).toBe('2026-12-14');
    expect(r.lines.value).toHaveLength(4);
    expect(r.lines.value![0]).toMatchObject({ name: 'SUT 1 LT', quantity: '2', unitPrice: '35.00', total: '70.00', vatRate: 1, checked: true });
    expect(r.lines.value![2]).toMatchObject({ name: 'SIMIT', quantity: '3', unitPrice: '12.50', total: '37.50', checked: true });
    expect(r.lines.value![1]).toMatchObject({ quantity: null, vatRate: 20, checked: null });
    expect(r.discount.value).toBe('10.00');
    expect(r.vat.value).toEqual([{ rate: 1, amount: '1.06' }, { rate: 20, amount: '35.90' }]);
    expect(r.vat.confidence).toBe(90);
    expect(r.vatTotal.value).toBe('36.96');
    expect(r.total).toMatchObject({ value: '312.90', confidence: 95 });
    expect(r.paymentMethod.value).toBe('CARD');
    expect(r.attention).toEqual([]);
  });

  it('gürültülü okumada okunamayan tutar uydurulmaz, ödeme satırı ve güven düşer', () => {
    const r = extractReceipt(NOISY);
    expect(r.taxId.value).toBe('1234567890');
    expect(r.date.value).toBe('2026-12-14');
    // "*312790" iki ondalıklı değil: toplam satırından tutar alınmaz; ödeme satırı kullanılır, güven düşük
    expect(r.total.value).toBe('312.90');
    expect(r.total.confidence).toBeLessThan(60);
    expect(r.attention).toContain('total');
    // 125750 gibi bozuk tutarlar satır üretmez
    expect(r.lines.value!.map((l) => l.total)).toEqual(['70.00', '37.50', '89.90']);
    expect(r.lines.confidence).toBeLessThan(90);
  });

  it('boş metinde hiçbir alan doldurulmaz', () => {
    const r = extractReceipt('');
    for (const k of ['vendorName', 'taxId', 'documentNo', 'date', 'lines', 'total', 'paymentMethod'] as const) expect(r[k]).toMatchObject({ value: null, confidence: 0 });
    expect(r.attention).toEqual(['total', 'date', 'vendorName', 'documentNo', 'paymentMethod']);
  });

  it('VKN sağlama hanesi tutmazsa düşük güven, 11 haneli kimlik okunmaz', () => {
    expect(isValidVkn('1234567890')).toBe(true);
    expect(isValidVkn('1234567891')).toBe(false);
    expect(extractReceipt('VKN: 1234567891').taxId.confidence).toBe(40);
    expect(extractReceipt('VKN: 12345678901').taxId.value).toBeNull();
  });

  it('fatura: genel toplam, e-Fatura numarası, satır içi miktar, nakit', () => {
    const r = extractReceipt(`DENEME AMBALAJ SAN VE TIC A.S.
VERGI NO: 9876543217
FATURA NO: ABC2026000000123
FATURA TARIHI: 03.12.2026
KOLI 10 ADET X 12,00 120,00
STREC FILM 2 ADET X 40,00 80,00
KDV %20 40,00
GENEL TOPLAM 240,00
NAKIT 240,00`);
    expect(r.documentNo).toMatchObject({ value: 'ABC2026000000123', confidence: 90 });
    expect(r.taxId.confidence).toBe(92);
    expect(r.lines.value).toEqual([
      expect.objectContaining({ name: 'KOLI', quantity: '10', unitPrice: '12.00', total: '120.00', checked: true }),
      expect.objectContaining({ name: 'STREC FILM', quantity: '2', total: '80.00', checked: true }),
    ]);
    // Satırlar KDV hariç (200), genel toplam 240: ödeme tutarıyla tutar → 85
    expect(r.total).toMatchObject({ value: '240.00', confidence: 85 });
    expect(r.paymentMethod.value).toBe('CASH');
  });

  it('yemek kartı', () => {
    expect(extractReceipt('TOPLAM *50,00\nMULTINET *50,00').paymentMethod.value).toBe('MEAL_CARD');
  });
});

describe('öneriler', () => {
  const cats = [
    { id: 'c1', name: 'Temizlik malzemeleri' },
    { id: 'c2', name: 'Mutfak ve gıda' },
    { id: 'c3', name: 'Ambalaj' },
  ];
  it('kategori: aynı VKN geçmişi önce, yoksa sözcükler, eşleşme yoksa öneri yok', () => {
    const r = extractReceipt(CLEAN);
    expect(suggestCategory(r, CLEAN, cats, [{ taxId: '1234567890', categoryId: 'c3', count: 3 }])).toMatchObject({ categoryId: 'c3', confidence: 85 });
    const s = suggestCategory(r, CLEAN, cats, []);
    expect(s?.categoryId).toBe('c2');
    expect(s!.confidence).toBeLessThanOrEqual(75);
    expect(suggestCategory(extractReceipt('X'), 'X', cats, [])).toBeNull();
    // Geçmişteki başlık artık listede yoksa kullanılmaz
    expect(suggestCategory(r, CLEAN, cats, [{ taxId: '1234567890', categoryId: 'silinmis', count: 9 }])?.categoryId).toBe('c2');
  });

  it('cari: VKN birebir, unvan benzerliği, belirsizse yok', () => {
    const r = extractReceipt(CLEAN);
    const list = [
      { id: 'a', name: 'Örnek Gıda Ticaret Ltd. Şti.', taxId: '1234567890' },
      { id: 'b', name: 'Başka Firma', taxId: null },
    ];
    expect(matchCounterparty(r, list)).toMatchObject({ counterpartyId: 'a', confidence: 95 });
    expect(matchCounterparty(r, [{ ...list[0], taxId: null }, list[1]])).toMatchObject({ counterpartyId: 'a' });
    expect(matchCounterparty(r, [{ ...list[0], taxId: null }, { id: 'c', name: 'Örnek Gıda', taxId: null }])).toBeNull();
    expect(matchCounterparty(r, [list[1]])).toBeNull();
  });

  it('ödeme kaynağı: yalnız nakitte şube kasası önerilir', () => {
    expect(suggestPaidFrom(extractReceipt('TOPLAM 5,00\nNAKIT 5,00').paymentMethod).value).toBe('CASH');
    const k = suggestPaidFrom(extractReceipt(CLEAN).paymentMethod);
    expect(k.value).toBeNull();
    expect(k.hint).toContain('kartla');
  });
});
