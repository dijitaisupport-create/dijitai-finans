import { describe, expect, it } from 'vitest';
import { breakSummary, breakWithinRecord, buildTeamAlerts, hourlyLeaveError, leaveShiftKind, normalizeBreakClaim, plannedBreakMinutes } from '../src';

const d = '2026-12-18';
describe('09.33 gerçek mola hesapları', () => {
  it('başlangıç ve bitiş süreleri; açık mola şimdiye kadar sayılır; planlanan hak ve aşım ayrı', () => {
    const s = breakSummary([{ startedAt: `${d}T10:00:00`, endedAt: `${d}T10:15:30` }, { startedAt: `${d}T13:00:00`, endedAt: null }], `${d}T13:20:00`, 30);
    expect(s).toMatchObject({ openSince: `${d}T13:00:00`, currentMinutes: 20, closedMinutes: 15, totalMinutes: 35, count: 2, plannedMinutes: 30, remainingMinutes: 0, overMinutes: 5 });
  });
  it('planlanan mola gerçekleşmiş sayılmaz: mola kaydı yoksa toplam 0, kalan hak planlanan kadar', () => {
    expect(breakSummary([], `${d}T15:00:00`, 45)).toMatchObject({ totalMinutes: 0, remainingMinutes: 45, overMinutes: 0, openSince: null });
    expect(breakSummary([], `${d}T15:00:00`, 0)).toMatchObject({ remainingMinutes: null, overMinutes: 0 });
  });
  it('gece yarısını geçen mola tek parça: 23:50–00:20 = 30 dk', () => {
    const c = normalizeBreakClaim(d, '23:50', '00:20');
    expect(c).toEqual({ start: `${d}T23:50:00`, end: '2026-12-19T00:20:00' });
    expect(breakSummary([{ startedAt: c.start, endedAt: c.end }], '2026-12-19T01:00:00', 30).totalMinutes).toBe(30);
  });
  it('mola mesai aralığında olmalı', () => {
    const rec = { start: `${d}T08:00:00`, end: `${d}T16:00:00` };
    expect(breakWithinRecord({ start: `${d}T07:50:00`, end: `${d}T08:10:00` }, rec, `${d}T17:00:00`)).toMatch(/önce/);
    expect(breakWithinRecord({ start: `${d}T15:50:00`, end: `${d}T16:10:00` }, rec, `${d}T17:00:00`)).toMatch(/sonra/);
    expect(breakWithinRecord({ start: `${d}T12:00:00`, end: `${d}T12:30:00` }, rec, `${d}T17:00:00`)).toBeNull();
    expect(breakWithinRecord({ start: `${d}T12:00:00`, end: `${d}T12:30:00` }, { start: rec.start, end: null }, `${d}T12:10:00`)).toMatch(/henüz/);
  });
  it('planlanan mola vardiyalardan toplanır, izin satırları sayılmaz', () => {
    expect(plannedBreakMinutes([{ kind: 'WORK', breakMinutes: 30 }, { kind: 'WORK', breakMinutes: 15 }, { kind: 'ANNUAL_LEAVE', breakMinutes: 60 }])).toBe(45);
  });
});

describe('09.33 mola ve izin uyarıları', () => {
  const base = { now: `${d}T13:00:00`, people: [], shortages: [], critical: [], tasksOnLeave: [], tomorrow: { date: '2026-12-19', ready: true }, closerDefined: true, openDeliveries: [] };
  it('aşım bilgilendirme, unutulan mola dikkat, mola kaynaklı eksik ve çok kişi molada; anahtarlar tekil', () => {
    const a = buildTeamAlerts({
      ...base,
      openBreaks: [
        { id: 'a', name: 'Ayşe', since: `${d}T12:30:00`, minutes: 30, plannedMinutes: 20, todayMinutes: 30 },
        { id: 'b', name: 'Can', since: `${d}T10:00:00`, minutes: 180, plannedMinutes: 30, todayMinutes: 180 },
        { id: 'c', name: 'Ece', since: `${d}T12:55:00`, minutes: 5, plannedMinutes: 30, todayMinutes: 5 },
      ],
      breakShortages: [{ targetKey: 'D:bar', label: 'Bar', need: 2, actual: 1, onBreak: 1 }],
      maxConcurrentBreaks: 2,
      pendingLeaves: [{ id: 'l1', name: 'Ayşe', from: '2026-12-24', to: '2026-12-25' }],
      leaveConflicts: [{ id: 'e1', name: 'Deniz', date: '2026-12-20' }],
    });
    const by = (k: string) => a.find((x) => x.kind === k);
    expect(by('BREAK_OVER')).toMatchObject({ severity: 'info', refId: 'a' });
    expect(by('BREAK_OVER')!.detail).toMatch(/kesinti veya disiplin işlemi oluşturmaz/);
    expect(by('BREAK_FORGOTTEN')).toMatchObject({ severity: 'warning', refId: 'b' });
    expect(by('BREAK_DEPT_SHORT')!.title).toMatch(/1 kişi eksik/);
    expect(by('MANY_ON_BREAK')!.title).toMatch(/3 kişi/);
    expect(by('LEAVE_PENDING')).toMatchObject({ severity: 'info', action: 'LEAVES' });
    expect(by('LEAVE_SHIFT_CONFLICT')).toMatchObject({ severity: 'warning', action: 'SCHEDULE' });
    expect(a.filter((x) => x.refId === 'c')).toHaveLength(0);
    expect(new Set(a.map((x) => x.key)).size).toBe(a.length);
    // önem sırası: kritik → dikkat → bilgilendirme
    const order = a.map((x) => ({ critical: 0, warning: 1, info: 2 })[x.severity]);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });
  it('başka şubeden geçici gelen ve giriş yapmayan kişi ayrı uyarı', () => {
    const a = buildTeamAlerts({ ...base, people: [{ id: 'v', name: 'Veli', status: 'LATE', plannedEnd: `${d}T18:00:00`, recordOpen: false, visitingFrom: 'Kafe Park' }] });
    expect(a.map((x) => x.kind)).toEqual(['VISITOR_NO_CLOCK']);
  });
});

describe('09.33 izin türleri', () => {
  it('vardiya karşılığı: mazeret, ücretsiz ve diğer programda "Diğer izin"', () => {
    expect(leaveShiftKind('ANNUAL_LEAVE')).toBe('ANNUAL_LEAVE');
    expect(leaveShiftKind('SICK_LEAVE')).toBe('SICK_LEAVE');
    expect(leaveShiftKind('WEEKLY_OFF')).toBe('WEEKLY_OFF');
    expect(leaveShiftKind('EXCUSE_LEAVE')).toBe('OTHER_LEAVE');
    expect(leaveShiftKind('UNPAID_LEAVE')).toBe('OTHER_LEAVE');
  });
  it('saatlik izin yalnız uygun türde ve tek gün', () => {
    expect(hourlyLeaveError('EXCUSE_LEAVE', d, d, '14:00', '16:00')).toBeNull();
    expect(hourlyLeaveError('ANNUAL_LEAVE', d, d, '14:00', '16:00')).toMatch(/saatlik alınamaz/);
    expect(hourlyLeaveError('EXCUSE_LEAVE', d, '2026-12-19', '14:00', '16:00')).toMatch(/tek gün/);
    expect(hourlyLeaveError('EXCUSE_LEAVE', d, d, '16:00', '14:00')).toMatch(/sonra/);
    expect(hourlyLeaveError('EXCUSE_LEAVE', d, d, null, null)).toBeNull();
  });
});
