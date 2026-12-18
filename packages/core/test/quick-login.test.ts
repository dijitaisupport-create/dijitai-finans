import { describe, expect, it } from 'vitest';
import { activationCodeFrom, attemptsLeft, cardNoFrom, cardPayload, cardState, isAbandoned, localNowIso, loginMovements, maskCardNo, suspiciousMoves, parseCardPayload, pinProblem, shouldAlert, withinShiftWindow } from '../src/quick-login';

describe('09.23 PIN kuralları (6 hane)', () => {
  it('geçerli PIN kabul edilir', () => {
    for (const p of ['482697', '730915', '508174']) expect(pinProblem(p)).toBeNull();
  });
  it('zayıf veya biçimsiz PIN reddedilir', () => {
    for (const p of ['111111', '123456', '654321', '121212', '123123', '112233', '199001', '012024', '150390', '4826', '1234567', '12a456', '']) expect(pinProblem(p), p).not.toBeNull();
  });
});

describe('09.23 deneme sınırı', () => {
  it('10 dk içinde 5 hatada kilit, uyarı ikinci kilitte', () => {
    expect(attemptsLeft(0)).toBe(5);
    expect(attemptsLeft(4)).toBe(1);
    expect(attemptsLeft(5)).toBe(0);
    expect(attemptsLeft(9)).toBe(0);
    expect(shouldAlert(1)).toBe(false);
    expect(shouldAlert(2)).toBe(true);
  });
});

describe('09.23 kart içeriği, numara ve durum', () => {
  const secret = 'A'.repeat(43);
  it('kart içeriği sürümlü ve opak; başka biçimler reddedilir', () => {
    expect(cardPayload(secret)).toBe(`DJF1.${secret}`);
    expect(parseCardPayload(` DJF1.${secret}\n`)).toBe(`DJF1.${secret}`);
    for (const t of [secret, `DJF2.${secret}`, `https://finans.dijitai.tr/sube/kart#k=${secret}`, `DJF1.${secret}x`, '']) expect(parseCardPayload(t)).toBeNull();
    expect(() => cardPayload('kisa')).toThrow();
  });
  it('kart numarası, maskeleme ve etkinleştirme kodu', () => {
    const n = cardNoFrom(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]));
    expect(n).toMatch(/^DK-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    expect(maskCardNo('DK-ABCD-7KQ2')).toBe('•••• 7KQ2');
    expect(activationCodeFrom(new Uint8Array([0, 0, 0, 7]))).toBe('000007');
  });
  it('durumlar', () => {
    const now = new Date('2026-12-18T00:00:00Z');
    expect(cardState({ status: 'ACTIVE', pinHash: null, activationExpiresAt: '2026-12-20T00:00:00Z' }, now)).toBe('AWAITING_ACTIVATION');
    expect(cardState({ status: 'ACTIVE', pinHash: null, activationExpiresAt: '2026-12-10T00:00:00Z' }, now)).toBe('EXPIRED');
    expect(cardState({ status: 'ACTIVE', pinHash: 'x', activationExpiresAt: null }, now)).toBe('ACTIVE');
    expect(cardState({ status: 'SUSPENDED', pinHash: 'x', activationExpiresAt: null }, now)).toBe('SUSPENDED');
    expect(cardState({ status: 'REVOKED', pinHash: 'x', activationExpiresAt: null }, now)).toBe('REVOKED');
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
  it('gece yarısını geçen vardiya ve yerel an', () => {
    const night = [{ startsAt: '2026-12-17T22:00', endsAt: '2026-12-18T06:00' }];
    expect(withinShiftWindow(night, '2026-12-18T03:00')).not.toBeNull();
    expect(withinShiftWindow(night, '2026-12-18T07:30')).toBeNull();
    expect(localNowIso('Europe/Istanbul', new Date('2026-12-17T21:30:00Z'))).toBe('2026-12-18T00:30');
  });
});

describe('09.23 giriş hareketi sayaçları (kabul senaryosu 1)', () => {
  const now = new Date('2026-12-18T10:00:00Z');
  const t = '2026-12-18T09:00:00Z';
  it('2 okutma, 2 hatalı, 1 başarılı kart, 1 yarım; telefon girişi toplamı 2 yapar, okutma 2 kalır', () => {
    const requests = [
      { userId: 'u1', status: 'DONE' as const, expiresAt: t },
      { userId: 'u1', status: 'ABANDONED' as const, expiresAt: t },
    ];
    const events = [
      { kind: 'SCAN_ACCEPTED', method: 'CARD' as const, reason: null, userId: 'u1', durationMs: null, at: t },
      { kind: 'VERIFY_FAIL', method: 'CARD' as const, reason: 'PIN_WRONG', userId: 'u1', durationMs: null, at: t },
      { kind: 'VERIFY_FAIL', method: 'CARD' as const, reason: 'PIN_WRONG', userId: 'u1', durationMs: null, at: t },
      { kind: 'LOGIN_OK', method: 'CARD' as const, reason: null, userId: 'u1', durationMs: 5000, at: t },
      { kind: 'SCAN_ACCEPTED', method: 'CARD' as const, reason: null, userId: 'u1', durationMs: null, at: t },
      { kind: 'ABANDONED', method: 'CARD' as const, reason: 'CANCELLED', userId: 'u1', durationMs: null, at: t },
    ];
    const sessions = [{ userId: 'u1', method: 'CARD' as const, fromCard: true, createdAt: t }];
    const a = loginMovements({ requests, events, sessions, now });
    expect(a.counters).toEqual({ scans: 2, cardLogins: 1, failedVerifications: 2, abandoned: 1, rejectedCards: 0, allLogins: 1 });
    const b = loginMovements({ requests, events, sessions: [...sessions, { userId: 'u1', method: 'PASSKEY', fromCard: false, createdAt: '2026-12-18T09:30:00Z' }], now });
    expect(b.counters.allLogins).toBe(2);
    expect(b.counters.scans).toBe(2);
    expect(b.passwordlessShare).toBe(1);
    expect(b.people[0]).toMatchObject({ userId: 'u1', scans: 2, cardLogins: 1, failed: 2, abandoned: 1, otherLogins: 1, lastLoginAt: '2026-12-18T09:30:00.000Z' });
    expect(a.cardMedianMs).toBe(5000);
    expect(loginMovements({ requests: [], events: [], sessions: [] }).passwordlessShare).toBeNull();
  });
  it('kart bazında okutma, giriş, hatalı PIN, son şube ve cihaz', () => {
    const ev = (kind: string, reason: string | null, extra: object = {}) => ({ kind, method: 'CARD' as const, reason, userId: 'u1', durationMs: null, at: t, cardId: 'c1', deviceId: 'd1', branchId: 'b1', ...extra });
    const m = loginMovements({
      requests: [{ userId: 'u1', cardId: 'c1', status: 'DONE', expiresAt: t }, { userId: 'u1', cardId: 'c2', status: 'EXPIRED', expiresAt: t }],
      events: [ev('VERIFY_FAIL', 'PIN_WRONG'), ev('VERIFY_FAIL', 'ACTIVATION_WRONG'), ev('SCAN_REJECTED', 'CARD_REVOKED', { cardId: 'c2' })],
      sessions: [
        { userId: 'u1', cardId: 'c1', deviceId: 'd1', branchId: 'b1', method: 'CARD', fromCard: true, createdAt: '2026-12-18T08:00:00Z' },
        { userId: 'u1', cardId: 'c1', deviceId: 'd2', branchId: 'b1', method: 'CARD', fromCard: true, createdAt: '2026-12-18T09:00:00Z' },
        { userId: 'u1', method: 'PASSWORD', fromCard: false, createdAt: '2026-12-18T07:00:00Z' },
      ],
      now,
    });
    const c1 = m.cards.find((c) => c.cardId === 'c1')!;
    expect(c1).toMatchObject({ scans: 1, cardLogins: 2, failed: 2, wrongPin: 1, lastDeviceId: 'd2', lastBranchId: 'b1', otherLogins: 0 });
    expect(c1.deviceIds.sort()).toEqual(['d1', 'd2']);
    expect(m.cards.find((c) => c.cardId === 'c2')).toMatchObject({ scans: 1, abandoned: 1, rejected: 1, cardLogins: 0 });
    expect(m.people[0]).toMatchObject({ scans: 2, cardLogins: 2, otherLogins: 1, wrongPin: 1, lastDeviceId: 'd2' });
  });
  it('şüpheli hareketler kurala göre işaretlenir, normal giriş işaretlenmez', () => {
    const e = (kind: string, reason: string | null, extra: object = {}) => ({ kind, method: 'CARD' as const, reason, userId: 'u1', durationMs: null, at: t, cardId: 'c1', ...extra });
    const rules = (xs: ReturnType<typeof e>[]) => suspiciousMoves(xs).map((x) => x.rule).sort();
    expect(rules([e('LOGIN_OK', null, { withinShift: true }), e('VERIFY_FAIL', 'PIN_WRONG'), e('VERIFY_FAIL', 'PIN_WRONG')])).toEqual([]);
    expect(rules([e('VERIFY_FAIL', 'PIN_WRONG'), e('VERIFY_FAIL', 'PIN_WRONG'), e('VERIFY_FAIL', 'PIN_WRONG')])).toEqual(['REPEATED_FAIL']);
    expect(rules([e('LOCKED', 'CARD_FAIL_LIMIT'), e('ALERT', 'CARD_REPEATED_LOCK'), e('SCAN_REJECTED', 'CARD_REVOKED'), e('SCAN_REJECTED', 'BRANCH_NOT_ALLOWED'), e('LOGIN_OK', null, { withinShift: false }), e('LOGIN_FAIL', 'STEP_UP_FAILED')])).toEqual(['FOREIGN_CARD', 'LOCKED', 'OUT_OF_SHIFT', 'REPEATED_LOCK', 'REVOKED_CARD', 'STEP_UP_FAIL']);
  });
  it('süresi geçmiş bekleyen tarama yarım kalandır', () => {
    expect(isAbandoned({ userId: 'u', status: 'PENDING', expiresAt: '2026-12-18T09:59:00Z' }, now)).toBe(true);
    expect(isAbandoned({ userId: 'u', status: 'PENDING', expiresAt: '2026-12-18T10:01:00Z' }, now)).toBe(false);
  });
});
