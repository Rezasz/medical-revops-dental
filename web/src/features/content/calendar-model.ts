import type { AutomationError, AutomationView, CalendarDay, CalendarEntry, ContentChannel } from '@contracts';
import { ApiError } from '../../lib/api';
import { contentQuery } from './model';

// The Calendar and Automations tabs' pure parts (plan FD-76 "Web"): the week and its navigation on the URL, the phone's
// agenda, the automation row's line and its error words. Dates are plain YYYY-MM-DD strings, as the server sends them:
// the practice's zone is the server's business, so none of this reads a clock or a zone.

const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A real calendar date's UTC midnight, or null for a malformed or impossible one. */
function parseDate(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ms).toISOString().slice(0, 10) === date ? ms : null;
}

const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function addDays(date: string, days: number): string {
  const ms = parseDate(date);
  return ms === null ? date : isoDate(ms + days * DAY_MS);
}

/** The Monday of `date`'s week: the server reads any date as its own week the same way. */
export function mondayOf(date: string): string {
  const ms = parseDate(date);
  if (ms === null) return date;
  return isoDate(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS);
}

/** "Nov 9", with the year ("Dec 28, 2026") when `withYear`. */
function monthDay(date: string, withYear: boolean): string {
  const ms = parseDate(date);
  if (ms === null) return date;
  const d = new Date(ms);
  const text = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return withYear ? `${text}, ${d.getUTCFullYear()}` : text;
}

/** "Thu Nov 12" and "Thu, Nov 12": a day in a list, and a day's heading. */
function weekdayOf(date: string): string {
  const ms = parseDate(date);
  return ms === null ? '' : (WEEKDAYS[new Date(ms).getUTCDay()] ?? '');
}

/** The week's range: "Nov 9 – 15", "Oct 26 – Nov 1", and with both years when it crosses a year end. */
export function weekLabel(week: string): string {
  const end = addDays(week, 6);
  if (week.slice(0, 4) !== end.slice(0, 4)) return `${monthDay(week, true)} – ${monthDay(end, true)}`;
  if (week.slice(5, 7) !== end.slice(5, 7)) return `${monthDay(week, false)} – ${monthDay(end, false)}`;
  return `${monthDay(week, false)} – ${Number(end.slice(8, 10))}`;
}

/** The week buttons' targets: ‹ and › step a week, This week is the practice's current one. */
export function weekNav(week: string, today: string): { prev: string; next: string; thisWeek: string; onThisWeek: boolean } {
  const thisWeek = mondayOf(today);
  return { prev: addDays(week, -7), next: addDays(week, 7), thisWeek, onThisWeek: week === thisWeek };
}

/** `?week=<date>&item=<id>`: the week shown and the item whose sheet is open. */
export interface CalendarQuery {
  week: string | null;
  item: number | null;
}

/** The item is read as the library reads it (`contentQuery`); a week that is not a real date is dropped. */
export function calendarQuery(search: URLSearchParams): CalendarQuery {
  const week = search.get('week');
  return { week: week !== null && parseDate(week) !== null ? week : null, item: contentQuery(search).item };
}

export function calendarSearch(q: CalendarQuery): string {
  const params = new URLSearchParams();
  if (q.week !== null) params.set('week', q.week);
  if (q.item !== null) params.set('item', String(q.item));
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** "{n} approved, ready to schedule"; nothing to show at zero. */
export function readyChip(n: number): string | null {
  return n > 0 ? `${n} approved, ready to schedule` : null;
}

export const CALENDAR_FOOTER = 'Scheduled posts publish on their time to accounts with auto-publish on. Others wait for someone to press Publish.';
export const AUTOMATIONS_FOOTER =
  'Automations only create drafts. Nothing is published until someone approves it, and approved posts go out on their own only on accounts with auto-publish on.';

/** The channel dots of an entry: the first few, and how many more there are. */
export function channelDots(channels: readonly ContentChannel[], max = 3): { shown: ContentChannel[]; more: number } {
  return { shown: channels.slice(0, max), more: Math.max(0, channels.length - max) };
}

/** A day's heading in the grid and the agenda: "Thu" over "12" is built from these. */
export function dayParts(date: string): { weekday: string; day: number } {
  return { weekday: weekdayOf(date), day: Number(date.slice(8, 10)) };
}

export type AgendaGroup =
  | { kind: 'day'; date: string; heading: string; today: boolean; closed: boolean; entries: CalendarEntry[] }
  /** a run of empty days, collapsed into one "Nothing scheduled" line */
  | { kind: 'quiet'; from: string; to: string; label: string };

const listLabel = (date: string): string => `${weekdayOf(date)} ${monthDay(date, false)}`;

/**
 * Below 768px the week is an agenda: a day with entries, today and a closed day stand on their own, and every run of
 * other empty days collapses into one "Nothing scheduled" group.
 */
export function agendaGroups(days: readonly CalendarDay[], today: string): AgendaGroup[] {
  const groups: AgendaGroup[] = [];
  for (const d of days) {
    if (d.entries.length > 0 || d.closed || d.date === today) {
      groups.push({ kind: 'day', date: d.date, heading: `${weekdayOf(d.date)}, ${monthDay(d.date, false)}`, today: d.date === today, closed: d.closed, entries: d.entries });
      continue;
    }
    const last = groups.at(-1);
    if (last?.kind === 'quiet') {
      last.to = d.date;
      last.label = `${listLabel(last.from)} – ${listLabel(d.date)}`;
    } else groups.push({ kind: 'quiet', from: d.date, to: d.date, label: listLabel(d.date) });
  }
  return groups;
}

/** "just now", "30 min ago", "2 h ago", "yesterday", "5 days ago". A time ahead of the browser's guess is "just now". */
function relativeTime(iso: string, nowMs: number): string {
  const ms = nowMs - Date.parse(iso);
  if (!(ms >= 60_000)) return 'just now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** "Made 3 drafts in 30 days · last run 2 h ago". `nowMs` is the server's now (`serverNowMs()`). */
export function automationLine(a: Pick<AutomationView, 'made_30d' | 'last_run_at'>, nowMs: number): string {
  const made = `Made ${a.made_30d} ${a.made_30d === 1 ? 'draft' : 'drafts'} in 30 days`;
  return `${made} · ${a.last_run_at === null ? 'never run' : `last run ${relativeTime(a.last_run_at, nowMs)}`}`;
}

const ERROR_WORDS: Readonly<Record<AutomationError, string>> = {
  no_model: 'Needs an LLM key',
  no_connector: 'Needs the practice system',
  content_unsafe: 'A draft hit the guardrails',
  timeout: 'Took too long',
  failed: "Didn't finish",
};

/** The warning tag's words for a `last_error` code; a code from a newer server reads as the general one. */
export function errorTag(code: AutomationError | null): string | null {
  if (code === null) return null;
  return ERROR_WORDS[code] ?? ERROR_WORDS.failed;
}

/** What Run now answered, for the toast. */
export function runResultText(made: number): string {
  if (made === 0) return 'Nothing new to make.';
  return made === 1 ? 'Made 1 draft. It is in review.' : `Made ${made} drafts. They are in review.`;
}

/** A fixed sentence for each refusal; the server's own message is never shown. */
export function automationErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'automation_off') return 'Turn the automation on first.';
    if (err.code === 'rate_limited') return 'Run now works once a minute. Try again shortly.';
    if (err.status === 403) return 'Only admins can change automations.';
  }
  return 'That did not work. Try again.';
}
