// A practice day D is [D 00:00, D+1 00:00) on the wall clock of PRACTICE_TIME_ZONE (Phoenix: UTC−7, no DST,
// so 07:00Z to 07:00Z). Stored times are toISOString() strings of the same shape, so plain string comparison
// orders them.

import { PRACTICE_TIME_ZONE, type RangePreset } from '../contracts.js';
import { zonedInstant, type LocalDate } from '../lib/time.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** The input when it is a real calendar date written YYYY-MM-DD, else null. */
export function parseDay(day: string): string | null {
  if (!DAY_RE.test(day)) return null;
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day ? null : day;
}

export function addDays(day: string, n: number): string {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + n * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY_MS) + 1;
}

/** UTC instant of practice midnight at the start of `day`. */
export function practiceDayStart(day: string): string {
  return zonedInstant(day, '00:00', PRACTICE_TIME_ZONE).toISOString();
}

export interface Range {
  from: string;
  to: string;
  prev_from: string;
  prev_to: string;
  /** inclusive start, exclusive end, UTC ISO */
  start: string;
  end: string;
  prevStart: string;
  prevEnd: string;
  /** every practice day in the range */
  days: string[];
}

export function makeRange(from: string, to: string): Range {
  const n = daysBetween(from, to);
  const prev_from = addDays(from, -n);
  const prev_to = addDays(from, -1);
  return {
    from,
    to,
    prev_from,
    prev_to,
    start: practiceDayStart(from),
    end: practiceDayStart(addDays(to, 1)),
    prevStart: practiceDayStart(prev_from),
    prevEnd: practiceDayStart(from),
    days: Array.from({ length: n }, (_, i) => addDays(from, i)),
  };
}

/** Odd count: the middle value; even count: the mean of the two middles; empty: null. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const PRESET_DAYS = { today: 1, '7d': 7, '30d': 30, '90d': 90 } as const;
/** A custom range may span this many days, and begin no earlier than this many days before today. */
const MAX_CUSTOM_DAYS = 92;
const MAX_LOOKBACK_DAYS = 400;

/**
 * The range a report asks for, or null when the input is bad. `range` is a preset ending today (default `7d`); or
 * `from` and `to` together, real dates, in order, at most 92 days and no earlier than 400 days ago. A preset with
 * dates, a lone edge or an unknown preset is bad input.
 */
export function parseReportRange(q: { range?: string; from?: string; to?: string }, today: LocalDate): Range | null {
  const custom = q.from !== undefined || q.to !== undefined;
  if (!custom) {
    const preset = q.range ?? '7d';
    if (!Object.hasOwn(PRESET_DAYS, preset)) return null;
    return makeRange(addDays(today, 1 - PRESET_DAYS[preset as RangePreset]), today);
  }
  if (q.range !== undefined || q.from === undefined || q.to === undefined) return null;
  const from = parseDay(q.from);
  const to = parseDay(q.to);
  if (from === null || to === null || from > to) return null;
  if (daysBetween(from, to) > MAX_CUSTOM_DAYS || from < addDays(today, -MAX_LOOKBACK_DAYS)) return null;
  return makeRange(from, to);
}
