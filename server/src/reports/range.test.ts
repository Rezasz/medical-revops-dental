import { describe, expect, it } from 'vitest';
import { addDays, makeRange, median, parseDay, parseReportRange } from './range.js';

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

describe('parseReportRange', () => {
  const TODAY = '2026-11-10';

  it('the presets end today: today is one day, 7d the default, 30d and 90d', () => {
    expect(parseReportRange({}, TODAY)).toEqual(makeRange('2026-11-04', '2026-11-10'));
    expect(parseReportRange({ range: '7d' }, TODAY)).toEqual(makeRange('2026-11-04', '2026-11-10'));
    expect(parseReportRange({ range: 'today' }, TODAY)).toEqual(makeRange('2026-11-10', '2026-11-10'));
    expect(parseReportRange({ range: '30d' }, TODAY)?.days).toHaveLength(30);
    expect(parseReportRange({ range: '30d' }, TODAY)?.from).toBe('2026-10-12');
    expect(parseReportRange({ range: '90d' }, TODAY)?.days).toHaveLength(90);
    expect(parseReportRange({ range: '90d' }, TODAY)?.from).toBe('2026-08-13');
  });

  it('a custom range is from and to, 92 days at most, no earlier than 400 days ago', () => {
    expect(parseReportRange({ from: '2026-10-01', to: '2026-10-05' }, TODAY)).toEqual(makeRange('2026-10-01', '2026-10-05'));
    expect(parseReportRange({ from: '2026-10-10', to: '2026-10-10' }, TODAY)?.days).toEqual(['2026-10-10']);
    // 92 days: 2026-08-10 to 2026-11-09 inclusive
    expect(parseReportRange({ from: '2026-08-10', to: '2026-11-09' }, TODAY)?.days).toHaveLength(92);
    expect(parseReportRange({ from: '2026-08-09', to: '2026-11-09' }, TODAY)).toBeNull();
    // 400 days before 2026-11-10 is 2025-10-06
    expect(parseReportRange({ from: '2025-10-06', to: '2025-10-20' }, TODAY)?.from).toBe('2025-10-06');
    expect(parseReportRange({ from: '2025-10-05', to: '2025-10-20' }, TODAY)).toBeNull();
  });

  it('anything else is null: a lone edge, a reversed or unreal date, an unknown preset, a preset with dates', () => {
    for (const q of [
      { from: '2026-10-01' },
      { to: '2026-10-05' },
      { from: '2026-10-05', to: '2026-10-01' },
      { from: '2026-02-30', to: '2026-03-02' },
      { from: '2026-10-1', to: '2026-10-05' },
      { from: '2026-10-01T00:00:00Z', to: '2026-10-05' },
      { range: '14d' },
      { range: '' },
      { range: '7D' },
      { range: '7d', from: '2026-10-01', to: '2026-10-05' },
    ]) {
      expect(parseReportRange(q, TODAY), JSON.stringify(q)).toBeNull();
    }
  });
});
