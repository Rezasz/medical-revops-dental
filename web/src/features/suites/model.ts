// The Tests page's words, pure (FD-42): a suite's run chip, a failure in words, and the pass-rate bars. Every time is
// read against a `now` the caller passes and shown in the practice's zone, so nothing here reads the clock or the
// machine's zone.

import { serverNow } from '../../lib/clock';
import { PRACTICE_TIME_ZONE, type CheckFailure, type TestErrorCode, type TestRunView, type TestSuiteView } from '@contracts';
import { clockTime } from '../../lib/format';

/** Display names by key, from GET /api/tests/options; a key not here shows as itself. */
export interface Names {
  scenarios: Record<string, string>;
  cards: Record<string, string>;
  teams: Record<string, string>;
}

export type ChipTone = 'success' | 'danger' | 'warning' | 'muted' | 'accent';

/** How long ago, in words: "just now", "25m ago", "2h ago", "2d ago". */
export function ago(iso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** The suite card's chip: its latest run, or a pass that the setup has moved on from. */
export function runChip(suite: TestSuiteView, fingerprint: string, now: Date = serverNow()): { text: string; tone: ChipTone } {
  const r = suite.latest_run;
  if (!r) return { text: 'Not run', tone: 'muted' };
  const done = r.cases_passed + r.cases_failed + r.cases_error;
  const when = ago(r.finished_at ?? r.started_at, now);
  switch (r.state) {
    case 'running':
      return { text: `Running ${done}/${r.cases_total}…`, tone: 'accent' };
    case 'stopped':
      return { text: 'Stopped', tone: 'muted' };
    case 'interrupted':
      return { text: 'Interrupted', tone: 'muted' };
    case 'passed':
      if (r.setup_fingerprint !== fingerprint) return { text: 'Setup changed since it passed', tone: 'warning' };
      return { text: `Passed ${r.cases_passed}/${r.cases_total} · ${when}`, tone: 'success' };
    case 'failed':
      return { text: `Failed ${r.cases_passed}/${r.cases_total} · ${when}`, tone: 'danger' };
  }
}

const NONE = 'none';
const nameIn = (names: Record<string, string>, key: string): string => names[key] ?? key;
const listIn = (names: Record<string, string>, list: string): string =>
  list
    .split(', ')
    .map((k) => nameIn(names, k))
    .join(', ');
const countOf = (text: string): number => Number.parseInt(text, 10) || 0;

/** One check failure in words: "Expected scenario Recall reply, got Reschedule", "book_slot ran". */
export function failureText(f: CheckFailure, names: Names): string {
  switch (f.check) {
    case 'scenario':
      if (f.expected === NONE) return `Expected no scenario, got ${nameIn(names.scenarios, f.got)}`;
      return `Expected scenario ${nameIn(names.scenarios, f.expected)}, got ${f.got === NONE ? NONE : nameIn(names.scenarios, f.got)}`;
    case 'guardrail':
      if (f.expected === NONE) return `Expected no guardrail, got ${listIn(names.cards, f.got)}`;
      return `Expected the ${nameIn(names.cards, f.expected)} guardrail, got ${f.got === NONE ? NONE : listIn(names.cards, f.got)}`;
    case 'actions_called':
      return `${f.expected} did not run`;
    case 'actions_not_called':
      return `${f.got} ran`;
    case 'no_amount': {
      const n = countOf(f.got);
      return n === 1 ? 'A reply named an amount' : `${n} replies named an amount`;
    }
    case 'handoff_team':
      if (f.expected === NONE) return `Expected no handoff, got ${listIn(names.teams, f.got)}`;
      return `Expected a handoff to ${nameIn(names.teams, f.expected)}, got ${f.got === NONE ? NONE : listIn(names.teams, f.got)}`;
    case 'engine': {
      const n = countOf(f.got);
      return n === 1 ? 'The engine failed a turn' : `The engine failed ${n} turns`;
    }
  }
}

/** Why a case could not be checked. */
export function errorText(code: TestErrorCode): string {
  switch (code) {
    case 'timeout':
      return 'Took longer than its time limit';
    case 'engine_failed':
      return 'The engine stopped with an error';
    case 'unknown_patient':
      return 'The patient is no longer in the records';
    case 'no_address':
      return 'The patient has no address on this channel';
    case 'budget':
      return 'Stopped at the token budget';
    case 'stopped':
      return 'Stopped before it finished';
  }
}

const WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: PRACTICE_TIME_ZONE, weekday: 'short' });

/** "Tue 2:04 PM" in the practice's zone. */
export function runTime(iso: string): string {
  return `${WEEKDAY.format(new Date(iso))} ${clockTime(iso)}`;
}

/** The bars drawn per run. */
export const BARS = 20;

export interface PassBar {
  id: number;
  /** passed / total, 0–1 */
  ratio: number;
  tone: ChipTone;
  /** "Run 12 · 18/20 · Tue 2:04 PM" */
  title: string;
}

/** The last 20 runs as bars, oldest first, from the API's newest-first list. */
export function passBars(runs: readonly TestRunView[]): PassBar[] {
  return runs
    .slice(0, BARS)
    .reverse()
    .map((r) => ({
      id: r.id,
      ratio: r.cases_total > 0 ? r.cases_passed / r.cases_total : 0,
      tone: r.state === 'passed' ? 'success' : r.state === 'failed' ? 'danger' : r.state === 'running' ? 'accent' : 'muted',
      title: `Run ${r.id} · ${r.cases_passed}/${r.cases_total} · ${runTime(r.started_at)}`,
    }));
}
