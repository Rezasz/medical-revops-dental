// The Runs tab's logic (spec §6.5, FD-46), pure: the filters and their URL, the words of an outcome, which actions a
// row offers, and the Stop sentence. Nothing here reads the clock or fetches.

import { PRACTICE_TIME_ZONE, RUN_EXIT_REASONS, type ExitCondition, type RunExitReason, type RunRow, type RunState, type WorkflowsApi } from '@contracts';
import { EXIT_WORDS, GOAL_WORDS } from './model';

export const RUN_FILTERS: { id: RunState; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'paused', label: 'Paused' },
  { id: 'exited', label: 'Exited' },
  { id: 'completed', label: 'Completed' },
];

export interface RunFilters {
  state: RunState;
  step?: string;
  exit?: RunExitReason;
}

/** The runs call's query for these filters; the exit reason belongs to Exited alone. */
export function runsQuery(f: RunFilters): WorkflowsApi['GET /api/workflows/:key/runs']['query'] {
  return { state: f.state, ...(f.step ? { step: f.step } : {}), ...(f.state === 'exited' && f.exit ? { exit: f.exit } : {}) };
}

const STEP_ID = /^s[0-9]{1,3}$/;

/** The filters in a page's URL (`state`, `step`, `exit`): Active when there is none, and a value the server would refuse is dropped. */
export function filtersFromSearch(search: URLSearchParams): RunFilters {
  const state = RUN_FILTERS.find((f) => f.id === search.get('state'))?.id ?? 'active';
  const step = search.get('step') ?? '';
  const exit = RUN_EXIT_REASONS.find((r) => r === search.get('exit'));
  return { state, ...(STEP_ID.test(step) ? { step } : {}), ...(state === 'exited' && exit ? { exit } : {}) };
}

/** The URL's query for these filters, on the Runs tab; Active is the default and is left out. */
export function searchFromFilters(f: RunFilters): string {
  const parts = ['tab=runs'];
  if (f.state !== 'active') parts.push(`state=${f.state}`);
  if (f.step) parts.push(`step=${encodeURIComponent(f.step)}`);
  if (f.state === 'exited' && f.exit) parts.push(`exit=${f.exit}`);
  return parts.join('&');
}

/** How a run ended: by its goal when it reached one, whatever else is recorded as its end. */
export function exitWords(reason: RunExitReason, goal: ExitCondition | null): string {
  return goal ? GOAL_WORDS[goal] : EXIT_WORDS[reason];
}

/** "Nov 9": a practice day (Phoenix), never the browser's. */
export function runDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { timeZone: PRACTICE_TIME_ZONE, month: 'short', day: 'numeric' });
}

/** The Outcome column: "Booked · Nov 9", "Opted out"; null for a run that is still going. */
export function outcomeLine(r: RunRow): string | null {
  if (r.state !== 'exited' && r.state !== 'completed') return null;
  const word = r.exit_reason ? exitWords(r.exit_reason, r.goal) : r.goal ? GOAL_WORDS[r.goal] : r.state === 'exited' ? 'Exited' : 'Finished';
  return r.goal && r.goal_at ? `${word} · ${runDate(r.goal_at)}` : word;
}

/** "Ended Nov 9" on an exited or completed row that has its end time. */
export function endedLine(r: RunRow): string | null {
  return (r.state === 'exited' || r.state === 'completed') && r.ended_at ? `Ended ${runDate(r.ended_at)}` : null;
}

export type RunAction = 'pause' | 'resume' | 'stop';

/** What a row offers: pause and stop from Active, resume (admins only) and stop from Paused, nothing once it has ended. */
export function runActions(r: RunRow, isAdmin: boolean): RunAction[] {
  if (r.state === 'active') return ['pause', 'stop'];
  if (r.state === 'paused') return isAdmin ? ['resume', 'stop'] : ['stop'];
  return [];
}

/** The Stop confirm: the workflow and the first name the row already holds; no new field. */
export function stopConfirm(workflow: string, name: string | null): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return `Stop ${workflow} for ${first || 'this patient'}? They won't get more messages from it.`;
}

/** The rows with `updated` in place of the row of its id; a row that is not listed is not added. */
export function withRow(rows: RunRow[], updated: RunRow): RunRow[] {
  return rows.map((r) => (r.id === updated.id ? updated : r));
}
