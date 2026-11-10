import { describe, expect, it } from 'vitest';
import { addDays, localParts, weekdayOf, zonedInstant } from './time.js';

const PHX = 'America/Phoenix';

describe('local time', () => {
  // The comment on zonedInstant says what happens in a spring-forward gap; this pins it. Phoenix has no DST.
  it('a time skipped by a spring-forward gap lands before the gap west of UTC and after it east of UTC', () => {
    // Denver 2026-03-08: 02:00 MST jumps to 03:00 MDT, so 02:30 does not exist.
    const denver = zonedInstant('2026-03-08', '02:30', 'America/Denver');
    expect(denver.toISOString()).toBe('2026-03-08T08:30:00.000Z');
    expect(localParts(denver, 'America/Denver')).toMatchObject({ date: '2026-03-08', time: '01:30' });
    // London 2026-03-29: 01:00 GMT jumps to 02:00 BST, so 01:30 does not exist.
    const london = zonedInstant('2026-03-29', '01:30', 'Europe/London');
    expect(london.toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(localParts(london, 'Europe/London')).toMatchObject({ date: '2026-03-29', time: '02:30' });
    expect(zonedInstant('2026-03-08', '02:30', PHX).toISOString()).toBe('2026-03-08T09:30:00.000Z');
  });

  it('Phoenix is UTC−7 all year', () => {
    expect(zonedInstant('2026-01-15', '07:00', PHX).toISOString()).toBe('2026-01-15T14:00:00.000Z');
    expect(zonedInstant('2026-07-15', '07:00', PHX).toISOString()).toBe('2026-07-15T14:00:00.000Z');
    expect(localParts(new Date('2026-11-10T14:00:00Z'), PHX)).toEqual({ date: '2026-11-10', time: '07:00', weekday: 'tue' });
  });

  it('a daylight-saving zone works too', () => {
    expect(zonedInstant('2026-01-15', '07:00', 'America/Denver').toISOString()).toBe('2026-01-15T14:00:00.000Z');
    expect(zonedInstant('2026-07-15', '07:00', 'America/Denver').toISOString()).toBe('2026-07-15T13:00:00.000Z');
    expect(localParts(new Date('2026-07-15T13:00:00Z'), 'America/Denver')).toEqual({ date: '2026-07-15', time: '07:00', weekday: 'wed' });
  });

  it('the local date follows the zone across midnight', () => {
    expect(localParts(new Date('2026-11-11T06:59:59Z'), PHX).date).toBe('2026-11-10');
    expect(localParts(new Date('2026-11-11T07:00:00Z'), PHX)).toEqual({ date: '2026-11-11', time: '00:00', weekday: 'wed' });
  });

  it('addDays crosses months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('weekdayOf names the day', () => {
    expect(weekdayOf('2026-11-10')).toBe('tue');
    expect(weekdayOf('2026-11-15')).toBe('sun');
    expect(weekdayOf('2026-11-16')).toBe('mon');
  });
});
