// The comparison's words and figures, pure (FD-105). Nothing here reads the clock: the caller passes `now`.
import type { CompareView, ModelChoice, ModelOption, TestResultView } from '@contracts';

export type Side = 'a' | 'b';

export interface SideFigures {
  /** passed / total of the run, 0–1; null for a run with no cases */
  passRate: number | null;
  /** the median over the cases of a case's turns' latency; null when no case kept its turns */
  medianMs: number | null;
  tokens: number;
}

export interface Header {
  a: SideFigures;
  b: SideFigures | null;
  /** the side with the better figure; null for a tie, or until both runs have ended */
  better: { passRate: Side | null; medianMs: Side | null; tokens: Side | null };
}

export interface Cell {
  result: TestResultView;
  /** the last turn's reply; null when no turn replied */
  reply: string | null;
  latencyMs: number | null;
  tokens: number | null;
}

export interface Row {
  caseId: number;
  title: string;
  a: Cell | null;
  b: Cell | null;
  /** the two outcomes differ */
  differs: boolean;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? null) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

/** A case's time: its turns' latencies added up; null once its turns are pruned. */
const caseMs = (r: TestResultView | null): number | null => (r?.turns ? r.turns.reduce((n, t) => n + t.latency_ms, 0) : null);

/** A case's tokens, in and out over its turns; null when the model reported none. */
const caseTokens = (r: TestResultView | null): number | null => {
  if (!r?.turns) return null;
  let sum: number | null = null;
  for (const t of r.turns) if (t.tokens_in !== null || t.tokens_out !== null) sum = (sum ?? 0) + (t.tokens_in ?? 0) + (t.tokens_out ?? 0);
  return sum;
};

const figures = (run: CompareView['a'], results: (TestResultView | null)[]): SideFigures => ({
  passRate: run.cases_total > 0 ? run.cases_passed / run.cases_total : null,
  medianMs: median(results.map(caseMs).filter((n): n is number => n !== null)),
  tokens: run.tokens,
});

/** The side that has the better of two figures, `lower` or higher; null for a tie or a missing figure. */
function winner(a: number | null, b: number | null, lower: boolean): Side | null {
  if (a === null || b === null || a === b) return null;
  return (a < b) === lower ? 'a' : 'b';
}

/** The header's three figures per model; the better one is named once both runs have ended. */
export function header(view: CompareView): Header {
  const a = figures(view.a, view.cases.map((c) => c.a));
  const b = view.b ? figures(view.b, view.cases.map((c) => c.b)) : null;
  const ended = view.b !== null && view.a.state !== 'running' && view.b.state !== 'running';
  if (!b || !ended) return { a, b, better: { passRate: null, medianMs: null, tokens: null } };
  return {
    a,
    b,
    better: {
      passRate: winner(a.passRate, b.passRate, false),
      medianMs: winner(a.medianMs, b.medianMs, true),
      tokens: winner(a.tokens, b.tokens, true),
    },
  };
}

const cell = (result: TestResultView | null): Cell | null =>
  result && {
    result,
    reply: result.turns?.at(-1)?.reply ?? null,
    latencyMs: caseMs(result),
    tokens: caseTokens(result),
  };

/** One row per case, in the suite's order as the server sends them; a side with no result is null. */
export function rows(view: CompareView): Row[] {
  return view.cases.map((c) => ({
    caseId: c.case_id,
    title: c.case_title,
    a: cell(c.a),
    b: cell(c.b),
    differs: c.a?.outcome !== c.b?.outcome,
  }));
}

/** How long, after a settled, the page still waits for b to start before it says b did not. */
export const B_START_GRACE_MS = 30_000;

export type Phase = 'running_a' | 'starting_b' | 'running_b' | 'done' | 'b_not_started';

/** Where a comparison stands: b waits on a, runs, or never started (a stopped, or a refusal at b's start). */
export function phase(view: CompareView, nowMs: number): Phase {
  if (view.a.state === 'running') return 'running_a';
  if (view.b) return view.b.state === 'running' ? 'running_b' : 'done';
  const settledOk = view.a.state === 'passed' || view.a.state === 'failed';
  const since = nowMs - Date.parse(view.a.finished_at ?? view.created_at);
  return settledOk && since < B_START_GRACE_MS ? 'starting_b' : 'b_not_started';
}

/** The view polls while a run is running or b is about to start. */
export const polls = (p: Phase): boolean => p === 'running_a' || p === 'starting_b' || p === 'running_b';

/** A model in one string, as a run records it: `<provider>:<model>`. */
export const modelName = (c: ModelChoice): string => `${c.provider}:${c.model}`;

/** The two Selects' option value for a choice; a model name may hold `:`, the provider never does. */
export const optionKey = (c: ModelChoice): string => modelName(c);

/** The choice an option value names, from the server's list; null when the list has no such entry. */
export function choiceOf(options: readonly ModelOption[], key: string): ModelChoice | null {
  const o = options.find((x) => optionKey(x) === key);
  return o ? { provider: o.provider, model: o.model } : null;
}

/** What each refusal says, by its code (the server sends codes, never words). */
export function compareRefusalText(code: string): string {
  switch (code) {
    case 'same_model':
      return 'Pick two different models.';
    case 'unknown_model':
      return 'One of those models is no longer set up. Reopen this window to see the current list.';
    case 'invalid_input':
      return 'That choice could not be read. Reopen this window and try again.';
    case 'not_found':
      return 'This suite is gone.';
    case 'empty_suite':
      return 'Add a case to this suite before comparing models.';
    case 'run_in_progress':
      return 'A test run is already going. Wait for it to finish, then compare.';
    case 'too_many_runs':
      return 'Too many runs this hour. A comparison counts as two. Try again later.';
    case 'forbidden':
      return 'Only admins compare models.';
    case 'unauthorized':
      return 'You are signed out. Sign in again.';
    default:
      return 'The comparison could not start.';
  }
}
