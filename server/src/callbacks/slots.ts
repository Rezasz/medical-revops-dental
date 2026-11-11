// Callback hours, slots, labels and reading a patient's pick (spec §11.1 "Staff callbacks"). Pure: every time is read on
// the practice's wall clock in PRACTICE_TIME_ZONE, and nothing here reads the clock or the database.

import { z } from 'zod';
import { PRACTICE_TIME_ZONE, type CallbackHours, type IsoTime, type PracticeProfile, type Weekday } from '../contracts.js';
import { whenLabel } from '../actions/slots.js';
import { foldText } from '../assistant/guardrails/fold.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate, type LocalTime } from '../lib/time.js';

const SLOT_MINUTES = 15;
const MINUTE_MS = 60_000;
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const satisfies readonly Weekday[];
// How far openSlots looks for the practice's next open day: a profile closed longer than this offers nothing.
const SEARCH_DAYS = 400;

const minutesOf = (t: LocalTime): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const timeOf = (minutes: number): LocalTime => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const quarterHour = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM')
  .refine((t) => minutesOf(t) % SLOT_MINUTES === 0, 'must be on the quarter hour');
const range = z.tuple([quarterHour, quarterHour]).refine(([from, to]) => minutesOf(from) < minutesOf(to), 'must end after it starts');
const dayRanges = z.array(range).max(24).refine((ranges) => {
  const sorted = [...ranges].sort((a, b) => minutesOf(a[0]) - minutesOf(b[0]));
  return sorted.every((r, i) => i === 0 || minutesOf((sorted[i - 1] as [string, string])[1]) <= minutesOf(r[0]));
}, 'ranges must not overlap');

const teamHours = z.strictObject({
  days: z.strictObject(Object.fromEntries(WEEKDAYS.map((d) => [d, dayRanges.optional()])) as Record<Weekday, z.ZodOptional<typeof dayRanges>>),
  per_slot: z.number().int().min(1).max(5),
});

/**
 * The shape of `callback_hours`: quarter-hour ranges that end after they start and do not overlap, `per_slot` 1–5 and
 * `lead_minutes` 15–240. Team keys are checked against the practice's teams by callbackHoursFor.
 */
export const callbackHoursSchema: z.ZodType<CallbackHours> = z.strictObject({
  teams: z.record(z.string().min(1).max(40), teamHours),
  lead_minutes: z.number().int().min(15).max(240),
}) as unknown as z.ZodType<CallbackHours>;

/** callbackHoursSchema, refusing a team key that is not one of `teamKeys` (FD-23's teams). The issue names no key. */
export function callbackHoursFor(teamKeys: readonly string[]): z.ZodType<CallbackHours> {
  const known = new Set(teamKeys);
  return callbackHoursSchema.superRefine((h, ctx) => {
    if (Object.keys(h.teams).some((k) => !known.has(k))) ctx.addIssue({ code: 'custom', path: ['teams'], message: 'unknown team' });
  });
}

/** Whether the practice is open at all on a local date (FD-3's hours and holidays). */
const practiceOpens = (date: LocalDate, p: PracticeProfile): boolean => !p.holidays.includes(date) && p.hours[weekdayOf(date)] !== null;

/** The team's slot starts on one local date, as instants, in time order. */
function slotsOn(date: LocalDate, ranges: readonly [LocalTime, LocalTime][]): IsoTime[] {
  const starts: number[] = [];
  for (const [from, to] of ranges) {
    for (let m = minutesOf(from); m < minutesOf(to); m += SLOT_MINUTES) starts.push(m);
  }
  return [...new Set(starts)].sort((a, b) => a - b).map((m) => zonedInstant(date, timeOf(m), PRACTICE_TIME_ZONE).toISOString());
}

/**
 * The first `n` slots of the team, in time order, that start at or after now plus the lead time, hold fewer than
 * `per_slot` booked callbacks, and fall today or on the practice's next open day. A team with no hours has none.
 */
export function openSlots(
  hours: CallbackHours,
  teamKey: string,
  now: Date,
  p: PracticeProfile,
  booked: ReadonlyMap<IsoTime, number>,
  n = 2,
): IsoTime[] {
  const team = Object.hasOwn(hours.teams, teamKey) ? hours.teams[teamKey] : undefined;
  if (!team || n <= 0) return [];
  const earliest = now.getTime() + hours.lead_minutes * MINUTE_MS;
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const days: LocalDate[] = practiceOpens(today, p) ? [today] : [];
  for (let i = 1; i <= SEARCH_DAYS; i += 1) {
    const date = addDays(today, i);
    if (practiceOpens(date, p)) {
      days.push(date);
      break;
    }
  }
  const out: IsoTime[] = [];
  for (const date of days) {
    for (const at of slotsOn(date, team.days[weekdayOf(date)] ?? [])) {
      if (Date.parse(at) < earliest || (booked.get(at) ?? 0) >= team.per_slot) continue;
      out.push(at);
      if (out.length === n) return out;
    }
  }
  return out;
}

/** Hour and minute on the practice's clock, and 12-hour parts. */
function clockOf(at: IsoTime): { date: LocalDate; hour: number; minute: number; h12: number; pm: boolean } {
  const { date, time } = localParts(new Date(at), PRACTICE_TIME_ZONE);
  const hour = Number(time.slice(0, 2));
  return { date, hour, minute: Number(time.slice(3, 5)), h12: hour % 12 === 0 ? 12 : hour % 12, pm: hour >= 12 };
}

/** 'today at 2:15 PM' / 'hoy a las 2:15 p. m.', 'tomorrow at 9:00 AM' / 'mañana a las 9:00 a. m.', else FD-29's whenLabel. */
export function callbackLabel(at: IsoTime, now: Date, _p: PracticeProfile, lang: 'en' | 'es'): string {
  const c = clockOf(at);
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const time = `${c.h12}:${String(c.minute).padStart(2, '0')}`;
  const day = c.date === today ? 'today' : c.date === addDays(today, 1) ? 'tomorrow' : null;
  if (day === null) return whenLabel({ date: c.date, start: `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}` }, lang);
  if (lang === 'es') {
    // Spanish says "a la una" but "a las dos", as whenLabel does.
    return `${day === 'today' ? 'hoy' : 'mañana'} ${c.h12 === 1 ? 'a la' : 'a las'} ${time} ${c.pm ? 'p. m.' : 'a. m.'}`;
  }
  return `${day} at ${time} ${c.pm ? 'PM' : 'AM'}`;
}

// ───────────── reading a pick ─────────────

const FIRST = new Set(['1', 'one', 'uno', 'first', 'the first', 'first one', 'the first one', 'primero', 'primera', 'el primero', 'la primera', 'option 1', 'opcion 1']);
const SECOND = new Set(['2', 'two', 'dos', 'second', 'the second', 'second one', 'the second one', 'segundo', 'segunda', 'el segundo', 'la segunda', 'option 2', 'opcion 2']);
const TIME = /^(?:at |a las |a la )?(\d{1,2})[:.](\d{2})(?: ?([ap])\.? ?m\.?)?$/;

/**
 * The index into `slots` the whole message picks, or null. The text is folded and loses its surrounding punctuation and
 * emoji; then a number, an ordinal word or "option n" picks by position (the second only when two were offered), and a
 * time picks the one slot whose practice-time hour and minute it names, and its am/pm when given.
 */
export function readPick(text: string, slots: readonly IsoTime[], _p: PracticeProfile): number | null {
  const t = foldText(text).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!t) return null;
  if (FIRST.has(t)) return slots.length >= 1 ? 0 : null;
  if (SECOND.has(t)) return slots.length === 2 ? 1 : null;
  const m = TIME.exec(t);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const half = m[3] as 'a' | 'p' | undefined;
  if (hour > 23 || minute > 59 || (half !== undefined && (hour < 1 || hour > 12))) return null;
  const matches = slots
    .map((at, i) => ({ c: clockOf(at), i }))
    .filter(({ c }) => {
      if (c.minute !== minute) return false;
      if (hour > 12 || hour === 0) return c.hour === hour;
      return c.h12 === hour && (half === undefined || (half === 'p') === c.pm);
    });
  return matches.length === 1 ? (matches[0] as { i: number }).i : null;
}
