// The Inbox settings page's pure logic: how a promise target reads, the limits the server enforces (so the page says no
// before it asks), callback ranges, and a team's key from its name. No React and no clock here.

import type { CallbackHours, PromiseTarget, PromiseTargets, TeamCallbackHours, Weekday } from '@contracts';

/** "HH:MM", 24 hours: the type the callback contract uses for a range's ends. */
export type LocalTime = NonNullable<TeamCallbackHours['days'][Weekday]>[number][0];

export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};

// The server's limits (conversations/promises.ts): whole numbers, minutes 1-10 080 (a week), business days 1-10.
export const MAX_MINUTES = 10_080;
export const MAX_BUSINESS_DAYS = 10;

/** "15 min", "1 h", "1 h 30 min", "1 business day", "2 business days". */
export function targetText(t: PromiseTarget): string {
  if ('business_days' in t) return `${t.business_days} business ${t.business_days === 1 ? 'day' : 'days'}`;
  const hours = Math.floor(t.minutes / 60);
  const minutes = t.minutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

const MINUTES_ERROR = 'Minutes: a whole number from 1 to 10,080.';
const DAYS_ERROR = 'Business days: a whole number from 1 to 10.';

const inRange = (n: number, max: number): boolean => Number.isInteger(n) && n >= 1 && n <= max;

/** The targets the server would refuse, by name, each with a sentence to show beside its field. */
export function targetErrors(targets: PromiseTargets): Partial<Record<keyof PromiseTargets, string>> {
  const errors: Partial<Record<keyof PromiseTargets, string>> = {};
  for (const name of Object.keys(targets) as (keyof PromiseTargets)[]) {
    const t = targets[name];
    if ('business_days' in t) {
      if (!inRange(t.business_days, MAX_BUSINESS_DAYS)) errors[name] = DAYS_ERROR;
    } else if (!inRange(t.minutes, MAX_MINUTES)) {
      errors[name] = MINUTES_ERROR;
    }
  }
  return errors;
}

const SLOT_MINUTES = 15;
const QUARTER_ERROR = 'Use times on the quarter hour: :00, :15, :30 or :45.';
const FORWARD_ERROR = 'Each range must end after it starts.';
const OVERLAP_ERROR = 'Ranges on one day must not overlap.';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const onQuarter = (t: string): boolean => TIME.test(t) && minutesOf(t) % SLOT_MINUTES === 0;
const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const timeOf = (minutes: number): LocalTime => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * What the server would refuse in a week of callback ranges, by day, one sentence per day, in the order the server
 * checks: each range's times (on the quarter hour), then that it ends after it starts, then that no two overlap.
 * Ranges that touch (one ends when the next starts) are fine.
 */
export function rangeErrors(days: TeamCallbackHours['days']): Partial<Record<Weekday, string>> {
  const errors: Partial<Record<Weekday, string>> = {};
  for (const day of WEEKDAYS) {
    const ranges = days[day];
    if (!ranges) continue;
    const problem = dayProblem(ranges);
    if (problem) errors[day] = problem;
  }
  return errors;
}

function dayProblem(ranges: readonly (readonly [LocalTime, LocalTime])[]): string | null {
  for (const [from, to] of ranges) {
    if (!onQuarter(from) || !onQuarter(to)) return QUARTER_ERROR;
    if (minutesOf(from) >= minutesOf(to)) return FORWARD_ERROR;
  }
  const sorted = [...ranges].sort((a, b) => minutesOf(a[0]) - minutesOf(b[0]));
  for (let i = 1; i < sorted.length; i++) {
    if (minutesOf(sorted[i - 1]![1]) > minutesOf(sorted[i]![0])) return OVERLAP_ERROR;
  }
  return null;
}

/** Every quarter hour from `from` to `to`, both included; empty when `to` is before `from`. */
export function quarterHours(from: LocalTime, to: LocalTime): LocalTime[] {
  const out: LocalTime[] = [];
  for (let m = minutesOf(from); m <= minutesOf(to); m += SLOT_MINUTES) out.push(timeOf(m));
  return out;
}

/** The server's key rule for teams and labels: 2-32 characters, a lower-case letter first, then letters, digits or `_`. */
export const KEY_PATTERN = /^[a-z][a-z0-9_]{1,31}$/;

/** "Front Office" → "front_office": accents folded, lower case, words joined with `_`, other characters dropped, a letter first, 32 characters at most. */
export function keyFromName(name: string): string {
  const key = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[\s_-]+/)
    .map((word) => word.replace(/[^a-z0-9]/g, ''))
    .filter((word) => word !== '')
    .join('_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 32);
  return key.replace(/_+$/, '');
}

const LEAD_ERROR = 'Earliest callback: a whole number of minutes from 15 to 240.';

/** The server's bounds for how far ahead of now the first callback slot starts: 15-240 whole minutes. */
export function leadMinutesError(minutes: number): string | null {
  return Number.isInteger(minutes) && minutes >= 15 && minutes <= 240 ? null : LEAD_ERROR;
}

/**
 * The whole `CallbackHours` to save: only teams that exist (a team deleted elsewhere is refused by the server), and only
 * the days that have ranges.
 */
export function hoursPayload(draft: CallbackHours, teamKeys: readonly string[]): CallbackHours {
  const teams: CallbackHours['teams'] = {};
  for (const key of teamKeys) {
    const team = draft.teams[key];
    if (!team) continue;
    const days: TeamCallbackHours['days'] = {};
    for (const day of WEEKDAYS) {
      const ranges = team.days[day];
      if (ranges && ranges.length > 0) days[day] = ranges;
    }
    teams[key] = { days, per_slot: team.per_slot };
  }
  return { teams, lead_minutes: draft.lead_minutes };
}
