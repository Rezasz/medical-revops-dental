// The demo-data note (FD-78): the pure parts. The server counts the demo history inside a range (GET /api/demo/notice, or a
// `demo` field it fills for a page) and answers null when nothing in it is demo; the note shows only for an answer.

import { PRACTICE_TIME_ZONE, type DemoNotice } from '@contracts';

export const DEMO_NOTE_TOOLTIP = 'Generated past activity on fictional patients. Reset demo removes it.';

const DAY_MS = 86_400_000;

/** "Oct 12" for a practice day (YYYY-MM-DD): plain date arithmetic, no zone is involved. */
export function noteDate(day: string): string {
  return new Date(`${day}T12:00:00.000Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
}

/** "Includes demo history · Oct 12 – Nov 10", one date when the range is a single day; null without a notice. */
export function noteText(notice: DemoNotice | null): string | null {
  if (notice === null) return null;
  const range = notice.from === notice.to ? noteDate(notice.from) : `${noteDate(notice.from)} – ${noteDate(notice.to)}`;
  return `Includes demo history · ${range}`;
}

/** The practice's UTC offset at an instant, in ms (negative west of Greenwich). */
function offsetAt(ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: PRACTICE_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms));
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(ms / 1000) * 1000;
}

/** The instant a practice day (YYYY-MM-DD) begins. */
function dayStartMs(day: string): number {
  const guess = Date.parse(`${day}T00:00:00.000Z`);
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}

export interface NoticeRange {
  from: string;
  to: string;
}

/** A practice day as the half-open range the notice route counts: its start to the next day's start, as ISO instants. */
export function dayRange(day: string): NoticeRange {
  const next = new Date(`${day}T12:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return { from: new Date(dayStartMs(day)).toISOString(), to: new Date(dayStartMs(next.toISOString().slice(0, 10))).toISOString() };
}

/** The last `days` days up to `nowMs`, as ISO instants. */
export function trailingRange(nowMs: number, days: number): NoticeRange {
  return { from: new Date(nowMs - days * DAY_MS).toISOString(), to: new Date(nowMs).toISOString() };
}
