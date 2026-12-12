import { describe, expect, it } from 'vitest';
import { ageOpenItems, sumAging, creditSale, assertBalanced } from '../src';
import { detectHeaderRow, parseCsv, suggestMapping, normalizeName, tableFromRows } from '../src/import';

describe('Borç/alacak yaşlandırması (FIFO)', () => {
  it('kısmi tahsilat en eski kaleme uygulanır, kalan vadeye göre yaşlandırılır', () => {
    const r = ageOpenItems(
      [
        { date: '2026-09-01', dueDate: '2026-09-15', amount: '10000' },
        { date: '2026-11-01', dueDate: '2026-11-30', amount: '30000' },
        { date: '2026-11-10', amount: '-18000' },
      ],
      '2026-12-12',
    );
    // 18.000 tahsilat: eylül kalemi (10.000) kapanır, kasım kaleminden 8.000 düşer
    expect(r.open).toBe('22000.00');
    expect(r.balance).toBe('22000.00');
    expect(r.buckets.d1_30).toBe('22000.00'); // vade 30.11 → 12 gün gecikmiş
    expect(r.overdue).toBe('22000.00');
    expect(r.oldestOverdueDays).toBe(12);
  });

  it('vadesi gelmemiş ve kova sınırları', () => {
    const r = ageOpenItems(
      [
        { date: '2026-12-01', dueDate: '2027-01-15', amount: '500' },
        { date: '2026-09-01', amount: '100' }, // 102 gün
        { date: '2026-10-01', amount: '200' }, // 72 gün
        { date: '2026-11-01', amount: '300' }, // 41 gün
      ],
      '2026-12-12',
    );
    expect(r.buckets).toEqual({ notDue: '500.00', d1_30: '0.00', d31_60: '300.00', d61_90: '200.00', d90p: '100.00' });
    expect(r.overdue).toBe('600.00');
  });

  it('fazla ödeme avans olarak ayrılır ve sonraki tahakkuka mahsup edilir; gelecek tarihli hareket sayılmaz', () => {
    const r1 = ageOpenItems([{ date: '2026-11-01', amount: '1000' }, { date: '2026-11-05', amount: '-1500' }], '2026-12-12');
    expect(r1.open).toBe('0.00');
    expect(r1.advance).toBe('500.00');
    expect(r1.balance).toBe('-500.00');
    const r2 = ageOpenItems([{ date: '2026-11-01', amount: '1000' }, { date: '2026-11-05', amount: '-1500' }, { date: '2026-12-01', amount: '800' }, { date: '2026-12-20', amount: '999' }], '2026-12-12');
    expect(r2.open).toBe('300.00');
    expect(r2.advance).toBe('0.00');
    const s = sumAging([r1, r2]);
    expect(s.balance).toBe('-200.00');
  });

  it('kira senaryosu: 30.000 tahakkuk, 18.000 tahsilat → alacak 12.000', () => {
    const r = ageOpenItems([{ date: '2026-11-05', dueDate: '2026-11-05', amount: '30000' }, { date: '2026-11-20', amount: '-18000' }], '2026-11-30');
    expect(r.balance).toBe('12000.00');
    expect(r.buckets.d1_30).toBe('12000.00');
  });
});

describe('Vadeli satış', () => {
  it('alacak + gelir, dengeli', () => {
    const j = creditSale({ businessId: 'b', date: '2026-12-01', amount: '2500' });
    assertBalanced(j);
    expect(j.lines.map((l) => [l.kind, l.amount])).toEqual([['RECEIVABLE', '2500.00'], ['REVENUE', '-2500.00']]);
  });
});

describe('Aktarım: başlık satırı ve cari sütunu', () => {
  it('banka ekstresinde başlıktan önceki bilgi satırları atlanır, satır numaraları korunur', () => {
    const csv = ['Örnek Banka A.Ş.;;;', 'Hesap: ****1234;;;', ';;;', 'İşlem Tarihi;Açıklama;Tutar;Dekont No', '01.12.2026;Kira;1.500,00;D1', '', '02.12.2026;POS;250,00;D2'].join('\r\n');
    const t = parseCsv(csv);
    expect(t.headerRow).toBe(4);
    expect(t.headers).toEqual(['İşlem Tarihi', 'Açıklama', 'Tutar', 'Dekont No']);
    expect(t.records).toHaveLength(2);
    expect(t.rowNumbers).toEqual([5, 7]);
    expect(suggestMapping(t.headers)).toMatchObject({ date: 'İşlem Tarihi', amount: 'Tutar', reference: 'Dekont No' });
  });

  it('elle başlık satırı seçilebilir; boş ve tekrar eden başlıklar adlandırılır', () => {
    const rows = [['a', 'b'], ['Tarih', '', 'Tutar', 'Tutar']];
    expect(detectHeaderRow(rows)).toBe(1);
    const t = tableFromRows([...rows, ['2026-12-01', 'x', '1', '2']], 1);
    expect(t.headers).toEqual(['Tarih', 'Sütun 2', 'Tutar', 'Tutar (2)']);
  });

  it('cari sütunu önerilir; ad karşılaştırması harf/boşluk/noktalama farkını yok sayar', () => {
    expect(suggestMapping(['Tarih', 'Tutar', 'Cari Adı']).counterparty).toBe('Cari Adı');
    expect(normalizeName('  ÖRNEK  Gıda Ltd. Şti. ')).toBe(normalizeName('örnek gıda ltd şti'));
    expect(normalizeName('Örnek Gıda')).not.toBe(normalizeName('Örnek Gıdaa'));
  });
});

import { isDueInMonth, dueDateOf, occurrenceStatus } from '../src';
describe('Masraf kartı takvimi', () => {
  it('aylık, üç aylık, başlangıç/bitiş ayı', () => {
    const q = { startMonth: '2026-01', intervalMonths: 3, dueDay: 20 };
    expect(['2026-01', '2026-02', '2026-04', '2026-07', '2027-01'].map((m) => isDueInMonth(q, m))).toEqual([true, false, true, true, true]);
    expect(isDueInMonth({ startMonth: '2026-05', endMonth: '2026-08', intervalMonths: 1, dueDay: 5 }, '2026-09')).toBe(false);
    expect(isDueInMonth({ startMonth: '2026-05', intervalMonths: 1, dueDay: 5 }, '2026-04')).toBe(false);
    expect(dueDateOf(q, '2026-04')).toBe('2026-04-20');
  });
  it('durum: kayıtlı, gecikmiş, yaklaşan, ileride', () => {
    expect(occurrenceStatus('2026-12-10', '2026-12-12', true)).toBe('RECORDED');
    expect(occurrenceStatus('2026-12-10', '2026-12-12', false)).toBe('OVERDUE');
    expect(occurrenceStatus('2026-12-19', '2026-12-12', false)).toBe('DUE_SOON');
    expect(occurrenceStatus('2026-12-20', '2026-12-12', false)).toBe('UPCOMING');
  });
});
