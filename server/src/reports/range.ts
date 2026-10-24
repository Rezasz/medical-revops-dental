// Dubai is UTC+4 all year (no DST), so a Dubai day D is [D 00:00+04:00, D+1 00:00+04:00). Stored
// times are toISOString() strings of the same shape, so plain string comparison orders them.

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

/** UTC instant of Dubai midnight at the start of `day`. */
export function dubaiDayStart(day: string): string {
  return new Date(`${day}T00:00:00+04:00`).toISOString();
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
  /** every Dubai day in the range */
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
    start: dubaiDayStart(from),
    end: dubaiDayStart(addDays(to, 1)),
    prevStart: dubaiDayStart(prev_from),
    prevEnd: dubaiDayStart(from),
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
