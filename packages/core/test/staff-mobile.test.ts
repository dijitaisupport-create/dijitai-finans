import { describe, expect, it } from 'vitest';
import { dayState, deliveryDiff, distanceMeters, geoDecision, isoWeekday, parseSample, rulesDue, suggestResponsibilities, taskProgress, validCoord } from '../src/staff-mobile';

// Sentetik şube noktası (İstanbul, gerçek bir işyeri değil)
const B = { lat: 41.05, lng: 28.95, radiusM: 75, maxAccuracyM: 30, maxAgeSec: 60 };
const north = (m: number) => B.lat + m / 111195; // ~metre → derece (enlem)
const now = 1_800_000_000_000;

describe('09.25 konum kararı', () => {
  it('sınırın içi, tam sınır ve dışı', () => {
    const at = (m: number) => geoDecision(B, { lat: north(m), lng: B.lng, accuracy: 10, sampledAt: now - 5000 }, now);
    expect(at(10).result).toBe('OK');
    expect(at(74.5).result).toBe('OK');
    expect(at(76).result).toBe('OUTSIDE');
    expect(at(300).result).toBe('OUTSIDE');
    // tam sınır: mesafeyi doğrudan yarıçap yap
    const d = distanceMeters(B.lat, B.lng, north(75), B.lng);
    expect(geoDecision({ ...B, radiusM: d }, { lat: north(75), lng: B.lng, accuracy: 5, sampledAt: now }, now).result).toBe('OK');
  });
  it('hata payı yarıçapa eklenmez; eski, gelecek ve belirsiz ölçüm reddedilir', () => {
    expect(geoDecision(B, { lat: north(80), lng: B.lng, accuracy: 25, sampledAt: now }, now).result).toBe('OUTSIDE');
    expect(geoDecision(B, { lat: north(10), lng: B.lng, accuracy: 31, sampledAt: now }, now).result).toBe('LOW_ACCURACY');
    expect(geoDecision(B, { lat: north(10), lng: B.lng, accuracy: 10, sampledAt: now - 61_000 }, now).result).toBe('STALE');
    expect(geoDecision(B, { lat: north(10), lng: B.lng, accuracy: 10, sampledAt: now + 60_000 }, now).result).toBe('STALE');
    expect(geoDecision(B, { lat: 0, lng: 0, accuracy: 10, sampledAt: now }, now).result).toBe('INVALID');
    expect(parseSample({ lat: 'x', lng: 1, accuracy: 1, sampledAt: 1 })).toBeNull();
    expect(validCoord(91, 0)).toBe(false);
  });
});

describe('09.28 görev kuralları', () => {
  const base = { id: 'r', employeeId: 'e', title: 'Sütleri say', startsOn: '2026-12-01', endsOn: null, active: true };
  it('tek seferlik ve haftanın günleri', () => {
    expect(isoWeekday('2026-12-21')).toBe(1);
    expect(isoWeekday('2026-12-20')).toBe(7);
    expect(rulesDue([{ ...base, date: '2026-12-21', weekdays: [] }], '2026-12-21')).toHaveLength(1);
    expect(rulesDue([{ ...base, date: '2026-12-21', weekdays: [] }], '2026-12-22')).toHaveLength(0);
    const weekly = { ...base, date: null, weekdays: [1, 3] };
    expect(rulesDue([weekly], '2026-12-21')).toHaveLength(1);
    expect(rulesDue([weekly], '2026-12-22')).toHaveLength(0);
    expect(rulesDue([{ ...weekly, active: false }], '2026-12-21')).toHaveLength(0);
    expect(rulesDue([{ ...weekly, startsOn: '2026-12-22' }], '2026-12-21')).toHaveLength(0);
  });
  it('ilerleme iptalleri saymaz', () => {
    expect(taskProgress([{ status: 'DONE' }, { status: 'OPEN' }, { status: 'PROBLEM' }, { status: 'DONE' }, { status: 'CANCELLED' }])).toEqual({ done: 2, total: 4, problem: 1 });
  });
});

describe('09.27 ve 09.29', () => {
  it('bar sorumlusu önerileri; bilinmeyen görevde öneri yok', () => {
    expect(suggestResponsibilities('Bar sorumlusu').map((x) => x.kind)).toEqual(['GOODS_RECEIPT', 'STOCK_COUNT', 'WASTE']);
    expect(suggestResponsibilities('Vale')).toEqual([]);
  });
  it('takvim günü durumu', () => {
    expect(dayState([{ kind: 'WORK' }], true)).toBe('WORKING');
    expect(dayState([{ kind: 'ANNUAL_LEAVE' }], false)).toBe('LEAVE');
    expect(dayState([], false)).toBe('UNPLANNED');
    expect(dayState([{ kind: 'WORK' }], false)).toBe('PLANNED');
  });
  it('30 süt + 10 kahve beklenir, 9 kahve gelir → yalnız kahvede −1', () => {
    expect(deliveryDiff([{ name: 'Süt', expected: 30, received: 30 }, { name: 'Kahve', expected: 10, received: 9 }])).toEqual([{ name: 'Kahve', expected: 10, received: 9, diff: -1 }]);
  });
});

describe('ara 09.25: çok kısa telefon kaydı görünümleri bozmaz', () => {
  it('saniyeler içinde açılıp kapanan kayıt 0 dk sayılır, hata atmaz', async () => {
    const core = await import('../src');
    expect(core.workedMinutes('2026-12-18T11:01:05', '2026-12-18T11:01:20', 0)).toBe(0);
    expect(core.workMetrics(null, { status: 'WORKED', start: '2026-12-18T11:01:05', end: '2026-12-18T11:01:20', breakMinutes: 30 }).netMinutes).toBe(0);
    expect(core.workedMinutes('2026-12-18T09:00:00', '2026-12-18T17:00:00', 30)).toBe(450);
  });
});
