import type { VisibilityMetric } from '../../integrations/contracts/visibility.js';
import { addDays, type LocalDate } from '../../lib/time.js';
import { createRandom } from '../random.js';

// The mock provider's dataset (FD-74): twelve invented Phoenix patient questions and a daily model for each one's Google
// rank and its citation by three AI engines. A reading is a pure function of (mocks seed, question id, date): the walk
// starts at ANCHOR, and each day's step comes from its own stream seeded by those three values, so a demo-time jump to
// any day reads the same as living through it. The practice's rank is held for a week and then moves at most one place;
// each engine's citation flips with probability 0.05 a day.

/** The Monday the walk starts on; a date before it reads as the start. */
const ANCHOR: LocalDate = '2026-08-31';
const FLIP = 0.05;
const MAX_RANK = 40;
/** Unranked is the place after the last one, so the rank moves between 40 and "not ranked" in one step like any other. */
const UNRANKED = MAX_RANK + 1;
const DAY_MS = 86_400_000;

export interface Reading {
  /** 1 to 40; null when the practice is not ranked */
  google_rank: number | null;
  ai_overview: boolean;
  chatgpt: boolean;
  perplexity: boolean;
}

/** `start` is where the practice ranks at the anchor, a hint the first weeks drift from; null means not ranked. */
interface SeedQuestion {
  id: string;
  query: string;
  start: number | null;
}

const questionId = (n: number): string => `q_${String(n).padStart(4, '0')}`;
const SEEDS: readonly [string, number | null][] = [
  ['emergency dentist open now phoenix', 4],
  ['dentist that takes ahcccs near me', 9],
  ['how long does invisalign take', 14],
  ['is teeth whitening safe', 22],
  ['kids dentist arcadia', 2],
  ['dental implants cost phoenix', 7],
  ['same day crown phoenix', 5],
  ['do root canals hurt', 18],
  ['teeth cleaning without insurance phoenix', 11],
  ['wisdom teeth removal recovery time', 28],
  ['best family dentist near arcadia', 3],
  ['sedation dentist for anxious patients', null],
];
export const SEED_QUESTIONS: readonly SeedQuestion[] = SEEDS.map(([query, start], i) => ({ id: questionId(i + 1), query, start }));

/** FNV-1a over the parts, as a 32-bit seed for createRandom. */
function hash32(...parts: (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const ch of parts.join('\u0000')) {
    h ^= ch.codePointAt(0) as number;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const dayIndex = (date: LocalDate): number => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

interface State {
  rank: number;
  flags: [boolean, boolean, boolean];
}

function startState(seed: number, id: string): State {
  const rand = createRandom(hash32(seed, id, 'start'));
  const hint = SEED_QUESTIONS.find((q) => q.id === id);
  // A question added later has no hint: a rank from 6 to 40, or not ranked one time in five.
  const rank = hint ? (hint.start === null ? UNRANKED : clamp(hint.start + rand.int(-2, 2), 1, MAX_RANK)) : rand.chance(0.2) ? UNRANKED : rand.int(6, MAX_RANK);
  const p = rank <= 3 ? 0.6 : 0.3;
  return { rank, flags: [rand.chance(p), rand.chance(p), rand.chance(p)] };
}

function toReading(s: State): Reading {
  return { google_rank: s.rank === UNRANKED ? null : s.rank, ai_overview: s.flags[0], chatgpt: s.flags[1], perplexity: s.flags[2] };
}

/** The readings on `dates`, in the order asked, from one walk from the anchor to the latest of them. */
export function readingsOn(seed: number, id: string, dates: readonly LocalDate[]): Reading[] {
  const first = dayIndex(ANCHOR);
  const last = Math.max(first, ...dates.map(dayIndex));
  const wanted = new Set(dates.map((d) => Math.max(first, dayIndex(d))));
  const byDay = new Map<number, Reading>();
  const state = startState(seed, id);
  for (let day = first; day <= last; day++) {
    if (day > first) {
      const rand = createRandom(hash32(seed, id, day));
      const weekDraw = rand.next();
      if ((day - first) % 7 === 0) state.rank = clamp(state.rank + (weekDraw < 0.25 ? -1 : weekDraw < 0.75 ? 0 : 1), 1, UNRANKED);
      for (let e = 0; e < 3; e++) if (rand.next() < FLIP) state.flags[e] = !state.flags[e];
    }
    if (wanted.has(day)) byDay.set(day, toReading(state));
  }
  return dates.map((d) => byDay.get(Math.max(first, dayIndex(d))) as Reading);
}

export const readingFor = (seed: number, id: string, date: LocalDate): Reading => readingsOn(seed, id, [date])[0] as Reading;

const tenth = (n: number): number => Math.round(n * 10) / 10;

/** The four scores over the questions' readings, so they always agree with the table. */
export function scoresFrom(readings: readonly Reading[]): Record<VisibilityMetric, number | null> {
  const ranked = readings.filter((r) => r.google_rank !== null);
  const citations = readings.reduce((n, r) => n + Number(r.ai_overview) + Number(r.chatgpt) + Number(r.perplexity), 0);
  return {
    google_position: ranked.length === 0 ? null : tenth(ranked.reduce((n, r) => n + (r.google_rank as number), 0) / ranked.length),
    ai_share: readings.length === 0 ? null : tenth((citations / (readings.length * 3)) * 100),
    answers_owned: readings.filter((r) => (r.google_rank !== null && r.google_rank <= 3) || r.ai_overview).length,
    aio_citations: readings.filter((r) => r.ai_overview).length,
  };
}

/** One point a week for the last `days` days, oldest first, the last on `asOf`. */
export function trendDates(asOf: LocalDate, days: number): LocalDate[] {
  const count = Math.floor(days / 7);
  return Array.from({ length: count }, (_, i) => addDays(asOf, -7 * (count - 1 - i)));
}
