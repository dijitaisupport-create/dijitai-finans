import { describe, expect, it } from 'vitest';
import { activationCodeFrom, attemptsLeft, cardLockMinutes, cardNoFrom, localNowIso, loginStats, pinProblem, withinShiftWindow } from '../src/quick-login';

describe('09.23 PIN kuralları', () => {
  it('geçerli PIN kabul edilir', () => {
    for (const p of ['4826', '730915', '50817']) expect(pinProblem(p)).toBeNull();
  });
  it('zayıf veya biçimsiz PIN reddedilir', () => {
    for (const p of ['1111', '1234', '4321', '987654', '1212', '1990', '2024', '123', '1234567', '12a4', '']) expect(pinProblem(p)).not.toBeNull();
  });
});

describe('09.23 kilit', () => {
  it('5. hatada 15 dk, 10. hatada 60 dk', () => {
    expect([1, 2, 3, 4].map(cardLockMinutes)).toEqual([0, 0, 0, 0]);
    expect(cardLockMinutes(5)).toBe(15);
    expect(cardLockMinutes(6)).toBe(0);
    expect(cardLockMinutes(10)).toBe(60);
    expect(cardLockMinutes(15)).toBe(60);
    expect(attemptsLeft(0)).toBe(5);
    expect(attemptsLeft(4)).toBe(1);
    expect(attemptsLeft(6)).toBe(4);
  });
});

describe('09.23 kart numarası ve etkinleştirme kodu', () => {
  it('biçim', () => {
    const n = cardNoFrom(new Uint8Array([0, 1, 2, 3, 4, 5, 6]));
    expect(n).toMatch(/^DK-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{2}$/);
    expect(activationCodeFrom(new Uint8Array([0, 0, 0, 7]))).toBe('000007');
    expect(activationCodeFrom(new Uint8Array([255, 255, 255, 255]))).toMatch(/^\d{6}$/);
  });
});

describe('09.23 vardiya penceresi', () => {
  const rows = [{ startsAt: '2026-12-17T09:00', endsAt: '2026-12-17T17:00' }];
  it('60 dk önce ve sonra dahil', () => {
    expect(withinShiftWindow(rows, '2026-12-17T08:00')).not.toBeNull();
    expect(withinShiftWindow(rows, '2026-12-17T07:59')).toBeNull();
    expect(withinShiftWindow(rows, '2026-12-17T18:00')).not.toBeNull();
    expect(withinShiftWindow(rows, '2026-12-17T18:01')).toBeNull();
  });
  it('gece yarısını geçen vardiya', () => {
    const night = [{ startsAt: '2026-12-17T22:00', endsAt: '2026-12-18T06:00' }];
    expect(withinShiftWindow(night, '2026-12-18T03:00')).not.toBeNull();
    expect(withinShiftWindow(night, '2026-12-18T07:30')).toBeNull();
  });
  it('yerel an İstanbul saatiyle', () => {
    expect(localNowIso('Europe/Istanbul', new Date('2026-12-17T21:30:00Z'))).toBe('2026-12-18T00:30');
  });
});

describe('09.23 giriş istatistikleri', () => {
  it('yöntem, oran, ortanca, şube ve neden', () => {
    const s = loginStats([
      { method: 'CARD', result: 'OK', reason: null, branchId: 'b1', withinShift: true, durationMs: 4000, day: '2026-12-17' },
      { method: 'CARD', result: 'OK', reason: null, branchId: 'b1', withinShift: false, durationMs: 6000, day: '2026-12-17' },
      { method: 'CARD', result: 'FAIL', reason: 'PIN_WRONG', branchId: 'b1', withinShift: null, durationMs: null, day: '2026-12-17' },
      { method: 'PASSWORD', result: 'OK', reason: null, branchId: null, withinShift: null, durationMs: null, day: '2026-12-18' },
    ]);
    expect(s.total).toEqual({ ok: 3, fail: 1 });
    expect(s.quickShare).toBeCloseTo(2 / 3);
    const card = s.byMethod.find((m) => m.method === 'CARD')!;
    expect(card).toMatchObject({ ok: 2, fail: 1, medianMs: 5000, timed: 2 });
    expect(card.failRate).toBeCloseTo(1 / 3);
    expect(s.byMethod.find((m) => m.method === 'PASSKEY')!.failRate).toBeNull();
    expect(s.byBranch[0]).toMatchObject({ branchId: 'b1', ok: 2, fail: 1, card: 2, outsideShift: 1 });
    expect(s.failReasons).toEqual([{ reason: 'PIN_WRONG', count: 1 }]);
    expect(loginStats([]).quickShare).toBeNull();
  });
});
