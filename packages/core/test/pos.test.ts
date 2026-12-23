import { describe, expect, it } from 'vitest';
import { channelLateDays, channelMatchWindow, checkPosSettlement, matchPosSettlement, openPosDays } from '../src/pos';

describe('POS banka geçişi', () => {
  it('kabul senaryosu: 10.000 kart satışı, ertesi gün 9.750 → komisyon 250', () => {
    const c = checkPosSettlement({ gross: '10000', net: '9750', rate: '2.5', tolerance: '1' });
    expect(c).toMatchObject({ commission: '250.00', actualRate: '2.50', expectedNet: '9750.00', difference: '0.00', status: 'MATCH' });
  });
  it('beklenmeyen komisyon farkı: oran %1,8 iken 9.750 gelir', () => {
    const c = checkPosSettlement({ gross: '10000', net: '9750', rate: '1.8', tolerance: '1' });
    expect(c).toMatchObject({ expectedNet: '9820.00', difference: '-70.00', status: 'COMMISSION_DIFF' });
  });
  it('oran yoksa fark üretilmez', () => {
    expect(checkPosSettlement({ gross: '10000', net: '9750', rate: null, tolerance: '1' })).toMatchObject({ status: 'RATE_UNKNOWN', difference: null, expectedNet: null });
  });
  it('açık günler FIFO ile düşülür', () => {
    const open = openPosDays([
      { date: '2026-12-01', amount: '1000', settlement: false },
      { date: '2026-12-02', amount: '2000', settlement: false },
      { date: '2026-12-03', amount: '500', settlement: false },
      { date: '2026-12-02', amount: '-1500', settlement: true },
    ]);
    expect(open).toEqual([{ date: '2026-12-02', open: '1500.00' }, { date: '2026-12-03', open: '500.00' }]);
  });
  it('hafta sonu toplu geçiş: cuma+cumartesi+pazar tek girişte', () => {
    const open = new Map([['pos1', [{ date: '2026-12-11', open: '1000.00' }, { date: '2026-12-12', open: '2000.00' }, { date: '2026-12-13', open: '1500.00' }]]]);
    const m = matchPosSettlement({ net: '4419.00', date: '2026-12-14', accounts: [{ id: 'pos1', name: 'POS', rate: '1.8' }], open, tolerance: '1', unknownMaxPct: '5' });
    expect(m).toMatchObject({ accountId: 'pos1', days: ['2026-12-11', '2026-12-12', '2026-12-13'], gross: '4500.00', status: 'MATCH' });
  });
  it('oranı bilinen hesap, beklenen nete en yakın olan seçilir', () => {
    const open = new Map([
      ['a', [{ date: '2026-12-10', open: '5000.00' }]],
      ['b', [{ date: '2026-12-10', open: '5100.00' }]],
    ]);
    const m = matchPosSettlement({ net: '5008.20', date: '2026-12-11', accounts: [{ id: 'a', name: 'A', rate: '1.8' }, { id: 'b', name: 'B', rate: '1.8' }], open, tolerance: '1', unknownMaxPct: '5' });
    expect(m?.accountId).toBe('b');
    expect(m?.status).toBe('MATCH');
  });
  it('uygun aday yoksa öneri yok (komisyon sınırı aşılıyor, giriş brütten büyük, çok eski gün)', () => {
    const open = new Map([['p', [{ date: '2026-12-01', open: '1000.00' }]]]);
    const acc = [{ id: 'p', name: 'P', rate: null }];
    expect(matchPosSettlement({ net: '800', date: '2026-12-02', accounts: acc, open, tolerance: '1', unknownMaxPct: '5' })).toBeNull();
    expect(matchPosSettlement({ net: '1200', date: '2026-12-02', accounts: acc, open, tolerance: '1', unknownMaxPct: '5' })).toBeNull();
    expect(matchPosSettlement({ net: '980', date: '2026-12-20', accounts: acc, open, tolerance: '1', unknownMaxPct: '5' })).toBeNull();
    expect(matchPosSettlement({ net: '980', date: '2026-12-02', accounts: acc, open, tolerance: '1', unknownMaxPct: '5' })).toMatchObject({ status: 'RATE_UNKNOWN', commission: '20.00' });
  });
});

describe('F3: yemek kartı ve online platform kanalları', () => {
  // 30 günlük yemek kartı satışı (günde 1.000), şirket 15 gün sonra toplamı %8 komisyonla öder
  const days = Array.from({ length: 30 }, (_, i) => ({ date: `2027-01-${String(i + 1).padStart(2, '0')}`, open: '1000.00' }));
  const meal = { id: 'm', name: 'Yemek kartı', rate: '8', channel: 'MEAL_CARD' as const, settlementDays: 15 };
  const base = { tolerance: '1', unknownMaxPct: '5' };

  it('30 günü tek ödemede eşler, komisyon %8 bir kez', () => {
    const m = matchPosSettlement({ ...base, net: '27600.00', date: '2027-02-15', accounts: [meal], open: new Map([['m', days.map((d) => ({ ...d }))]]) });
    expect(m).not.toBeNull();
    expect(m!.days).toHaveLength(30);
    expect(m!.gross).toBe('30000.00');
    expect(m!.commission).toBe('2400.00');
    expect(m!.status).toBe('MATCH');
  });

  it('aynı ödeme kart kanalında (4 gün, %5 sınırı) eşleşmez', () => {
    const card = { id: 'c', name: 'POS', rate: '8' };
    const m = matchPosSettlement({ ...base, net: '27600.00', date: '2027-02-15', accounts: [card], open: new Map([['c', days.map((d) => ({ ...d }))]]) });
    expect(m).toBeNull();
  });

  it('oran bilinmezken online platformda %30 kesinti kabul edilir, %45 edilmez', () => {
    const onl = { id: 'o', name: 'Platform', rate: null, channel: 'ONLINE' as const, settlementDays: 7 };
    const open = () => new Map([['o', days.slice(0, 7).map((d) => ({ ...d }))]]);
    expect(matchPosSettlement({ ...base, net: '4900.00', date: '2027-01-14', accounts: [onl], open: open() })?.actualRate).toBe('30.00');
    expect(matchPosSettlement({ ...base, net: '3850.00', date: '2027-01-14', accounts: [onl], open: open() })).toBeNull();
  });

  it('kart kanalında ödeme süresi yoksa davranış değişmez', () => {
    expect(channelMatchWindow('CARD', null)).toEqual({ maxLagDays: 7, maxRun: 4 });
    expect(channelLateDays('CARD', null, 2)).toBe(2);
    expect(channelLateDays('MEAL_CARD', 15, 2)).toBe(18);
    expect(channelLateDays('ONLINE', null, 2)).toBe(33);
  });
});
