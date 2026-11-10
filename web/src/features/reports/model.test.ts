import { describe, expect, it } from 'vitest';
import {
  BRAND,
  customRangeError,
  dayLabel,
  deltaView,
  funnelBars,
  leaderboard,
  perDayChart,
  presetRange,
  ringData,
  sourceSlices,
} from './model';

describe('presetRange', () => {
  it('today is one practice day', () => {
    expect(presetRange('today', '2026-10-24')).toEqual({ from: '2026-10-24', to: '2026-10-24' });
  });
  it('7d and 30d end today and include it', () => {
    expect(presetRange('7d', '2026-10-24')).toEqual({ from: '2026-10-18', to: '2026-10-24' });
    expect(presetRange('30d', '2026-10-24')).toEqual({ from: '2026-09-25', to: '2026-10-24' });
  });
  it('crosses a year boundary', () => {
    expect(presetRange('7d', '2027-01-03')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
  });
});

describe('customRangeError', () => {
  it('accepts a normal range and a single day', () => {
    expect(customRangeError('2026-10-01', '2026-10-24')).toBeNull();
    expect(customRangeError('2026-10-01', '2026-10-01')).toBeNull();
  });
  it('asks for both dates', () => {
    expect(customRangeError('', '2026-10-01')).toBe('Pick both dates');
    expect(customRangeError('2026-10-01', '')).toBe('Pick both dates');
  });
  it('rejects start after end', () => {
    expect(customRangeError('2026-10-02', '2026-10-01')).toBe('The start is after the end');
  });
  it('allows 366 days and rejects 367', () => {
    expect(customRangeError('2026-01-01', '2027-01-01')).toBeNull();
    expect(customRangeError('2026-01-01', '2027-01-02')).toBe('Pick at most 366 days');
  });
});

describe('deltaView', () => {
  it('shows an up arrow and percent when the figure grew', () => {
    expect(deltaView(15, 10)).toEqual({ arrow: '↑', text: '50%', tone: 'good' });
  });
  it('shows a down arrow when it fell', () => {
    expect(deltaView(5, 10)).toEqual({ arrow: '↓', text: '50%', tone: 'bad' });
  });
  it('flips the tone for figures where lower is better', () => {
    expect(deltaView(5, 10, 'down')).toEqual({ arrow: '↓', text: '50%', tone: 'good' });
    expect(deltaView(15, 10, 'down')).toEqual({ arrow: '↑', text: '50%', tone: 'bad' });
  });
  it('is neutral with no previous value, a zero previous, or no current value', () => {
    const neutral = { arrow: '', text: '–', tone: 'neutral' };
    expect(deltaView(5, null)).toEqual(neutral);
    expect(deltaView(5, 0)).toEqual(neutral);
    expect(deltaView(null, 5)).toEqual(neutral);
  });
  it('is neutral when nothing changed or the change rounds to zero', () => {
    expect(deltaView(10, 10)).toEqual({ arrow: '', text: '0%', tone: 'neutral' });
    expect(deltaView(1000, 1001)).toEqual({ arrow: '', text: '0%', tone: 'neutral' });
  });
});

describe('chart shaping', () => {
  it('dayLabel writes day and month', () => {
    expect(dayLabel('2026-10-05')).toBe('5 Oct');
  });

  it('perDayChart keeps every day and adds the label', () => {
    const rows = perDayChart([
      { date: '2026-10-10', leads: 2, qualified: 1 },
      { date: '2026-10-11', leads: 0, qualified: 0 },
    ]);
    expect(rows).toEqual([
      { date: '2026-10-10', label: '10 Oct', leads: 2, qualified: 1 },
      { date: '2026-10-11', label: '11 Oct', leads: 0, qualified: 0 },
    ]);
  });

  it('sourceSlices drops empty sources and carries brand colours and labels', () => {
    const slices = sourceSlices([
      { source: 'bayut', count: 3 },
      { source: 'propertyfinder', count: 0 },
      { source: 'whatsapp', count: 1 },
    ]);
    expect(slices.map((s) => [s.key, s.label, s.value])).toEqual([
      ['bayut', 'Bayut', 3],
      ['whatsapp', 'WhatsApp', 1],
    ]);
    expect(new Set(slices.map((s) => s.color)).size).toBe(2);
  });

  it('funnelBars gives each stage its share of the first stage', () => {
    const bars = funnelBars([
      { stage: 'new', count: 8 },
      { stage: 'chatting', count: 4 },
      { stage: 'qualified', count: 2 },
    ]);
    expect(bars.map((b) => [b.label, b.count, b.share])).toEqual([
      ['New', 8, 1],
      ['Chatting', 4, 0.5],
      ['Qualified', 2, 0.25],
    ]);
  });

  it('funnelBars has a zero share when the first stage is empty', () => {
    expect(funnelBars([{ stage: 'new', count: 0 }])[0]?.share).toBe(0);
  });

  it('leaderboard ranks by contacted + viewing + won, uses first names and keeps the top 8', () => {
    const row = (id: number, name: string, contacted: number, viewing: number, won: number) => ({
      agent_id: id,
      name,
      assigned: 0,
      contacted,
      viewing,
      won,
      lost: 0,
      open: 0,
      close_rate: null,
      median_handover_to_contacted_s: null,
      oldest_uncontacted_age_s: null,
    });
    const rows = [row(1, 'Alice Adams', 1, 0, 0), row(2, 'Bob Brown', 3, 2, 1), ...Array.from({ length: 9 }, (_, i) => row(10 + i, `Zed${i} Z`, 0, 0, 0))];
    const board = leaderboard(rows);
    expect(board).toHaveLength(8);
    expect(board[0]).toEqual({ id: 2, name: 'Bob', contacted: 3, viewing: 2, won: 1 });
    expect(board[1]?.name).toBe('Alice');
  });

  it('ringData splits the ring into rate and rest, and is empty without a rate', () => {
    expect(ringData(0.25)).toEqual([
      { name: 'won', value: 0.25, color: BRAND.success },
      { name: 'rest', value: 0.75, color: BRAND.border },
    ]);
    expect(ringData(null)).toEqual([{ name: 'rest', value: 1, color: BRAND.border }]);
  });
});
