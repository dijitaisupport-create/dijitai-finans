import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseUblInvoice, UblError } from '../src/ubl';
import { assertBalanced, purchaseInvoice, salesInvoice } from '../src';

const dir = join(__dirname, '../../../docs/ornek-dosyalar/e-fatura');
const read = (f: string) => readFileSync(join(dir, f), 'utf8');

describe('UBL-TR e-Fatura okuyucu', () => {
  it('temel alanlar: ETTN, numara, tarih, vade, taraflar, KDV hariç/dahil tutarlar, satırlar', () => {
    const inv = parseUblInvoice(read('gelen-elektrik-sentetik.xml'));
    expect(inv).toMatchObject({
      ettn: '7d1a2b3c-4e5f-4a6b-8c9d-0e1f2a3b4c5d', number: 'ORN2026000000123', issueDate: '2026-11-12', dueDate: '2026-11-30', profile: 'TICARIFATURA', typeCode: 'SATIS', currency: 'TRY',
      supplier: { name: 'Örnek Elektrik Perakende Satış A.Ş. (sentetik)', taxId: '9990001112', isPerson: false },
      customer: { taxId: '9990002223' },
      taxExclusive: '6500.00', taxAmount: '1300.00', withholding: '0.00', payable: '7800.00',
    });
    expect(inv.lines).toHaveLength(2);
    expect(inv.lines[0]).toMatchObject({ name: 'Aktif enerji bedeli', quantity: '2400', unit: 'KWH', amount: '6000.00', taxPercent: '20' });
  });

  it('tevkifatlı fatura: ödenecek tutar tevkifat düşülmüş', () => {
    const inv = parseUblInvoice(read('gelen-temizlik-tevkifatli-sentetik.xml'));
    expect(inv).toMatchObject({ typeCode: 'TEVKIFAT', taxExclusive: '10000.00', taxAmount: '2000.00', withholding: '1400.00', payable: '10600.00', dueDate: '2026-12-15' });
  });

  it('gerçek kişi satıcıda TCKN saklanmaz; fatura olmayan, bozuk ve DOCTYPE içeren dosya reddedilir', () => {
    const src = read('gelen-elektrik-sentetik.xml').replace('<cbc:ID schemeID="VKN">9990001112</cbc:ID>', '<cbc:ID schemeID="TCKN">10000000146</cbc:ID>').replace('<cac:PartyName><cbc:Name>Örnek Elektrik Perakende Satış A.Ş. (sentetik)</cbc:Name></cac:PartyName>', '<cac:Person><cbc:FirstName>Ayşe</cbc:FirstName><cbc:FamilyName>Örnek</cbc:FamilyName></cac:Person>');
    const inv = parseUblInvoice(src);
    expect(inv.supplier).toEqual({ name: 'Ayşe Örnek', taxId: null, isPerson: true });
    expect(JSON.stringify(inv)).not.toContain('10000000146');
    expect(() => parseUblInvoice('<DespatchAdvice/>')).toThrow(UblError);
    expect(() => parseUblInvoice('<Invoice><')).toThrow(UblError);
    expect(() => parseUblInvoice('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><Invoice/>')).toThrow(/DOCTYPE/);
    expect(() => parseUblInvoice(read('gelen-elektrik-sentetik.xml').replace(/<cbc:UUID>.*<\/cbc:UUID>/, ''))).toThrow(/ETTN/);
  });
});

describe('Fatura kayıtları (KDV ayrı satırda)', () => {
  it('alış: gider KDV hariç, borç ödenecek tutar; satış: gelir KDV hariç, alacak KDV dahil', () => {
    const p = purchaseInvoice({ businessId: 'b', date: '2026-11-15', kind: 'OPEX', category: 'Temizlik', net: '10000', payable: '10600' });
    assertBalanced(p);
    expect(p.lines.map((l) => [l.kind, l.amount])).toEqual([['OPEX', '10000.00'], ['VAT', '600.00'], ['PAYABLE', '-10600.00']]);
    const s = salesInvoice({ businessId: 'b', date: '2026-11-15', net: '1000', receivable: '1200' });
    assertBalanced(s);
    expect(s.lines.map((l) => [l.kind, l.amount])).toEqual([['RECEIVABLE', '1200.00'], ['REVENUE', '-1000.00'], ['VAT', '-200.00']]);
    expect(purchaseInvoice({ businessId: 'b', date: '2026-11-15', kind: 'OPEX', category: 'X', net: '500', payable: '500' }).lines).toHaveLength(2);
  });
});
