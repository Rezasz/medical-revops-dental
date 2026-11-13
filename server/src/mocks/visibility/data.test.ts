import { describe, expect, it } from 'vitest';
import { addDays } from '../../lib/time.js';
import { readingFor, readingsOn, scoresFrom, SEED_QUESTIONS, trendDates, type Reading } from './data.js';

const SEED = 20261110;
const ANCHOR = '2026-08-31';
const rank = (r: Reading): number => r.google_rank ?? 41; // unranked sits one step past 40
const IDS = [...SEED_QUESTIONS.map((q) => q.id), 'q_0013', 'q_0014', 'q_0031'];
const reading = (over: Partial<Reading>): Reading => ({ google_rank: null, ai_overview: false, chatgpt: false, perplexity: false, ...over });

describe('the mock visibility data', () => {
  it('seeds 12 invented Phoenix patient questions', () => {
    expect(SEED_QUESTIONS).toHaveLength(12);
    expect(SEED_QUESTIONS.map((q) => q.id)).toEqual(Array.from({ length: 12 }, (_, i) => `q_${String(i + 1).padStart(4, '0')}`));
    expect(SEED_QUESTIONS.map((q) => q.query)).toEqual(
      expect.arrayContaining(['emergency dentist open now phoenix', 'dentist that takes ahcccs near me', 'how long does invisalign take', 'is teeth whitening safe', 'kids dentist arcadia']),
    );
  });

  it('the same seed, question and date give the same reading', () => {
    const date = addDays(ANCHOR, 70);
    for (const id of IDS) {
      expect(readingFor(SEED, id, date)).toEqual(readingFor(SEED, id, date));
      // A reading does not depend on what was asked before it, or in what company.
      expect(readingsOn(SEED, id, [addDays(date, -9), date, addDays(date, 3)])[1]).toEqual(readingFor(SEED, id, date));
    }
    // Another seed is another dataset; another day is another reading.
    const days = Array.from({ length: 200 }, (_, i) => addDays(ANCHOR, i));
    const ofSeed = (s: number) => IDS.flatMap((id) => readingsOn(s, id, days));
    expect(ofSeed(SEED + 1)).not.toEqual(ofSeed(SEED));
    expect(new Set(readingsOn(SEED, 'q_0001', days).map((r) => JSON.stringify(r))).size).toBeGreaterThan(5);
  });

  it('a rank moves at most one a week', () => {
    const days = Array.from({ length: 420 }, (_, i) => addDays(ANCHOR, i - 20));
    for (const id of IDS) {
      const series = readingsOn(SEED, id, days);
      for (let i = 0; i + 7 < series.length; i++) {
        const a = rank(series[i] as Reading);
        const b = rank(series[i + 7] as Reading);
        expect(Math.abs(a - b), `${id} ${days[i]}`).toBeLessThanOrEqual(1);
      }
      for (const r of series) if (r.google_rank !== null) expect(r.google_rank).toBeGreaterThanOrEqual(1), expect(r.google_rank).toBeLessThanOrEqual(40);
    }
    // The walk does move: over a year the 15 questions between them take many different ranks.
    const seen = new Set(IDS.flatMap((id) => readingsOn(SEED, id, days).map((r) => r.google_rank)));
    expect(seen.size).toBeGreaterThan(12);
  });

  it('an AI engine flips its citation on about 5% of days', () => {
    const days = Array.from({ length: 400 }, (_, i) => addDays(ANCHOR, i));
    let flips = 0;
    let steps = 0;
    for (const id of IDS) {
      const series = readingsOn(SEED, id, days);
      for (let i = 1; i < series.length; i++) {
        const a = series[i - 1] as Reading;
        const b = series[i] as Reading;
        flips += Number(a.ai_overview !== b.ai_overview) + Number(a.chatgpt !== b.chatgpt) + Number(a.perplexity !== b.perplexity);
        steps += 3;
      }
    }
    // 15 questions × 399 days × 3 engines = 17,955 draws at 0.05: about 898; 5 standard deviations is about 145.
    expect(steps).toBe(17_955);
    expect(flips).toBeGreaterThan(750);
    expect(flips).toBeLessThan(1050);
  });

  it('the four scores are computed from the questions', () => {
    const readings: Reading[] = [
      reading({ google_rank: 1, ai_overview: true, perplexity: true }),
      reading({ google_rank: 12, chatgpt: true }),
      reading({ google_rank: null, ai_overview: true, chatgpt: true, perplexity: true }),
      reading({ google_rank: 3 }),
    ];
    // Position: (1 + 12 + 3) / 3 ranked = 5.33. AI share: 6 citations of 4 × 3. Owned: rank 1, the unranked AI Overview, rank 3.
    expect(scoresFrom(readings)).toEqual({ google_position: 5.3, ai_share: 50, answers_owned: 3, aio_citations: 2 });
    // No ranked question: no average position. No question: no share either.
    expect(scoresFrom([reading({ chatgpt: true })])).toEqual({ google_position: null, ai_share: 33.3, answers_owned: 0, aio_citations: 0 });
    expect(scoresFrom([])).toEqual({ google_position: null, ai_share: null, answers_owned: 0, aio_citations: 0 });
  });

  it('a trend is one point a week, ending on the day', () => {
    expect(trendDates('2026-11-10', 84)).toEqual(Array.from({ length: 12 }, (_, i) => addDays('2026-11-10', -77 + 7 * i)));
    expect(trendDates('2026-11-10', 7)).toEqual(['2026-11-10']);
    expect(trendDates('2026-11-10', 180)).toHaveLength(25);
    expect(trendDates('2026-11-10', 180).at(-1)).toBe('2026-11-10');
  });
});
