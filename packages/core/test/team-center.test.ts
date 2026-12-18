import { describe, expect, it } from 'vitest';
import { buildTeamAlerts, dayCoverage, groupFromStart, presence, teamCounters, validateNeed } from '../src';

const W = (start: string, end: string, extra: Partial<{ breakMinutes: number; breakStart: string | null }> = {}) => ({ kind: 'WORK', startsAt: start, endsAt: end, breakMinutes: extra.breakMinutes ?? 0, breakStart: extra.breakStart ?? null });

describe('09.32 vardiya grubu', () => {
  it('başlangıç saatine göre sabah/ara/akşam/gece, saatsiz özel', () => {
    expect(groupFromStart('08:00')).toBe('MORNING');
    expect(groupFromStart('12:00')).toBe('MID');
    expect(groupFromStart('16:00')).toBe('EVENING');
    expect(groupFromStart('22:00')).toBe('NIGHT');
    expect(groupFromStart('02:00')).toBe('NIGHT');
    expect(groupFromStart(null)).toBe('CUSTOM');
  });
});

describe('09.32 kişinin anlık durumu (planlanan ≠ gerçekleşen)', () => {
  const day = '2026-12-18';
  const shift = [W(`${day}T08:00:00`, `${day}T16:00:00`, { breakMinutes: 30, breakStart: `${day}T12:00:00` })];
  it('vardiya başlamadan önce ve tolerans içinde: henüz başlamadı', () => {
    expect(presence({ now: `${day}T07:30:00`, graceMinutes: 10, shifts: shift, record: null }).status).toBe('NOT_STARTED');
    expect(presence({ now: `${day}T08:09:00`, graceMinutes: 10, shifts: shift, record: null }).status).toBe('NOT_STARTED');
  });
  it('tolerans geçti ve giriş yok: gecikiyor (geç kalan); vardiya bitti ve giriş yok: gelmedi', () => {
    const p = presence({ now: `${day}T08:25:00`, graceMinutes: 10, shifts: shift, record: null });
    expect(p).toMatchObject({ status: 'LATE', late: true, lateMinutes: 25 });
    expect(presence({ now: `${day}T16:30:00`, graceMinutes: 10, shifts: shift, record: null }).status).toBe('ABSENT');
  });
  it('geç giriş yapan mesaide ve geç kalan; planlanan mola saati gelse de gerçek mola yoksa mesaide (09.33)', () => {
    const r = { status: 'STARTED', actualStart: `${day}T08:20:00`, actualEnd: null };
    expect(presence({ now: `${day}T10:00:00`, graceMinutes: 10, shifts: shift, record: r })).toMatchObject({ status: 'WORKING', late: true, lateMinutes: 20 });
    expect(presence({ now: `${day}T12:10:00`, graceMinutes: 10, shifts: shift, record: r }).status).toBe('WORKING');
    expect(presence({ now: `${day}T12:10:00`, graceMinutes: 10, shifts: shift, record: { ...r, breakOpenSince: `${day}T12:00:00` } }).status).toBe('ON_BREAK');
    expect(presence({ now: `${day}T15:00:00`, graceMinutes: 10, shifts: shift, record: { ...r, actualEnd: `${day}T14:00:00`, status: 'WORKED' } }).status).toBe('DONE');
  });
  it('izin, rapor ve haftalık izin ayrı; plansız giriş ayrı', () => {
    expect(presence({ now: `${day}T10:00:00`, graceMinutes: 10, shifts: [{ kind: 'ANNUAL_LEAVE', startsAt: null, endsAt: null, breakMinutes: 0, breakStart: null }], record: null }).status).toBe('ON_LEAVE');
    expect(presence({ now: `${day}T10:00:00`, graceMinutes: 10, shifts: [{ kind: 'SICK_LEAVE', startsAt: null, endsAt: null, breakMinutes: 0, breakStart: null }], record: null }).status).toBe('SICK');
    expect(presence({ now: `${day}T10:00:00`, graceMinutes: 10, shifts: [{ kind: 'WEEKLY_OFF', startsAt: null, endsAt: null, breakMinutes: 0, breakStart: null }], record: null }).status).toBe('WEEKLY_OFF');
    expect(presence({ now: `${day}T10:00:00`, graceMinutes: 10, shifts: [], record: { status: 'STARTED', actualStart: `${day}T09:00:00`, actualEnd: null } }).status).toBe('UNPLANNED_WORKING');
    expect(presence({ now: `${day}T10:00:00`, graceMinutes: 10, shifts: [], record: null }).status).toBe('NOT_PLANNED');
  });
  it('gece yarısını geçen vardiya: ertesi gün 01:00 hâlâ mesaide, 03:00 sonrası giriş yoksa gelmedi', () => {
    const night = [W(`${day}T18:00:00`, '2026-12-19T02:00:00')];
    const r = { status: 'STARTED', actualStart: `${day}T18:02:00`, actualEnd: null };
    expect(presence({ now: '2026-12-19T01:00:00', graceMinutes: 10, shifts: night, record: r })).toMatchObject({ status: 'WORKING', late: false });
    expect(presence({ now: '2026-12-19T01:00:00', graceMinutes: 10, shifts: night, record: null }).status).toBe('LATE');
    expect(presence({ now: '2026-12-19T03:00:00', graceMinutes: 10, shifts: night, record: null }).status).toBe('ABSENT');
  });
});

describe('09.32 ekip sayaçları', () => {
  it('kişi tek durumda sayılır; başka şubeye giden ve gelen ayrı', () => {
    const c = teamCounters(
      [
        { status: 'WORKING', late: true, plannedHere: true },
        { status: 'ON_LEAVE', late: false, plannedHere: false },
        { status: 'SICK', late: false, plannedHere: false },
        { status: 'AWAY', late: false, plannedHere: false },
        { status: 'LATE', late: true, plannedHere: true },
        { status: 'ABSENT', late: true, plannedHere: true },
      ],
      [{ status: 'WORKING', late: false }],
    );
    expect(c).toMatchObject({ headcount: 6, plannedToday: 4, working: 2, late: 2, absent: 1, onLeave: 1, sick: 1, away: 1, visiting: 1 });
  });
});

describe('09.32 departman bazlı ihtiyaç', () => {
  it('görev veya departmandan tam olarak biri seçilmeli', () => {
    expect(validateNeed({ scope: 'WEEKDAY', start: '08:00', end: '16:00', count: 1 })).toMatch(/Görev veya departman/);
    expect(validateNeed({ scope: 'WEEKDAY', jobRoleId: 'r', departmentId: 'd', start: '08:00', end: '16:00', count: 1 })).toMatch(/Görev veya departman/);
    expect(validateNeed({ scope: 'WEEKDAY', departmentId: 'd', start: '08:00', end: '16:00', count: 1 })).toBeNull();
  });
  it('aynı kişi aynı dilimde bir departmanda sayılır; geçici başka departmana verilen kişi eski departmanında sayılmaz', () => {
    const rules = [
      { id: '1', scope: 'WEEKDAY' as const, departmentId: 'bar', start: '08:00', end: '12:00', count: 2 },
      { id: '2', scope: 'WEEKDAY' as const, departmentId: 'salon', start: '08:00', end: '12:00', count: 1 },
    ];
    const shifts = [
      { employeeId: 'a', jobRoleId: 'barista', departmentId: 'bar', start: 480, end: 720, breakMinutes: 0 },
      { employeeId: 'b', jobRoleId: 'barista', departmentId: 'salon', start: 480, end: 720, breakMinutes: 0 },
    ];
    const c = dayCoverage('2026-12-18', rules, shifts);
    const bar = c.ranges.find((r) => r.departmentId === 'bar')!;
    const salon = c.ranges.find((r) => r.departmentId === 'salon')!;
    expect(bar).toMatchObject({ need: 2, planned: 1, gap: 1, status: 'SHORT', jobRoleId: null });
    expect(salon).toMatchObject({ need: 1, planned: 1, status: 'OK' });
  });
});

describe('09.32 akıllı uyarılar', () => {
  const base = { now: '2026-12-18T10:00:00', shortages: [], critical: [], tasksOnLeave: [], tomorrow: { date: '2026-12-19', ready: true }, closerDefined: true, openDeliveries: [] };
  it('giriş yapmayan, unutulan çıkış, sorumlusuz kritik iş, izinli sorumlu ve izinliye görev', () => {
    const a = buildTeamAlerts({
      ...base,
      now: '2026-12-18T18:30:00',
      people: [
        { id: 'a', name: 'Ali', status: 'LATE', plannedEnd: '2026-12-18T22:00:00', recordOpen: false },
        { id: 'b', name: 'Banu', status: 'WORKING', plannedEnd: '2026-12-18T16:00:00', recordOpen: true },
        { id: 'c', name: 'Can', status: 'ON_LEAVE', plannedEnd: null, recordOpen: false },
      ],
      critical: [
        { name: 'Açılış sorumlusu', kind: 'OPENING', holders: [] },
        { name: 'Kasa sorumlusu', kind: 'CASH', holders: [{ id: 'c', name: 'Can' }] },
      ],
      tasksOnLeave: [{ id: 't1', title: 'Vitrin temizliği', employeeName: 'Can' }],
      tomorrow: { date: '2026-12-19', ready: false },
      closerDefined: false,
      openDeliveries: [{ id: 'd1', no: 'SV-000001' }],
    });
    const kinds = a.map((x) => x.kind).sort();
    expect(kinds).toEqual(['CRITICAL_HOLDER_AWAY', 'CRITICAL_UNOWNED', 'DELIVERY_OPEN', 'FORGOT_CLOCK_OUT', 'NO_CLOSER', 'NO_SHOW', 'TASK_ON_LEAVE', 'TOMORROW_NOT_READY']);
    expect(a[0].severity).toBe('critical');
  });
  it('aynı durum tekrar üretilmez: anahtar tekil', () => {
    const people = [{ id: 'a', name: 'Ali', status: 'LATE' as const, plannedEnd: '2026-12-18T22:00:00', recordOpen: false }];
    const a = buildTeamAlerts({ ...base, people: [...people, ...people], shortages: [{ targetKey: 'D:bar', label: 'Bar', start: '08:00', end: '12:00', gap: 1 }, { targetKey: 'D:bar', label: 'Bar', start: '08:00', end: '12:00', gap: 1 }] });
    expect(a.map((x) => x.key).sort()).toEqual(['DEPT_SHORT:D:bar:08:00', 'NO_SHOW:a']);
    const b = buildTeamAlerts({ ...base, people, shortages: [{ targetKey: 'D:bar', label: 'Bar', start: '08:00', end: '12:00', gap: 1 }] });
    expect(b.map((x) => x.key)).toEqual(a.map((x) => x.key));
  });
});
