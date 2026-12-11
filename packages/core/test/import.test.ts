import { describe, expect, it } from 'vitest';
import { parseAmount, parseDate, parseCsv, suggestMapping, parseRows } from '../src/import';

describe('sayı ve tarih', () => {
  it.each([
    ['1.234,56', '1234.56'], ['1234,5', '1234.50'], ['-250,00', '-250.00'], ['(100,00)', '-100.00'],
    ['1,234.56', '1234.56'], ['1.234.567', '1234567.00'], ['12.5', '12.50'], ['₺ 99,90', '99.90'], [42, '42.00'],
  ])('%s → %s', (i, o) => expect(parseAmount(i)).toBe(o));
  it.each(['abc', '1,234', '1.234', '', '1,2,3'])('belirsiz/geçersiz: %s', (i) => expect(parseAmount(i)).toBeNull());
  it('tarih biçimleri', () => {
    expect(parseDate('05.11.2026')).toBe('2026-11-05');
    expect(parseDate('5/1/2026')).toBe('2026-01-05');
    expect(parseDate('2026-11-05')).toBe('2026-11-05');
    expect(parseDate('31.02.2026')).toBeNull();
    expect(parseDate(new Date(Date.UTC(2026, 10, 5)))).toBe('2026-11-05');
  });
});

describe('CSV', () => {
  const csv = '﻿Tarih;Açıklama;Tutar;Dekont No\n01.11.2026;"Kira; Kasım";-30.000,00;R1\n02.11.2026;POS geçişi;9.750,00;R2\n02.11.2026;POS geçişi;9.750,00;R2\nxx;;abc;\n';
  it('ayraç algılar ve alan içi ; korur', () => {
    const { headers, records } = parseCsv(csv);
    expect(headers).toEqual(['Tarih', 'Açıklama', 'Tutar', 'Dekont No']);
    expect(records[0]['Açıklama']).toBe('Kira; Kasım');
    expect(records).toHaveLength(4);
  });
  it('sütun önerisi ve satır doğrulama', () => {
    const { headers, records } = parseCsv(csv);
    const map = suggestMapping(headers);
    expect(map).toMatchObject({ date: 'Tarih', description: 'Açıklama', amount: 'Tutar', reference: 'Dekont No' });
    const rows = parseRows(records, map, 'acc1');
    expect(rows[0].amount).toBe('-30000.00');
    expect(rows[3].errors.length).toBeGreaterThan(0);
    // aynı içerikli iki satır farklı parmak izi alır (dosya içinde gerçekten iki hareket)
    expect(rows[1].fingerprint).not.toBe(rows[2].fingerprint);
    // aynı dosya tekrar ayrıştırılınca parmak izleri aynıdır → mükerrer kayıt engellenir
    expect(parseRows(records, map, 'acc1').map((r) => r.fingerprint)).toEqual(rows.map((r) => r.fingerprint));
    // farklı hesapta farklı parmak izi
    expect(parseRows(records, map, 'acc2')[0].fingerprint).not.toBe(rows[0].fingerprint);
  });
});
