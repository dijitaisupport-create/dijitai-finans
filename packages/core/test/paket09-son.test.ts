import { describe, expect, it } from 'vitest';
import { dayCoverage, partnerMove, partyTypeOf, periodFlows, rulesForDate, settleItems, validateNeed, assertBalanced, PARTNER_MOVES, PARTNER_MOVE_FLOW } from '../src';

describe('09.16 ödeme ve vade durumu', () => {
  it('peşin alış: cari bakiyesi sıfır ama işlem "Ödendi" ve geçmiş korunur', () => {
    const r = settleItems([{ ref: 'a', date: '2026-12-01', dueDate: null, total: '1250.00', paidAtOnce: '1250.00' }], [], '2026-12-17');
    expect(r.items[0]).toMatchObject({ total: '1250.00', paid: '1250.00', remaining: '0.00', paymentStatus: 'PAID', dueStatus: 'CLOSED' });
    expect(r.items[0].allocations[0]).toMatchObject({ atOnce: true, amount: '1250.00' });
  });
  it('kısmi ödeme vadesi gelmemiş: Kısmi ödendi + Vadesi gelmedi', () => {
    const r = settleItems([{ ref: 'f1', date: '2026-12-01', dueDate: '2027-01-15', total: 10000, paidAtOnce: 0 }], [{ ref: 'p1', date: '2026-12-05', amount: 4000 }], '2026-12-17');
    expect(r.items[0]).toMatchObject({ paid: '4000.00', remaining: '6000.00', paymentStatus: 'PARTIAL', dueStatus: 'NOT_DUE', lastPaymentDate: '2026-12-05' });
  });
  it('gecikmiş kısmi ödeme: ödeme durumu ve vade durumu ayrı ayrı', () => {
    const r = settleItems([{ ref: 'f1', date: '2026-11-01', dueDate: '2026-11-30', total: 10000, paidAtOnce: 0 }], [{ ref: 'p1', date: '2026-11-20', amount: 3000 }], '2026-12-17');
    expect(r.items[0]).toMatchObject({ paymentStatus: 'PARTIAL', dueStatus: 'OVERDUE', overdueDays: 17, remaining: '7000.00' });
  });
  it('ödemeler en eski belgeden kapanır, artan avans olur, sonraki belgeye mahsup edilir', () => {
    const r = settleItems(
      [
        { ref: 'f1', date: '2026-11-01', dueDate: null, total: 1000, paidAtOnce: 0 },
        { ref: 'f2', date: '2026-11-10', dueDate: null, total: 2000, paidAtOnce: 0 },
        { ref: 'f3', date: '2026-12-10', dueDate: null, total: 500, paidAtOnce: 0 },
      ],
      [{ ref: 'p', date: '2026-12-01', amount: 3300 }],
      '2026-12-17',
    );
    const by = Object.fromEntries(r.items.map((i) => [i.ref, i]));
    expect(by.f1.paymentStatus).toBe('PAID');
    expect(by.f2.paymentStatus).toBe('PAID');
    expect(by.f3).toMatchObject({ paid: '300.00', remaining: '200.00', paymentStatus: 'PARTIAL' });
    expect(r.advance).toBe('0.00');
  });
  it('vade bugün ve yaklaşan', () => {
    const r = settleItems(
      [
        { ref: 'a', date: '2026-12-01', dueDate: '2026-12-17', total: 1, paidAtOnce: 0 },
        { ref: 'b', date: '2026-12-01', dueDate: '2026-12-20', total: 1, paidAtOnce: 0 },
      ],
      [],
      '2026-12-17',
    );
    expect(r.items.map((i) => i.dueStatus).sort()).toEqual(['DUE_SOON', 'DUE_TODAY']);
  });
  it('karşı taraf türü: iç transfer cari değildir, ortak/personel/grup şirketi kendi kaydından', () => {
    expect(partyTypeOf({ internalTransfer: true })).toBe('INTERNAL');
    expect(partyTypeOf({ internalTransfer: true, counterpartyBusinessId: 'b' })).toBe('GROUP_COMPANY');
    expect(partyTypeOf({ partnerId: 'p' })).toBe('PARTNER');
    expect(partyTypeOf({ employeeId: 'e' })).toBe('EMPLOYEE');
    expect(partyTypeOf({ counterparty: { kind: 'SUPPLIER', class: 'PUBLIC' } })).toBe('PUBLIC');
    expect(partyTypeOf({ counterparty: { kind: 'BOTH', class: null }, side: 'CUSTOMER' })).toBe('CUSTOMER');
    expect(partyTypeOf({ loanId: 'l' })).toBe('BANK');
    expect(partyTypeOf({})).toBe('NONE');
  });
  it('aylık özet: alış, ödeme ve dönem sonu borç', () => {
    const f = periodFlows(
      [
        { date: '2026-10-05', kind: 'PURCHASE', amount: 500 },
        { date: '2026-11-03', kind: 'PURCHASE', amount: 1000 },
        { date: '2026-11-20', kind: 'PAYMENT', amount: 1200 },
        { date: '2026-12-01', kind: 'SALE', amount: 300 },
      ],
      ['2026-11', '2026-12'],
    );
    expect(f[0]).toMatchObject({ purchases: '1000.00', payments: '1200.00', payableEnd: '300.00' });
    expect(f[1]).toMatchObject({ sales: '300.00', receivableEnd: '300.00', payableEnd: '300.00' });
  });
});

describe('09.17 ortak hareketleri', () => {
  const acc = { key: 'k', kind: 'BANK' as const };
  it('her tür dengeli; ortak adına ödeme ve doğrudan ödeme ayrı; faaliyet satırı yok', () => {
    for (const t of PARTNER_MOVES) {
      const d = partnerMove({ type: t, businessId: 'b', date: '2026-12-01', amount: '1000', moneyAccount: acc, target: { kind: 'OPEX', category: 'Temsil' } });
      assertBalanced(d);
      if (t !== 'PARTNER_PAID_FOR_COMPANY') expect(d.lines.some((l) => ['REVENUE', 'OPEX', 'COGS'].includes(l.kind))).toBe(false);
    }
    expect(PARTNER_MOVE_FLOW.PAID_FOR_PARTNER).toBe('OUT_THIRD_PARTY');
    expect(PARTNER_MOVE_FLOW.PARTNER_WITHDRAWAL).toBe('OUT_DIRECT');
  });
  it('ortağın şirket adına ödemesi kasayı değiştirmez; tedarikçi borcunu kapatabilir', () => {
    const d = partnerMove({ type: 'PARTNER_PAID_FOR_COMPANY', businessId: 'b', date: '2026-12-01', amount: 400, target: { kind: 'PAYABLE' } });
    expect(d.lines.map((l) => l.kind).sort()).toEqual(['PARTNER', 'PAYABLE']);
    expect(() => partnerMove({ type: 'PARTNER_PAID_FOR_COMPANY', businessId: 'b', date: '2026-12-01', amount: 400 })).toThrow();
  });
});

describe('09.18 personel ihtiyacı', () => {
  const rules = [
    { id: '1', scope: 'DOW' as const, weekday: 6, jobRoleId: 'barista', start: '16:00', end: '00:00', count: 3 },
    { id: '2', scope: 'DOW' as const, weekday: 6, jobRoleId: 'garson', start: '16:00', end: '00:00', count: 5 },
    { id: '3', scope: 'WEEKDAY' as const, jobRoleId: 'barista', start: '08:00', end: '16:00', count: 1 },
  ];
  it('kapsam önceliği: tarih > gün > hafta içi/sonu; tanım yoksa uyarı yok', () => {
    expect(rulesForDate(rules, '2026-12-19').scope).toBe('DOW'); // Cumartesi
    expect(rulesForDate(rules, '2026-12-16').scope).toBe('WEEKDAY');
    expect(rulesForDate(rules, '2026-12-20').scope).toBe(null); // Pazar: tanım yok
    expect(dayCoverage('2026-12-20', rules, []).shortages).toEqual([]);
    const special = [...rules, { id: '4', scope: 'DATE' as const, date: '2026-12-19', jobRoleId: 'kasiyer', start: '10:00', end: '12:00', count: 1 }];
    expect(rulesForDate(special, '2026-12-19').rules.map((r) => r.id)).toEqual(['4']);
  });
  it('görev bazında eksik ve fazla; kişi tek görevi karşılar', () => {
    const shifts = [
      { employeeId: 'e1', jobRoleId: 'barista', start: 960, end: 1440, breakMinutes: 0 },
      { employeeId: 'e2', jobRoleId: 'barista', start: 960, end: 1440, breakMinutes: 0 },
      ...[1, 2, 3, 4, 5, 6].map((i) => ({ employeeId: `g${i}`, jobRoleId: 'garson', start: 960, end: 1440, breakMinutes: 0 })),
    ];
    const c = dayCoverage('2026-12-19', rules, shifts);
    const b = c.ranges.find((r) => r.jobRoleId === 'barista')!;
    expect(b).toMatchObject({ start: 960, end: 1440, need: 3, planned: 2, gap: 1, status: 'SHORT' });
    expect(c.overstaffed[0]).toMatchObject({ jobRoleId: 'garson', planned: 6, gap: -1 });
    // Garson vardiyasındaki kişi barista ihtiyacını karşılamış sayılmaz
    expect(b.planned).toBe(2);
  });
  it('mola kaynaklı eksiklik ayrıca işaretlenir', () => {
    const r1 = [{ id: '1', scope: 'WEEKDAY' as const, jobRoleId: 'kasiyer', start: '08:00', end: '16:00', count: 1 }];
    const c = dayCoverage('2026-12-16', r1, [{ employeeId: 'e1', jobRoleId: 'kasiyer', start: 480, end: 960, breakMinutes: 30, breakStart: 720 }]);
    expect(c.shortages).toHaveLength(1);
    expect(c.shortages[0]).toMatchObject({ start: 720, end: 750, breakCaused: true, status: 'UNPLANNED' });
    const est = dayCoverage('2026-12-16', r1, [{ employeeId: 'e1', jobRoleId: 'kasiyer', start: 480, end: 960, breakMinutes: 30 }]);
    expect(est.estimatedBreaks).toBe(1);
    expect(est.shortages[0].breakCaused).toBe(true);
  });
  it('hiç planlanmamış aralık', () => {
    const c = dayCoverage('2026-12-19', rules, []);
    expect(c.unplanned.map((r) => r.jobRoleId).sort()).toEqual(['barista', 'garson']);
  });
  it('doğrulama', () => {
    expect(validateNeed({ scope: 'DOW', weekday: null, jobRoleId: 'x', start: '08:00', end: '16:00', count: 1 })).toMatch(/gün/);
    expect(validateNeed({ scope: 'WEEKDAY', jobRoleId: 'x', start: '08:10', end: '16:00', count: 1 })).toMatch(/15/);
    expect(validateNeed({ scope: 'WEEKEND', jobRoleId: 'x', start: '16:00', end: '00:00', count: 3 })).toBeNull();
  });
});
