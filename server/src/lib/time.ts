// Local-time helpers: pure, built on Intl, no dependency. Shared by the server and (as types) the web contracts.

export type LocalDate = string; // YYYY-MM-DD
export type LocalTime = string; // HH:MM, 24 h
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

const DAY_MS = 86_400_000;
const WEEKDAYS: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    // hourCycle h23: hour12:false renders midnight as "24" in some engines.
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** The wall-clock fields of an instant in a zone, as numbers. */
function wall(at: Date, tz: string) {
  const o: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(at)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return { y: o.year!, mo: o.month!, d: o.day!, h: o.hour!, mi: o.minute!, s: o.second! };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Date, time of day and weekday of an instant as read on a wall clock in `tz`. */
export function localParts(at: Date, tz: string): { date: LocalDate; time: LocalTime; weekday: Weekday } {
  const w = wall(at, tz);
  const date = `${pad(w.y, 4)}-${pad(w.mo)}-${pad(w.d)}`;
  return { date, time: `${pad(w.h)}:${pad(w.mi)}`, weekday: weekdayOf(date) };
}

/** Offset of `tz` from UTC at an instant, in ms (negative west of Greenwich). */
function offsetAt(at: Date, tz: string): number {
  const w = wall(at, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The instant at which a wall clock in `tz` reads `date` `time`. A repeated time (the autumn hour) resolves
 * to its first occurrence. A time skipped by a spring-forward gap is settled by the two-pass offset lookup
 * below: west of UTC it lands before the gap (Denver 02:30 reads back as 01:30 MST), east of UTC after it
 * (London 01:30 reads back as 02:30 BST).
 */
export function zonedInstant(date: LocalDate, time: LocalTime, tz: string): Date {
  const d = DATE_RE.exec(date);
  const t = TIME_RE.exec(time);
  if (!d || !t) throw new RangeError('invalid local date or time');
  const asUtc = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  // The offset can differ between the guess and the answer around a transition, so settle in two passes.
  const first = asUtc - offsetAt(new Date(asUtc), tz);
  return new Date(asUtc - offsetAt(new Date(first), tz));
}

/** Calendar arithmetic on a YYYY-MM-DD, with no time zone involved. */
export function addDays(date: LocalDate, days: number): LocalDate {
  const d = DATE_RE.exec(date);
  if (!d) throw new RangeError('invalid local date');
  return new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3])) + days * DAY_MS).toISOString().slice(0, 10);
}

export function weekdayOf(date: LocalDate): Weekday {
  const d = DATE_RE.exec(date);
  if (!d) throw new RangeError('invalid local date');
  return WEEKDAYS[new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]))).getUTCDay()]!;
}
