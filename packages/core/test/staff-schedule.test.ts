import { describe, expect, it } from 'vitest';
import { conflictsFor, copyWeek, fromTemplate, isoDow, netMinutes, shiftTimes, timesheet, weekStartOf, weeklyTotals, workMetrics, type PlannedShift } from '../src';

const H = 'haliç';
const M = 'maçka';
const w = (employeeId: string, branchId: string, date: string, s: string, e: string, br = 0): PlannedShift => ({ employeeId, branchId, workDate: date, kind: 'WORK', ...shiftTimes(date, s, e), breakMinutes: br });

describe('Paket 09.10 vardiya hesapları', () => {
  it('hafta pazartesiden başlar; gün numarası 1=Pzt', () => {
    expect(weekStartOf('2026-12-17')).toBe('2026-12-14');
    expect(weekStartOf('2026-12-20')).toBe('2026-12-14');
    expect(weekStartOf('2026-12-21')).toBe('2026-12-21');
    expect(isoDow('2026-12-20')).toBe(7);
  });

  it('gece yarısını geçen vardiya: 16:00–00:00 ve 20:00–02:00 doğru süre ve ertesi gün bitiş', () => {
    expect(shiftTimes('2026-12-16', '16:00', '00:00')).toEqual({ startsAt: '2026-12-16T16:00:00', endsAt: '2026-12-17T00:00:00' });
    const n = shiftTimes('2026-12-16', '20:00', '02:00');
    expect(n.endsAt).toBe('2026-12-17T02:00:00');
    expect(netMinutes(n.startsAt, n.endsAt, 30)).toBe(330);
    expect(() => shiftTimes('2026-12-16', '06:00', '23:30')).toThrow(/16 saat/);
  });

  it('aynı personele çakışan vardiya ve şubeler arası çakışma engellenir; geçici görevlendirme farklı saatte serbest', () => {
    const ex = [w('ali', H, '2026-12-16', '08:00', '16:00')];
    const c = conflictsFor(w('ali', M, '2026-12-16', '12:00', '20:00'), ex, (b) => (b === H ? 'Haliç şubesinde' : 'başka şubede'));
    expect(c[0]).toMatchObject({ code: 'OVERLAP', otherBranchId: H });
    expect(c[0].message).toMatch(/Haliç/);
    expect(conflictsFor(w('ali', M, '2026-12-16', '16:00', '22:00'), ex)).toEqual([]); // uç uca: çakışma yok
    expect(conflictsFor(w('veli', H, '2026-12-16', '08:00', '16:00'), ex)).toEqual([]);
    // Gece yarısını geçen vardiya ertesi sabahla çakışır
    const night = [w('ali', H, '2026-12-16', '20:00', '02:00')];
    expect(conflictsFor(w('ali', M, '2026-12-17', '01:00', '09:00'), night)[0].code).toBe('OVERLAP');
  });

  it('izinli personele vardiya verilemez; çalışması olan güne izin yazılamaz', () => {
    const leave: PlannedShift = { employeeId: 'ali', branchId: H, workDate: '2026-12-18', kind: 'WEEKLY_OFF', startsAt: null, endsAt: null, breakMinutes: 0 };
    expect(conflictsFor(w('ali', H, '2026-12-18', '08:00', '16:00'), [leave])[0].code).toBe('ON_LEAVE');
    expect(conflictsFor({ ...leave, kind: 'ANNUAL_LEAVE', workDate: '2026-12-16' }, [w('ali', H, '2026-12-16', '08:00', '16:00')])[0].code).toBe('HAS_WORK');
  });

  it('geçen hafta kopyalanır (7 gün ileri, gece vardiyası dahil); haftalık toplam ve hedef farkı', () => {
    const last = [w('ali', H, '2026-12-14', '08:00', '16:00', 30), w('ali', H, '2026-12-15', '16:00', '00:00', 30), { employeeId: 'ali', branchId: H, workDate: '2026-12-16', kind: 'WEEKLY_OFF' as const, startsAt: null, endsAt: null, breakMinutes: 0 }];
    const next = copyWeek(last);
    expect(next.map((r) => [r.workDate, r.startsAt, r.endsAt])).toEqual([['2026-12-21', '2026-12-21T08:00:00', '2026-12-21T16:00:00'], ['2026-12-22', '2026-12-22T16:00:00', '2026-12-23T00:00:00'], ['2026-12-23', null, null]]);
    const t = weeklyTotals(next, { ali: 900 });
    expect(t.ali).toMatchObject({ minutes: 900, days: 2, leaveDays: 1, overTarget: 0 });
    // Bölünmüş vardiya: aynı güne iki satır
    const split = [w('veli', H, '2026-12-21', '08:00', '12:00'), w('veli', H, '2026-12-21', '17:00', '21:00')];
    expect(conflictsFor(split[1], [split[0]])).toEqual([]);
    expect(weeklyTotals(split).veli).toMatchObject({ minutes: 480, days: 1 });
  });

  it('şablondan satır; özel çalışmada saat zorunlu', () => {
    expect(fromTemplate({ kind: 'WORK', startTime: '16:00', endTime: '00:00', breakMinutes: 30 }, '2026-12-21')).toMatchObject({ endsAt: '2026-12-22T00:00:00', breakMinutes: 30 });
    expect(() => fromTemplate({ kind: 'WORK', startTime: null, endTime: null, breakMinutes: 0 }, '2026-12-21')).toThrow(/Özel/);
    expect(fromTemplate({ kind: 'ANNUAL_LEAVE', startTime: null, endTime: null, breakMinutes: 0 }, '2026-12-21')).toMatchObject({ kind: 'ANNUAL_LEAVE', startsAt: null });
  });
});

describe('Paket 09.12 puantaj', () => {
  const p = { ...shiftTimes('2026-12-16', '08:00', '16:00'), breakMinutes: 30 };
  it('geç kalma, erken çıkış, net süre; teyitsiz vardiya çalışılmış sayılmaz', () => {
    const m = workMetrics(p, { status: 'WORKED', start: '2026-12-16T08:20:00', end: '2026-12-16T15:30:00', breakMinutes: 30 });
    expect(m).toMatchObject({ netMinutes: 400, lateMinutes: 20, earlyLeaveMinutes: 30, plannedMinutes: 450, overPlanMinutes: 0 });
    expect(workMetrics(p, { status: 'WORKED', start: '2026-12-16T08:04:00', end: '2026-12-16T16:00:00', breakMinutes: 30 }).lateMinutes).toBe(0);
    expect(workMetrics(p, null)).toMatchObject({ netMinutes: null, plannedMinutes: 450 });
    const ts = timesheet(
      [
        { employeeId: 'ali', planned: p, actual: { status: 'WORKED', start: '2026-12-16T08:20:00', end: '2026-12-16T17:00:00', breakMinutes: 30 } },
        { employeeId: 'ali', planned: { ...shiftTimes('2026-12-17', '08:00', '16:00'), breakMinutes: 30 }, actual: null },
        { employeeId: 'ali', planned: { ...shiftTimes('2026-12-18', '08:00', '16:00'), breakMinutes: 30 }, actual: { status: 'ABSENT', start: null, end: null, breakMinutes: 0 } },
        { employeeId: 'ali', planned: null, actual: null, leaveKind: true },
      ],
      { ali: 420 },
      1,
    );
    expect(ts[0]).toMatchObject({ plannedMinutes: 1350, workedMinutes: 490, unconfirmed: 1, lateCount: 1, lateMinutes: 20, absentDays: 1, leaveDays: 1, target: 420, overTarget: 70 });
  });
});
