import { describe, expect, it } from 'vitest';
import { suggestRowClass } from '../src/import';

const cats = ['Banka masrafı ve komisyon', 'Elektrik', 'Su', 'Doğalgaz', 'İnternet ve telefon', 'Diğer gider'];
const s = (amount: string, description: string, counterpartyMatched = false) => suggestRowClass({ amount, description, counterpartyMatched, categories: cats });

describe('Aktarım satırı tür önerisi', () => {
  it('büyük harf ve Türkçe karaktersiz banka açıklamalarında gider kalemini önerir', () => {
    expect(s('-12.50', 'EFT UCRETI VE BSMV')).toMatchObject({ postAs: 'EXPENSE', category: 'Banka masrafı ve komisyon' });
    expect(s('-6500', 'ENERJISA FATURA ODEMESI')).toMatchObject({ postAs: 'EXPENSE', category: 'Elektrik' });
    expect(s('-900', 'İSKİ su faturası')).toMatchObject({ postAs: 'EXPENSE', category: 'Su' });
  });
  it('cari eşleşmesi anahtar kelimeden önce gelir; girişte tahsilat önerir', () => {
    expect(s('-6500', 'ENERJISA', true)).toMatchObject({ postAs: 'PAYABLE_PAYMENT', category: null });
    expect(s('2000', 'Kira tahsilatı', true)).toMatchObject({ postAs: 'COLLECTION' });
  });
  it('vergi, SGK, kredi ve maaşta gider önermez, uyarır; POS ve virmanda uyarır', () => {
    expect(s('-15000', 'KDV ODEMESI VERGI DAIRESI')).toMatchObject({ postAs: null });
    expect(s('-80000', 'MAAS ODEMESI ARALIK')).toMatchObject({ postAs: null });
    expect(s('9750', 'POS UYE ISYERI TOPLU ALACAK')).toMatchObject({ postAs: null });
    expect(s('-20000', 'VIRMAN KENT OTOPARK')!.reason).toContain('Hesaplar arası transfer');
  });
  it('masraf kartı olan kalemde gider önermez, iki kez düşme uyarısı verir', () => {
    const r = suggestRowClass({ amount: '-6500', description: 'ENERJISA FATURA', counterpartyMatched: false, categories: cats, cardCategories: ['Elektrik'] });
    expect(r).toMatchObject({ postAs: null });
    expect(r!.reason).toContain('masraf kartı');
  });
  it('listede olmayan kalem önerilmez; tanınmayan satırda öneri yok', () => {
    expect(suggestRowClass({ amount: '-50', description: 'KOMISYON', counterpartyMatched: false, categories: ['Diğer gider'] })).toBeNull();
    expect(s('-300', 'MARKET ALISVERISI')).toBeNull();
    expect(s('300', 'GELEN HAVALE')).toBeNull();
  });
});
