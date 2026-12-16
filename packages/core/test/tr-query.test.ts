import { describe, expect, it } from 'vitest';
import { matchName, parseTrRange } from '../src/tr-query';

const T = '2026-12-16'; // çarşamba
describe('Türkçe tarih ifadeleri', () => {
  it.each([
    ['Bugün ne kadar satış yaptık?', '2026-12-16', '2026-12-16'],
    ['dün kafe cirosu', '2026-12-15', '2026-12-15'],
    ['bu hafta ödemeler', '2026-12-14', '2026-12-20'],
    ['geçen hafta gider', '2026-12-07', '2026-12-13'],
    ['geçen ay kâr', '2026-11-01', '2026-11-30'],
    ['bu ay gelir', '2026-12-01', '2026-12-16'],
    ['son 3 ay ciro', '2026-09-01', '2026-11-30'],
    ['son 7 gün satış', '2026-12-10', '2026-12-16'],
    ['son üç ay elektrik', '2026-09-01', '2026-11-30'],
    ['Kasım ayında elektrik gideri', '2026-11-01', '2026-11-30'],
    ['şubat 2026 kira', '2026-02-01', '2026-02-28'],
    ['1-15 kasım satış', '2026-11-01', '2026-11-15'],
    ['15 ekim cirosu', '2026-10-15', '2026-10-15'],
    ['geçen yılın aynı ayı', '2025-12-01', '2025-12-31'],
    ['geçen yıl toplam gider', '2025-01-01', '2025-12-31'],
    ['bu yıl kâr', '2026-01-01', '2026-12-16'],
  ])('%s', (q, from, to) => {
    expect(parseTrRange(q, T)).toMatchObject({ from, to });
  });
  it('gelecek ifadeleri beklenen olarak işaretler', () => {
    expect(parseTrRange('önümüzdeki 30 gün ödemeler', T)).toMatchObject({ from: '2026-12-17', to: '2027-01-15', future: true });
    expect(parseTrRange('gelecek ay nakit', T)).toMatchObject({ from: '2027-01-01', to: '2027-01-31', future: true });
    expect(parseTrRange('yarın ne ödenecek', T)).toMatchObject({ future: true });
  });
  it('tarih yoksa null', () => {
    expect(parseTrRange('en çok gider yapan şube', T)).toBeNull();
  });
});

describe('Ad eşleştirme', () => {
  const c = [{ id: 'a', names: ['Merkez Kafe', 'KF-01'] }, { id: 'b', names: ['Otopark Sahil'] }, { id: 'c', names: ['Kafe Sahil'] }];
  it('ekli kullanım ve tam ad', () => {
    expect(matchName('merkez kafede bu ay ciro', c).match?.id).toBe('a');
    expect(matchName('otopark sahilin gideri', c).match?.id).toBe('b');
  });
  it('belirsizse seçmez', () => {
    const r = matchName('sahil ne kadar kazandı', [{ id: 'b', names: ['Sahil'] }, { id: 'c', names: ['sahil'] }]);
    expect(r.match).toBeNull();
    expect(r.ambiguous).toHaveLength(2);
  });
});
