import { describe, expect, it } from 'vitest';
import { addDays, makeRange, median, parseDay } from './range.js';

describe('makeRange', () => {
  it('a practice day runs from 07:00Z to 07:00Z the next day', () => {
    const r = makeRange('2026-10-24', '2026-10-24');
    expect(r.start).toBe('2026-10-24T07:00:00.000Z');
    expect(r.end).toBe('2026-10-25T07:00:00.000Z');
    expect(r.days).toEqual(['2026-10-24']);
  });

  it('Phoenix has no daylight saving: a January day has the same edges', () => {
    const r = makeRange('2027-01-15', '2027-01-15');
    expect(r.start).toBe('2027-01-15T07:00:00.000Z');
    expect(r.end).toBe('2027-01-16T07:00:00.000Z');
  });

  it('previous period is the same number of days immediately before from', () => {
    const r = makeRange('2026-10-10', '2026-10-16');
    expect(r.days).toHaveLength(7);
    expect(r.prev_from).toBe('2026-10-03');
    expect(r.prev_to).toBe('2026-10-09');
    expect(r.prevEnd).toBe(r.start);
  });

  it('crosses month and year boundaries', () => {
    const r = makeRange('2027-01-01', '2027-01-03');
    expect(r.prev_from).toBe('2026-12-29');
    expect(r.prev_to).toBe('2026-12-31');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
});

describe('parseDay', () => {
  it('accepts real dates only', () => {
    expect(parseDay('2026-02-28')).toBe('2026-02-28');
    expect(parseDay('2026-02-30')).toBeNull();
    expect(parseDay('2026-2-3')).toBeNull();
    expect(parseDay('2026-10-24T00:00:00Z')).toBeNull();
  });
});

describe('median', () => {
  it('odd count: the middle value', () => expect(median([9, 1, 5])).toBe(5));
  it('even count: mean of the two middles', () => expect(median([10, 2, 4, 8])).toBe(6));
  it('single value', () => expect(median([7])).toBe(7));
  it('empty: null', () => expect(median([])).toBeNull());
  it('does not mutate its input', () => {
    const v = [3, 1, 2];
    median(v);
    expect(v).toEqual([3, 1, 2]);
  });
});
