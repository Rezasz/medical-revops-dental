// The greeting's words and its count of what is new (plan FD-58), pure: the facts come in, nothing is read here.

import { PRACTICE_TIME_ZONE, type IsoTime, type TodayGreeting, type TodayItemRef } from '../contracts.js';
import { localParts, type Weekday } from '../lib/time.js';

/** The list on the page and in the strip stops here; the total counts them all. */
export const NEW_ITEMS_LIMIT = 6;

/** What the greeting needs to know of one item: a hand-off waiting on staff, or an exception. */
export interface ItemFact {
  conversation_id: number;
  /** not resolved (a snoozed or resolved item is put away) */
  open: boolean;
  team_id: number | null;
  assignee_id: number | null;
  /** when it began: a hand-off, a pending draft or the first unanswered message; an exception's creation */
  began_at: IsoTime;
  title: string;
  label: string;
}
export type NeedFact = ItemFact;

/** The owner and admins see every team; a staff member sees their teams' items and those assigned to them. */
export type GreetingScope = { all: true } | { teams: readonly number[]; staff_id: number };

/** Whether the viewer is the one to handle this item. */
export function inScope(fact: Pick<ItemFact, 'team_id' | 'assignee_id'>, scope: GreetingScope): boolean {
  if ('all' in scope) return true;
  return (fact.team_id !== null && scope.teams.includes(fact.team_id)) || fact.assignee_id === scope.staff_id;
}

/** New: open, begun at or after `since` (the last closing) and the viewer's to handle. */
export function isNew(fact: ItemFact, since: Date, scope: GreetingScope): boolean {
  return fact.open && Date.parse(fact.began_at) >= since.getTime() && inScope(fact, scope);
}

/**
 * The viewer's open items that began at or after `since` (the last closing), oldest first and the first six, with the
 * count of all of them and of the viewer's open items that began before it. Workflow tasks, callbacks and resolved
 * items are not handed in as needs or exceptions, and a resolved one is dropped here too.
 */
export function newItems(
  needs: readonly NeedFact[],
  exceptions: readonly ItemFact[],
  since: Date,
  scope: GreetingScope,
): Pick<TodayGreeting, 'new_items' | 'new_total' | 'older_open'> {
  const tagged: { fact: ItemFact; kind: TodayItemRef['kind'] }[] = [
    ...needs.map((fact) => ({ fact, kind: 'needs_person' as const })),
    ...exceptions.map((fact) => ({ fact, kind: 'exception' as const })),
  ];
  const mine = tagged.filter((t) => t.fact.open && inScope(t.fact, scope));
  const fresh = mine
    .filter((t) => isNew(t.fact, since, scope))
    .sort((a, b) => Date.parse(a.fact.began_at) - Date.parse(b.fact.began_at) || a.fact.conversation_id - b.fact.conversation_id);
  return {
    new_items: fresh.slice(0, NEW_ITEMS_LIMIT).map(({ fact, kind }) => ({ conversation_id: fact.conversation_id, kind, title: fact.title, label: fact.label, at: fact.began_at })),
    new_total: fresh.length,
    older_open: mine.length - fresh.length,
  };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "Good morning, Benita — 3 items need you"; with nothing new, "Good morning, Benita."; the owner has no name. */
export function headline(firstName: string | null, hour: number, n: number): string {
  const part = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  const name = firstName !== null && firstName.trim() !== '' ? firstName.trim() : null;
  const hello = `Good ${part}${name === null ? '' : `, ${name}`}`;
  return n <= 0 ? `${hello}.` : `${hello} — ${n} ${n === 1 ? 'item needs' : 'items need'} you`;
}

const WEEKDAYS: Readonly<Record<Weekday, string>> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const DAY_MS = 86_400_000;
const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/** "4:30 PM" from a 24-hour "16:30". */
function clock12(time: string): string {
  const h = Number(time.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${time.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The web's `sinceLabel`: "4:30 PM", "4:30 PM yesterday", "4:30 PM Friday" within a week, else "4:30 PM, Nov 2". */
function sinceWords(since: Date, now: Date): string {
  const s = localParts(since, PRACTICE_TIME_ZONE);
  const days = Math.round(dayNumber(localParts(now, PRACTICE_TIME_ZONE).date) - dayNumber(s.date));
  const time = clock12(s.time);
  if (days <= 0) return time;
  if (days === 1) return `${time} yesterday`;
  if (days < 7) return `${time} ${WEEKDAYS[s.weekday]}`;
  const month = new Date(`${s.date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  return `${time}, ${month}`;
}

/**
 * "Your assistant handled {n} conversations {overnight | since 4:30 PM Friday}. {a} need a person and {b} exceptions are
 * waiting." Overnight is the previous evening's closing read before noon; a part with none is left out.
 */
export function subline(p: { handled: number; since: Date; now: Date; needs: number; exceptions: number }): string {
  const sinceDate = localParts(p.since, PRACTICE_TIME_ZONE).date;
  const now = localParts(p.now, PRACTICE_TIME_ZONE);
  const overnight = dayNumber(now.date) - dayNumber(sinceDate) === 1 && Number(now.time.slice(0, 2)) < 12;
  const handled = `Your assistant handled ${plural(p.handled, 'conversation', 'conversations')} ${overnight ? 'overnight' : `since ${sinceWords(p.since, p.now)}`}.`;
  const parts = [
    p.needs > 0 ? `${p.needs} ${p.needs === 1 ? 'needs' : 'need'} a person` : null,
    p.exceptions > 0 ? `${p.exceptions} ${p.exceptions === 1 ? 'exception is' : 'exceptions are'} waiting` : null,
  ].filter((x): x is string => x !== null);
  return `${handled} ${parts.length === 0 ? 'Nothing is waiting on a person.' : `${parts.join(' and ')}.`}`;
}
