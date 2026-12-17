/**
 * Paket 09.3: finansal alan doğrulama. Denetimde görülen yanlış okumalar regresyon olarak eklendi:
 * - KDV 16,77 yerine 26,37 okundu
 * - POS gün sonu tarihi 17 yerine 11 okundu
 * - e-Fatura numarasının son hanesi eksik okundu
 */
import { describe, expect, it } from 'vitest';
import { parseTrMoney, validateDocument, type FieldKey } from '../src/ocr-validate';

const field = (r: ReturnType<typeof validateDocument>, k: FieldKey) => r.fields.find((f) => f.key === k)!;

const FIS = (vat: string) => `ORNEK TEMIZLIK TIC. LTD. STI.
VKN 1234567890
TARIH 17.12.2026 SAAT 10:41
FIS NO 0042
DETERJAN %20 60,00
SUNGER %20 40,62
ARA TOPLAM 100,62
TOPKDV ${vat}
TOPLAM 100,62
NAKIT 100,62`;

describe('finansal alan doğrulama', () => {
  it('doğru okunmuş fişte önemli alanlar yeşil, çapraz kontroller tutar', () => {
    const r = validateDocument({ text: FIS('16,77'), kind: 'FIS', context: { today: '2026-12-17' } });
    expect(field(r, 'total')).toMatchObject({ value: '100.62', status: 'OK' });
    expect(field(r, 'vatAmounts')).toMatchObject({ value: '16.77' });
    expect(r.crossChecks.find((c) => c.name.startsWith('KDV oranı'))?.ok).toBe(true);
    expect(r.crossChecks.find((c) => c.name.startsWith('Nakit'))?.ok).toBe(true);
    expect(field(r, 'receiptNo').value).toBe('0042');
  });

  it('REGRESYON: KDV 16,77 yerine 26,37 okunursa sarı uyarı ve beklenen değer önerisi', () => {
    const r = validateDocument({ text: FIS('26,37'), kind: 'FIS' });
    const v = field(r, 'vatAmounts');
    expect(v.value).toBe('26.37');
    expect(v.status).toBe('WARN');
    expect(v.expected).toBe('16.77');
    expect(v.messages.join(' ')).toMatch(/beklenen 16,77/);
    // Değer kendiliğinden düzeltilmez
    expect(v.value).not.toBe('16.77');
  });

  it('REGRESYON: POS gün sonu tarihi 17 yerine 11 okunursa işlem günüyle çelişki uyarısı', () => {
    const text = `ORNEK BANK
GUN SONU RAPORU
TARIH 11.12.2026 SAAT 23:58
TERMINAL NO: PS004521
UYE ISYERI NO: 000123456
SATIS ADET 42
SATIS TOPLAMI 32.500,00
IADE 0,00
NET TOPLAM 32.500,00`;
    const r = validateDocument({ text, kind: 'POS_SLIP', context: { businessDate: '2026-12-17', today: '2026-12-17' } });
    const d = field(r, 'date');
    expect(d.value).toBe('2026-12-11');
    expect(d.status).toBe('WARN');
    expect(d.expected).toBe('2026-12-17');
    expect(d.messages.join(' ')).toMatch(/6 gün fark/);
    expect(r.needsConfirm).toContain('date');
  });

  it('REGRESYON: e-Fatura numarasında eksik hane uyarısı; irsaliye numarası fatura numarası sayılmaz', () => {
    const r = validateDocument({ text: 'ORNEK HIZMET A.S.\nVKN 1234567890\nFATURA NO: ABC202600000012\nIRSALIYE NO: IRS-77\nTARIH 17.12.2026\nGENEL TOPLAM 1.200,00', kind: 'FATURA' });
    expect(field(r, 'invoiceNo')).toMatchObject({ value: 'ABC202600000012', status: 'WARN' });
    expect(field(r, 'invoiceNo').messages.join(' ')).toMatch(/16 karakter/);
    expect(r.notes.join(' ')).toMatch(/İrsaliye numarası \(IRS-77\).*fatura numarası değildir/);
    const ok = validateDocument({ text: 'ORNEK HIZMET A.S.\nFATURA NO: ABC2026000000123\nTARIH 17.12.2026\nGENEL TOPLAM 1.200,00', kind: 'FATURA' });
    expect(field(ok, 'invoiceNo')).toMatchObject({ value: 'ABC2026000000123', status: 'OK' });
  });

  it('aynı fişte iki farklı KDV oranı: oran bazında beklenen KDV hesaplanır', () => {
    const text = `ORNEK MARKET GIDA LTD. STI.
TARIH 17.12.2026
EKMEK %1 10,10
DETERJAN %20 120,00
KDV %1 0,10
KDV %20 20,00
TOPKDV 20,10
TOPLAM 130,10
KREDI KARTI 130,10`;
    const r = validateDocument({ text, kind: 'FIS' });
    expect(field(r, 'vatRates').value).toBe('%1, %20');
    expect(field(r, 'vatRates').messages.join(' ')).toMatch(/2 farklı KDV oranı/);
    expect(r.crossChecks.find((c) => c.name.startsWith('KDV oranı'))?.ok).toBe(true);
    expect(r.crossChecks.find((c) => c.name.startsWith('KDV oran satırları'))?.ok).toBe(true);
    expect(field(r, 'cardAmount').value).toBe('130.10');
  });

  it('okunamayan tutar sıfır sayılmaz; önemli alan doğrulama ister', () => {
    const r = validateDocument({ text: 'ORNEK KAFE LTD. STI.\nTARIH 17.12.2026\nTOPLAM ***', kind: 'FIS' });
    expect(field(r, 'total')).toMatchObject({ value: null, status: 'MISSING' });
    expect(r.needsConfirm).toContain('total');
  });

  it('nakit + kart − para üstü = toplam; tutmazsa ödeme alanları sarı', () => {
    const base = 'ORNEK KAFE LTD. STI.\nTARIH 17.12.2026\nKAHVE 150,00\nTOPLAM 150,00\nNAKIT 200,00\nPARA USTU 50,00';
    expect(validateDocument({ text: base, kind: 'FIS' }).crossChecks.find((c) => c.name.startsWith('Nakit'))?.ok).toBe(true);
    const bad = validateDocument({ text: base.replace('PARA USTU 50,00', 'PARA USTU 30,00'), kind: 'FIS' });
    expect(field(bad, 'cashAmount').status).toBe('WARN');
  });

  it('vergi numarası sağlama hanesi ve 11 haneli kimlik numarası ayrımı', () => {
    expect(field(validateDocument({ text: 'X LTD. STI.\nVKN 1234567891\nTOPLAM 10,00', kind: 'FATURA' }), 'taxId').status).toBe('WARN');
    const tc = field(validateDocument({ text: 'X LTD. STI.\nVKN 12345678901\nTOPLAM 10,00', kind: 'FATURA' }), 'taxId');
    expect(tc.status).toBe('WARN');
    expect(tc.messages.join(' ')).toMatch(/kişi kimlik/);
  });

  it('ileri tarih ve motorun düşük satır güveni alanı sarıya çeker', () => {
    const r = validateDocument({ text: FIS('16,77').replace('17.12.2026', '27.12.2026'), kind: 'FIS', context: { today: '2026-12-17' } });
    expect(field(r, 'date').status).toBe('WARN');
    const low = validateDocument({ text: FIS('16,77'), kind: 'FIS', lines: [{ text: 'TOPLAM 100,62', conf: 41 }] });
    expect(field(low, 'total').status).toBe('WARN');
    expect(field(low, 'total').engineConf).toBe(41);
  });

  it('Türkçe para biçimleri', () => {
    expect(parseTrMoney('1.234,56')).toBe('1234.56');
    expect(parseTrMoney('1234,56 TL')).toBe('1234.56');
    expect(parseTrMoney('1234.56')).toBe('1234.56');
    expect(parseTrMoney('12,3')).toBeNull();
    expect(parseTrMoney('')).toBeNull();
  });
});

import { compareField, parseUserDate } from '../src/ocr-validate';
describe('test merkezi karşılaştırması', () => {
  it('tutar, tarih, oran ve metin alanları biçimden bağımsız karşılaştırılır; boş gerçek değer = belgede yok', () => {
    expect(compareField('total', '1250.00', '1.250,00')).toBe(true);
    expect(compareField('total', '1250.00', '1250')).toBe(true);
    expect(compareField('vatAmounts', '26.37', '16,77')).toBe(false);
    expect(compareField('date', '2026-12-11', '17.12.2026')).toBe(false);
    expect(compareField('date', '2026-12-17', '17.12.2026')).toBe(true);
    expect(compareField('vatRates', '%1, %20', '20, 1')).toBe(true);
    expect(compareField('vendorName', 'ÖRNEK MARKET GIDA LTD. ŞTİ.', 'Örnek Market')).toBe(true);
    expect(compareField('change', null, '')).toBe(true);
    expect(compareField('change', '5.00', '')).toBe(false);
    expect(compareField('total', null, '100,00')).toBe(false);
    expect(parseUserDate('7.1.2026')).toBe('2026-01-07');
    expect(parseUserDate('31.02.2026')).toBeNull();
  });
});
