// The satisfaction survey's pure parts on the web (plan FD-84): the delay the card offers, the words around the answer
// count, and who is shown the "Turn on the survey" link under the Reports table. The column's own text is FD-79's
// `satisfactionText` (features/reports/model.ts); this file holds only what the survey adds.

import type { HandledRow } from '@contracts';
import type { NavRole } from '../../app/nav';

/** The delays the card offers, in minutes after the resolution. The server takes any whole number of 15 to 1440. */
export const DELAY_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 15, label: '15 min' },
  { value: 60, label: '1 h' },
  { value: 240, label: '4 h' },
  { value: 1440, label: 'Next day' },
];

export function delayLabel(minutes: number): string {
  return DELAY_OPTIONS.find((o) => o.value === minutes)?.label ?? `${minutes} min`;
}

/** The offered delays, with a stored delay the card does not offer kept in its place so the select can show it. */
export function delayOptionsFor(minutes: number): { value: number; label: string }[] {
  if (DELAY_OPTIONS.some((o) => o.value === minutes)) return [...DELAY_OPTIONS];
  return [...DELAY_OPTIONS, { value: minutes, label: delayLabel(minutes) }].sort((a, b) => a.value - b.value);
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** The satisfaction cell's tooltip: how many answers its average rests on. */
export function satisfactionTitle(s: HandledRow['satisfaction']): string {
  if (s === null || s.answers === 0) return 'No answers in this range';
  return `${s.answers} ${plural(s.answers, 'answer', 'answers')}`;
}

/** The card's count line. */
export function answeredLine(n: number): string {
  return `${n} ${plural(n, 'answer', 'answers')} in the last 30 days`;
}

/** The link under the table is for an admin who can switch the survey on; `enabled` is null until the settings are read. */
export function surveyHint({ role, enabled }: { role: NavRole; enabled: boolean | null }): boolean {
  return role === 'admin' && enabled === false;
}
