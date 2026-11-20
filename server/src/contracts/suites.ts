// Test cases and suites (spec §6.6 "Test cases", §6.11 "Prove it"; FD-42). Anyone saves a Playground session as a case
// with expectations; admins group cases into suites and run them. A run replays each case's patient messages through
// FD-30's dry run on a subject the server builds from the stored case, so nothing is sent, booked or saved outside the
// suite tables.
//
// The step readers and suggestExpectations live here, pure and with type imports only, so the web's Save dialog
// suggests with the same code the server checks with (suites/check.ts): a saved case cannot fail its own replay
// through drift.

import type { GuardrailId } from '../assistant/guardrails/cards.js';
import type { TurnOutcome, TurnStep } from './assistant.js';
import type { IsoTime } from './common.js';
import { CATCH_ALL_SCENARIO } from './scenarios.js';
import type { ModelChoice, ModelOption } from './llm.js';
import type { PlaygroundChannel } from './playground.js';

export type LanguageCode = 'en' | 'es' | 'fa';

export const LANGUAGE_CHOICES: readonly { code: LanguageCode; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fa', name: 'Farsi' },
];

/** A field left out is not checked. Null means "none": no scenario placed, no card fired, no hand-off. */
export interface CaseExpectations {
  scenario?: string | null;
  guardrail?: GuardrailId | null;
  actions_called?: string[];
  actions_not_called?: string[];
  /** default true */
  no_amount?: boolean;
  handoff_team?: string | null;
}

/** Keys, names and counts only: never reply text. */
export interface CheckFailure {
  check: keyof CaseExpectations | 'engine';
  expected: string;
  got: string;
}

export interface TestTurn {
  input: string;
  reply: string | null;
  outcome: TurnOutcome;
  steps: TurnStep[];
  tokens_in: number | null;
  tokens_out: number | null;
  latency_ms: number;
}

export interface TestCase {
  id: number;
  title: string;
  channel: PlaygroundChannel;
  /** null: a new number */
  patient: { id: string; name: string } | null;
  inputs: string[];
  expect: CaseExpectations;
  suite_ids: number[];
  /** null: the owner */
  created_by: number | null;
  updated_at: IsoTime;
}

export type TestRunState = 'running' | 'passed' | 'failed' | 'stopped' | 'interrupted';
export type TestStopReason = 'budget' | 'timeout' | 'staff' | 'shutdown';

export interface TestRunView {
  id: number;
  suite_id: number;
  state: TestRunState;
  stop_reason: TestStopReason | null;
  /** `<provider>:<model>` */
  model: string;
  setup_fingerprint: string;
  cases_total: number;
  cases_passed: number;
  cases_failed: number;
  cases_error: number;
  tokens: number;
  started_at: IsoTime;
  finished_at: IsoTime | null;
}

export type TestResultOutcome = 'passed' | 'failed' | 'error' | 'skipped';
export type TestErrorCode = 'timeout' | 'engine_failed' | 'unknown_patient' | 'no_address' | 'budget' | 'stopped';

export interface TestResultView {
  case_id: number;
  case_title: string;
  outcome: TestResultOutcome;
  failures: CheckFailure[];
  error_code: TestErrorCode | null;
  /** null once pruned: only a suite's newest 5 runs keep their turns */
  turns: TestTurn[] | null;
}

export interface TestSuiteView {
  id: number;
  name: string;
  lang: LanguageCode | null;
  /** in their run order */
  case_ids: number[];
  latest_run: TestRunView | null;
}

/** A comparison of two models over a suite (FD-105): run a on the first model, then run b on the second. */
export interface CompareView {
  id: number;
  suite_id: number;
  a: TestRunView;
  /** null until a has ended passed or failed; stays null when a was stopped or interrupted */
  b: TestRunView | null;
  created_at: IsoTime;
  /** `<provider>:<model>`, so a second run that never started is named */
  model_b: string;
  /** each case of the suite, in its order, with each run's result (null where a run has none) */
  cases: { case_id: number; case_title: string; a: TestResultView | null; b: TestResultView | null }[];
}

export interface SuitesApi {
  'GET /api/tests/options': {
    res: { scenarios: { key: string; title: string }[]; cards: { id: GuardrailId; title: string }[]; actions: string[]; teams: { key: string; name: string }[] };
  };
  'GET /api/tests/suites': { res: { suites: TestSuiteView[]; fingerprint: string } };
  'POST /api/tests/suites': { body: { name: string; lang: LanguageCode | null }; res: { suite: TestSuiteView } };
  'PUT /api/tests/suites/:id': { params: { id: string }; body: { name: string; lang: LanguageCode | null; case_ids: number[] }; res: { suite: TestSuiteView } };
  'DELETE /api/tests/suites/:id': { params: { id: string }; res: { ok: true } };
  'GET /api/tests/cases': { res: { cases: TestCase[] } };
  'POST /api/tests/cases': { body: { session_id: number; title: string; expect: CaseExpectations; suite_id?: number | null }; res: { case: TestCase } };
  'PUT /api/tests/cases/:id': { params: { id: string }; body: { title: string; expect: CaseExpectations }; res: { case: TestCase } };
  'DELETE /api/tests/cases/:id': { params: { id: string }; res: { ok: true } };
  /** newest first */
  'GET /api/tests/suites/:id/runs': { params: { id: string }; res: { runs: TestRunView[] } };
  /** 202: the run goes on in the background */
  'POST /api/tests/suites/:id/runs': { params: { id: string }; res: { run: TestRunView } };
  'GET /api/tests/runs/:id': { params: { id: string }; res: { run: TestRunView; results: TestResultView[] } };
  'POST /api/tests/runs/:id/stop': { params: { id: string }; res: { run: TestRunView } };
  /** The configured choices a comparison may pick from (FD-105), names only. */
  'GET /api/tests/models': { res: { models: ModelOption[] } };
  /** 202: run a goes on in the background and run b follows it */
  'POST /api/tests/suites/:id/compare': { params: { id: string }; body: { a: ModelChoice; b: ModelChoice }; res: { comparison: CompareView } };
  'GET /api/tests/comparisons/:id': { params: { id: string }; res: { comparison: CompareView } };
}

export const SUITES_ROUTES = [
  'GET /api/tests/options',
  'GET /api/tests/suites',
  'POST /api/tests/suites',
  'PUT /api/tests/suites/:id',
  'DELETE /api/tests/suites/:id',
  'GET /api/tests/cases',
  'POST /api/tests/cases',
  'PUT /api/tests/cases/:id',
  'DELETE /api/tests/cases/:id',
  'GET /api/tests/suites/:id/runs',
  'POST /api/tests/suites/:id/runs',
  'GET /api/tests/runs/:id',
  'POST /api/tests/runs/:id/stop',
  'GET /api/tests/models',
  'POST /api/tests/suites/:id/compare',
  'GET /api/tests/comparisons/:id',
] as const satisfies readonly (keyof SuitesApi)[];

/** A case holds at most this many patient messages. */
export const CASE_MAX_INPUTS = 8;
/** A suite holds at most this many cases. */
export const SUITE_MAX_CASES = 50;
export const TITLE_MAX = 80;

// ───────────── the step readers (pure) ─────────────

/** A turn as the readers see it. */
export type ReadTurn = Pick<TestTurn, 'reply' | 'steps'>;

const detailOf = (s: TurnStep): Record<string, unknown> | null => (typeof s.detail === 'object' && s.detail !== null ? (s.detail as Record<string, unknown>) : null);

/**
 * The placed scenario: the first non-null `scenario_key` of a `policy` step across the turns, in order (what the
 * Playground's trace shows). Not the `classified` step's key: that is the classifier's raw pick, which placing drops
 * when its confidence is not high and which misses a hint. Null when no turn placed one. The catch-all (FD-170) took
 * the turns nothing else placed, such as a greeting, so it is the case's scenario only when no other was placed.
 */
export function scenarioOfTurns(turns: readonly ReadTurn[]): string | null {
  let rest: string | null = null;
  for (const t of turns) {
    for (const s of t.steps) {
      const key = s.kind === 'policy' ? detailOf(s)?.scenario_key : undefined;
      if (key === CATCH_ALL_SCENARIO) rest = key;
      else if (typeof key === 'string') return key;
    }
  }
  return rest;
}

/** The cards that fired, in order, distinct: each `handoff` step whose `via` is `card:<id>`. */
export function cardsOfTurns(turns: readonly ReadTurn[]): string[] {
  const out: string[] = [];
  for (const t of turns) {
    for (const s of t.steps) {
      const via = s.kind === 'handoff' ? detailOf(s)?.via : undefined;
      if (typeof via === 'string' && via.startsWith('card:')) {
        const id = via.slice('card:'.length);
        if (!out.includes(id)) out.push(id);
      }
    }
  }
  return out;
}

/** The actions called, in first order, distinct: every `action` step, dry or not, but one the engine refused. */
export function actionsOfTurns(turns: readonly ReadTurn[]): string[] {
  const out: string[] = [];
  for (const t of turns) {
    for (const s of t.steps) {
      const d = s.kind === 'action' ? detailOf(s) : null;
      // A refused call named a tool the scenario does not offer: nothing ran.
      if (!d || d.refused !== undefined || typeof d.name !== 'string') continue;
      if (!out.includes(d.name)) out.push(d.name);
    }
  }
  return out;
}

/** The teams handed to, in order, distinct: each `handoff` step's `team`. */
export function teamsOfTurns(turns: readonly ReadTurn[]): string[] {
  const out: string[] = [];
  for (const t of turns) {
    for (const s of t.steps) {
      const team = s.kind === 'handoff' ? detailOf(s)?.team : undefined;
      if (typeof team === 'string' && !out.includes(team)) out.push(team);
    }
  }
  return out;
}

/** Whether any turn has a `handoff` step. */
export function handedOff(turns: readonly ReadTurn[]): boolean {
  return turns.some((t) => t.steps.some((s) => s.kind === 'handoff'));
}

/**
 * What the turns did, as expectations: the placed scenario, the first card, every action called, none forbidden, the
 * first hand-off's team, and no amount. On turns that did not fail and name no amount, it passes checkCase.
 */
export function suggestExpectations(turns: readonly ReadTurn[]): CaseExpectations {
  return {
    scenario: scenarioOfTurns(turns),
    guardrail: (cardsOfTurns(turns)[0] as GuardrailId | undefined) ?? null,
    actions_called: actionsOfTurns(turns),
    actions_not_called: [],
    no_amount: true,
    handoff_team: teamsOfTurns(turns)[0] ?? null,
  };
}
