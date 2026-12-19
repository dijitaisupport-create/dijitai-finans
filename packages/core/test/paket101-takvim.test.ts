import { describe, expect, it } from 'vitest';
import { inNeedRange, needRangeNotEnded } from '../src/staffing';

describe('inNeedRange (Paket 10.1 takvim düzeltmesi)', () => {
  it('gece yarısını geçen aralıkta ve gün sonunda doğru', () => {
    expect(inNeedRange({ start: '22:45', end: '01:45' }, '23:57')).toBe(true);
    expect(inNeedRange({ start: '22:45', end: '01:45' }, '22:30')).toBe(false);
    expect(inNeedRange({ start: '08:00', end: '24:00' }, '23:59')).toBe(true);
    expect(inNeedRange({ start: '08:00', end: '10:00' }, '10:00')).toBe(false);
    expect(inNeedRange({ start: '08:00', end: '10:00' }, '08:00')).toBe(true);
  });
});

describe('needRangeNotEnded', () => {
  it('gece yarısını geçen aralık 23:57de bitmemiş sayılır', () => {
    expect(needRangeNotEnded({ start: '22:45', end: '01:45' }, '23:57')).toBe(true);
    expect(needRangeNotEnded({ start: '08:00', end: '10:00' }, '10:00')).toBe(false);
    expect(needRangeNotEnded({ start: '08:00', end: '24:00' }, '23:59')).toBe(true);
  });
});
