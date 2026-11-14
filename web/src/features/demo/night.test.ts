import type { NightBlock, NightView } from '@contracts';
import { describe, expect, it } from 'vitest';
import { blockSentence, clockLabel, confirmText, counterLine, endLine, pipDots, PIP_KINDS, positionOf, shouldPoll } from './night';

const FROM = '2026-11-10T23:30:00.000Z'; // Tuesday 4:30 PM in Phoenix
const TO = '2026-11-11T14:00:00.000Z'; // Wednesday 7:00 AM
const zero = { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 };
const night = (over: Partial<NightView> = {}): NightView => ({
  id: 'night_a1',
  state: 'running',
  from: FROM,
  to: TO,
  at: '2026-11-11T06:15:00.000Z',
  started_at: '2026-11-10T22:00:00.000Z',
  finished_at: null,
  error: null,
  counts: { ...zero },
  pips: [],
  ...over,
});

describe('the night strip', () => {
  it('pips sit by time between dusk and dawn', () => {
    expect(positionOf(FROM, FROM, TO)).toBe(0);
    expect(positionOf(TO, FROM, TO)).toBe(1);
    // 02:45 in Phoenix is 9:15 hours of the 14:30 hour night.
    expect(positionOf('2026-11-11T09:45:00.000Z', FROM, TO)).toBeCloseTo(10.25 / 14.5, 10);
    // A time outside the night sits at the nearest end, and a night with no span sits at dusk.
    expect(positionOf('2026-11-10T20:00:00.000Z', FROM, TO)).toBe(0);
    expect(positionOf('2026-11-12T00:00:00.000Z', FROM, TO)).toBe(1);
    expect(positionOf(FROM, FROM, FROM)).toBe(0);

    const dots = pipDots(
      night({
        pips: [
          { at: '2026-11-11T00:00:00.000Z', kind: 'sent', n: 10 },
          { at: '2026-11-11T00:00:00.000Z', kind: 'reply', n: 4 },
          { at: '2026-11-11T00:00:00.000Z', kind: 'opt_out', n: 1 },
        ],
      }),
    );
    // One step, three kinds: the same place along the band, three lanes, each with its own words.
    expect(new Set(dots.map((d) => d.x)).size).toBe(1);
    expect(dots[0]?.x).toBeCloseTo(0.5 / 14.5, 10);
    expect(dots.map((d) => d.lane)).toEqual([0, 1, 4]);
    expect(dots.map((d) => d.title)).toEqual(['5:00 PM · 10 texts sent', '5:00 PM · 4 replies', '5:00 PM · 1 opted out']);
    expect(new Set(dots.map((d) => d.key)).size).toBe(3);
    expect(PIP_KINDS).toHaveLength(6);
  });

  it('the counter line leaves out zeros', () => {
    expect(counterLine(zero)).toBe('');
    expect(counterLine({ sent: 42, reply: 7, booked: 4, handoff: 1, opt_out: 1, job: 2 })).toBe('42 texts sent · 7 replies · 4 booked · 1 handed to staff · 1 opted out');
    expect(counterLine({ ...zero, sent: 1, reply: 1 })).toBe('1 text sent · 1 reply');
    expect(counterLine({ ...zero, booked: 2 })).toBe('2 booked');
    expect(counterLine({ ...zero, job: 3 })).toBe('');
  });

  it('reads the demo clock and the confirm in practice time', () => {
    expect(clockLabel(FROM)).toBe('4:30 PM');
    expect(clockLabel(TO)).toBe('7:00 AM');
    expect(confirmText(FROM, TO)).toBe('Play the night? Demo time jumps to Tue, Nov 10, 4:30 PM and runs to Wed, Nov 11, 7:00 AM. Messages go to the demo systems only. Only Reset demo undoes it.');
  });
});

describe('what the panel says', () => {
  it('each block reads as a sentence', () => {
    const blocks: NightBlock[] = ['no_llm', 'no_mocks', 'running', 'history_running', 'reset_running', 'outreach_paused', 'demo_time_limit'];
    expect(blocks.map(blockSentence)).toEqual([
      'Play the night needs a language model key. It never runs on a scripted model.',
      'Play the night needs the demo systems to be connected.',
      'A night is already playing.',
      'Demo history is being written. Play the night when it is done.',
      'The demo is being reset. Try again when it finishes.',
      'Outreach is paused. Resume it before playing the night.',
      'Demo time is near 30 days ahead. Reset the demo first.',
    ]);
    for (const b of blocks) expect(blockSentence(b)).toMatch(/^[A-Z].*\.$/);
    expect(new Set(blocks.map(blockSentence)).size).toBe(7);
  });

  it('ends each state in its own words, and polls only while it runs', () => {
    expect(endLine(night())).toBeNull();
    expect(endLine(night({ state: 'done', at: TO, finished_at: '2026-11-10T22:01:00.000Z' }))).toBe('Good morning. The night is over.');
    expect(endLine(night({ state: 'failed', error: 'MocksAdminError', at: '2026-11-11T02:00:00.000Z' }))).toBe('The night stopped at 7:00 PM. The demo systems did not answer.');
    expect(endLine(night({ state: 'failed', error: 'NightTimeout', at: '2026-11-11T02:00:00.000Z' }))).toBe('The night stopped at 7:00 PM. It ran past its 20 minute limit.');
    expect(endLine(night({ state: 'failed', error: 'TypeError', at: '2026-11-11T02:00:00.000Z' }))).toBe('The night stopped at 7:00 PM. Something unexpected went wrong.');
    expect(endLine(night({ state: 'interrupted', at: '2026-11-11T02:00:00.000Z' }))).toBe('The night was interrupted at 7:00 PM. Play it again to carry on.');
    expect(shouldPoll(null)).toBe(false);
    expect(shouldPoll(night())).toBe(true);
    for (const state of ['done', 'failed', 'interrupted'] as const) expect(shouldPoll(night({ state }))).toBe(false);
  });
});
