import { describe, expect, it } from 'vitest';
import { approvalDecision, businessDate, classifyDocument, closeTiming, extractFields, isLikelyDuplicate, openTiming, parseTrAmount, type DayHours } from '../src/branch';

const FIS = `ÖRNEK KAFE LTD (SENTETIK)
VERGİ DAİRESİ: KADIKOY VKN: 1234567890
TARIH: 14.12.2026 SAAT: 13:45
FİŞ NO: 0042
SÜT 2 AD X 35,00 70,00
TOPKDV 19,55
TOPLAM *195,50
NAKİT *195,50`;

describe('Belge sınıflandırma', () => {
  it('okunan metinden fiş, Z raporu, POS slipi, fatura, irsaliye, dekont', () => {
    expect(classifyDocument({ text: FIS }).type).toBe('FIS');
    expect(classifyDocument({ text: 'Z RAPORU\nZ NO: 0123\nGÜNLÜK TOPLAM 12.345,00\nMALİ HAFIZA' }).type).toBe('Z_RAPORU');
    expect(classifyDocument({ text: 'SATIŞ\nTERMİNAL NO 1234\nKART NO **** **** 1234\nONAY KODU 556677\nTUTAR 250,00' }).type).toBe('POS_SLIP');
    expect(classifyDocument({ text: 'e-Arşiv Fatura\nFATURA NO: ABC2026000000012\nETTN: 1a2b\nÖDENECEK TUTAR 1.180,00' }).type).toBe('FATURA');
    expect(classifyDocument({ text: 'SEVK İRSALİYESİ\nSEVK TARİHİ 14.12.2026\nTESLİM ALAN' }).type).toBe('IRSALIYE');
    expect(classifyDocument({ text: 'İRSALİYELİ FATURA\nFATURA NO: X1\nFATURA TARİHİ' }).type).toBe('FATURA');
    expect(classifyDocument({ text: 'HESAP DEKONTU\nDEKONT\nALICI IBAN TR00 0000\nEFT\nİŞLEM TUTARI 5.000,00' }).type).toBe('DEKONT');
  });
  it('kullanıcı seçimi önceliklidir; işaret yoksa tür uydurulmaz; yalnız dosya adında güven en çok 50', () => {
    expect(classifyDocument({ text: FIS, userType: 'FATURA' })).toMatchObject({ type: 'FATURA', source: 'USER', confidence: 100 });
    expect(classifyDocument({ text: 'merhaba dünya' })).toMatchObject({ type: 'DIGER', confidence: 0 });
    expect(classifyDocument({ fileName: 'IMG_2031.jpg' })).toMatchObject({ type: 'DIGER' });
    const byName = classifyDocument({ fileName: 'z-raporu-14-aralik.jpg' });
    expect(byName.type).toBe('Z_RAPORU');
    expect(byName.confidence).toBeLessThanOrEqual(50);
    expect(classifyDocument({ text: FIS }).confidence).toBeGreaterThan(50);
  });
});

describe('Alan okuma', () => {
  it('tarih, toplam, belge no, vergi no; geçersiz tarih ve TC kimlik okunmaz', () => {
    expect(extractFields(FIS)).toEqual({ date: '2026-12-14', total: '195.50', documentNo: '0042', taxId: '1234567890' });
    expect(extractFields('TARİH 31.02.2026 GENEL TOPLAM 1.234,56 TCKN 12345678901').date).toBeNull();
    expect(extractFields('GENEL TOPLAM 1.234,56').total).toBe('1234.56');
    expect(extractFields('TCKN 12345678901').taxId).toBeNull();
    expect(parseTrAmount('1.234,56')).toBe('1234.56');
    expect(parseTrAmount('*195,50')).toBe('195.50');
    expect(parseTrAmount('12.5.3')).toBeNull();
  });
  it('benzer belge: aynı tür + belge no + toplam; yalnız tarih ve tutar eşitliği yetmez', () => {
    const a = { type: 'FIS' as const, extracted: { date: '2026-12-14', total: '195.50', documentNo: '0042', taxId: '1234567890' } };
    expect(isLikelyDuplicate(a, { ...a })).toBe(true);
    expect(isLikelyDuplicate(a, { type: 'FIS', extracted: { ...a.extracted, documentNo: '0043' } })).toBe(false);
    expect(isLikelyDuplicate(a, { type: 'FIS', extracted: { ...a.extracted, documentNo: null } })).toBe(false);
    expect(isLikelyDuplicate(a, { type: 'FATURA', extracted: a.extracted })).toBe(false);
    expect(isLikelyDuplicate(a, { type: 'FIS', extracted: { ...a.extracted, taxId: '9999999999' } })).toBe(false);
  });
});

describe('Çalışma saatleri', () => {
  // Hafta içi 08:00–22:00, cuma-cumartesi 10:00–02:00 (gece yarısını geçer), pazar kapalı
  const H: DayHours[] = [1, 2, 3, 4].map((d) => ({ weekday: d, closed: false, opensAt: '08:00', closesAt: '22:00' }));
  H.push({ weekday: 5, closed: false, opensAt: '10:00', closesAt: '02:00' }, { weekday: 6, closed: false, opensAt: '10:00', closesAt: '02:00' }, { weekday: 7, closed: true, opensAt: null, closesAt: null });
  it('gece yarısını geçen kapanışta iş günü önceki gündür', () => {
    // 2026-12-18 cuma; 2026-12-19 cumartesi 01:30 → iş günü cuma
    expect(businessDate(H, { date: '2026-12-19', minute: 90 })).toBe('2026-12-18');
    expect(businessDate(H, { date: '2026-12-19', minute: 11 * 60 })).toBe('2026-12-19');
    expect(businessDate(H, { date: '2026-12-16', minute: 60 })).toBe('2026-12-16'); // salı kapanışı 22:00
    expect(businessDate([], { date: '2026-12-16', minute: 60 })).toBe('2026-12-16');
  });
  it('geç açılış ve geç kapanış', () => {
    expect(openTiming(H, '2026-12-16', { date: '2026-12-16', minute: 8 * 60 + 20 }).late).toBe(false);
    expect(openTiming(H, '2026-12-16', { date: '2026-12-16', minute: 9 * 60 })).toMatchObject({ late: true, minutes: 60 });
    expect(openTiming(H, '2026-12-20', { date: '2026-12-20', minute: 600 }).closedDay).toBe(true);
    expect(closeTiming(H, '2026-12-18', { date: '2026-12-19', minute: 2 * 60 + 30 }).late).toBe(false);
    expect(closeTiming(H, '2026-12-18', { date: '2026-12-19', minute: 3 * 60 + 30 })).toMatchObject({ late: true, minutes: 90 });
    expect(closeTiming(H, '2026-12-16', { date: '2026-12-16', minute: 22 * 60 + 30 }).late).toBe(false);
  });
});

describe('Şube masrafı onay kararı', () => {
  const base = { amount: '300', autoApproveLimit: '500', dailyAutoLimit: '1000', autoApprovedToday: '0', documentRequiredAbove: '0', hasDocument: true, paidFrom: 'CASH' as const, duplicateSuspect: false };
  it('limit içinde ve belgeli: kendiliğinden onay', () => {
    expect(approvalDecision(base)).toEqual({ auto: true, reasons: [], documentMissing: false });
  });
  it('limit aşımı, günlük toplam, belge, personel cebi ve benzer belge merkez onayına düşer', () => {
    expect(approvalDecision({ ...base, amount: '500.01' }).reasons[0]).toContain('sınırını');
    expect(approvalDecision({ ...base, amount: '500' }).auto).toBe(true);
    expect(approvalDecision({ ...base, autoApprovedToday: '800' }).reasons[0]).toContain('Günlük');
    expect(approvalDecision({ ...base, hasDocument: false })).toMatchObject({ auto: false, documentMissing: true });
    expect(approvalDecision({ ...base, hasDocument: false, documentRequiredAbove: '300' })).toMatchObject({ auto: true, documentMissing: false });
    expect(approvalDecision({ ...base, paidFrom: 'EMPLOYEE' }).auto).toBe(false);
    expect(approvalDecision({ ...base, duplicateSuspect: true }).auto).toBe(false);
    expect(approvalDecision({ ...base, autoApproveLimit: '0' }).reasons).toEqual(['Bu şubede her masraf merkez onayı ister']);
  });
  it('müşteri ayarında kendiliğinden onay kapalıysa limit içindeki masraf da merkez onayına gider', () => {
    const d = approvalDecision({ ...base, autoApproveEnabled: false });
    expect(d.auto).toBe(false);
    expect(d.reasons).toEqual(['Kendiliğinden onay kapalı: her şube masrafı merkez onayına gider']);
    expect(approvalDecision({ ...base, autoApproveEnabled: true }).auto).toBe(true);
  });
});
