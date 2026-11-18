// The suite runner (FD-42): replays each case of a suite through FD-30's dry run and records pass or fail. A case's
// subject is built here from the stored case only (FD-34's playerConversation, id −(1 000 000 000 + case id)), never
// from a request; its history holds only playerMessage rows, so every out row is the assistant's. The runner calls
// deps.assistant.runDry and nothing else of the assistant, and imports nothing that can send: a run writes only the
// suite tables, and the start's audit entry.
//
// Bounds: two cases at a time, one run per install (in memory until the last run has settled, and in the table), a
// time limit per case and per run, and a token budget. Logs carry run, case and suite ids, outcomes, error classes,
// tokens and milliseconds only: never inputs, replies, titles, names or numbers.

import { performance } from 'node:perf_hooks';
import type { AssistantEngine, TurnSubject } from '../assistant/engine.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { activeIn, offerIn, placedOffer } from '../assistant/trace.js';
import { recordAudit, type AuditInput } from '../audit/index.js';
import type { MessageRow, ModelChoice, TestErrorCode, TestRunView, TestStopReason, TestTurn } from '../contracts.js';
import { tx } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { nowIso } from '../lib/clock.js';
import { PLAYGROUND_HISTORY, pausedBy, playerConversation, playerMessage } from '../playground/sessions.js';
import { checkCase } from './check.js';
import { runModel, setupFingerprint } from './fingerprint.js';
import { endRun, getRun, getSuite, insertRun, pruneRuns, recordResult, runningRun, runsStartedWithin, suiteCases, addRunTokens, type StoredCase } from './store.js';

export interface RunLimits {
  /** cases at a time */
  concurrency: number;
  /** a case past this is an error, `timeout`, and the run goes on */
  caseMs: number;
  /** a run past this stops, `timeout` */
  runMs: number;
  /** tokens a run may spend before it stops, `budget` */
  budget: number;
  /** what a turn that reports no usage counts, when it may have asked a model */
  nullUsage: number;
}

export const RUN_LIMITS: RunLimits = { concurrency: 2, caseMs: 180_000, runMs: 15 * 60_000, budget: 1_500_000, nullUsage: 4_000 };
/** Starts allowed in any rolling hour, across suites. */
export const STARTS_PER_HOUR = 20;
const HOUR_MS = 3_600_000;
/** A case's conversation id is −(this + case id): never a session's (−session id) nor a saved row's. */
export const CASE_ID_OFFSET = 1_000_000_000;

export type RunRefusal = 'not_found' | 'empty_suite' | 'run_in_progress' | 'too_many_runs';

/** A start the runner refused; the route answers with its code. */
export class RunRefused extends Error {
  override name = 'RunRefused';
  constructor(readonly code: RunRefusal) {
    super(code);
  }
}

export interface SuiteRunner {
  /**
   * Starts the suite's run in the background, or throws RunRefused. Records `test_run.start` with the run. `o` is
   * FD-105's model comparison: the caller builds the engine, so the runner imports none.
   */
  start(
    suiteId: number,
    actor: AuditInput['actor'],
    o?: {
      /** the run's model, recorded as `<provider>:<model>` and the fingerprint's model part */
      model?: ModelChoice;
      /** the dry runner for that model; default deps.assistant */
      assistant?: Pick<AssistantEngine, 'runDry'>;
      /** called once, after the run has settled and the runner is free, with its final row; a throw is logged */
      onEnd?: (run: TestRunView) => void;
    },
  ): TestRunView;
  /** Stops the run at once; null when there is no such run. A run that is not running is returned as it is. */
  stop(runId: number, reason: 'staff' | 'shutdown'): TestRunView | null;
  /** Stops the running run, as `shutdown`. */
  stopAll(): void;
  /** Resolves once no run is in flight: its last writes have landed. */
  idle(): Promise<void>;
}

interface RunningCase {
  ctl: AbortController;
  c: StoredCase;
  position: number;
  turns: TestTurn[];
  /** performance.now() at its start: a halt logs its elapsed time too */
  t0: number;
  /** its result is written: whatever runDry does next changes nothing */
  settled: boolean;
}

interface ActiveRun {
  id: number;
  suiteId: number;
  cases: StoredCase[];
  /** the index of the next case to start */
  next: number;
  running: Map<number, RunningCase>;
  tokens: number;
  stopped: TestStopReason | null;
  /** a comparison's engine for this run; null: deps.assistant, read at each call */
  assistant: Pick<AssistantEngine, 'runDry'> | null;
}

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/**
 * What a turn counts against the budget. A turn that reports no usage counts `nullUsage` only when it may have asked a
 * model, which it did by classifying (an error included) or by failing; a turn ended in code alone counts 0 (A3, A10).
 */
function spentOn(t: Pick<TestTurn, 'outcome' | 'steps' | 'tokens_in' | 'tokens_out'>, nullUsage: number): number {
  if (t.tokens_in !== null || t.tokens_out !== null) return (t.tokens_in ?? 0) + (t.tokens_out ?? 0);
  return t.outcome === 'failed' || t.steps.some((s) => s.kind === 'classified') ? nullUsage : 0;
}
const errorFor = (reason: TestStopReason): TestErrorCode => (reason === 'budget' || reason === 'timeout' ? reason : 'stopped');

export function createSuiteRunner(deps: AppDeps, limits: Partial<RunLimits> = {}): SuiteRunner {
  const L: RunLimits = { ...RUN_LIMITS, ...limits };
  let active: ActiveRun | null = null;
  let current: Promise<void> | null = null;

  /** Writes a case's result once; the case's later news is ignored. */
  function settle(a: ActiveRun, rc: RunningCase, r: { outcome: 'passed' | 'failed' | 'error'; failures?: ReturnType<typeof checkCase>; error_code?: TestErrorCode | null }, ms: number): void {
    if (rc.settled) return;
    rc.settled = true;
    a.running.delete(rc.c.id);
    const written = recordResult(deps.db, a.id, {
      case_id: rc.c.id,
      case_title: rc.c.title,
      position: rc.position,
      outcome: r.outcome,
      failures: r.failures ?? [],
      error_code: r.error_code ?? null,
      turns: rc.turns,
    });
    const tokens = rc.turns.reduce((n, t) => n + spentOn(t, L.nullUsage), 0);
    deps.log.info({ run_id: a.id, case_id: rc.c.id, outcome: r.outcome, error_code: r.error_code ?? null, tokens, ms: Math.round(ms) }, 'suite case');
    // The run is gone (its suite was deleted): nothing to record the rest on.
    if (!written && a.stopped === null) halt(a, 'staff', false);
  }

  /** Stops the run: marks it at once, ends the running cases as errors and skips the rest. */
  function halt(a: ActiveRun, reason: TestStopReason, write = true): void {
    if (a.stopped !== null) return;
    a.stopped = reason;
    const running = [...a.running.values()];
    if (write) {
      tx(deps.db, () => {
        endRun(deps.db, a.id, 'stopped', reason);
        for (const rc of running) settle(a, rc, { outcome: 'error', error_code: errorFor(reason) }, performance.now() - rc.t0);
        for (const [i, c] of a.cases.entries()) {
          if (i < a.next) continue;
          recordResult(deps.db, a.id, { case_id: c.id, case_title: c.title, position: i + 1, outcome: 'skipped', failures: [], error_code: null, turns: null });
        }
      });
    } else {
      for (const rc of running) rc.settled = true;
    }
    a.next = a.cases.length;
    for (const rc of running) rc.ctl.abort();
    deps.log.info({ run_id: a.id, stop_reason: reason }, 'suite run stopping');
  }

  async function runCase(a: ActiveRun, c: StoredCase, position: number): Promise<void> {
    const rc: RunningCase = { ctl: new AbortController(), c, position, turns: [], t0: performance.now(), settled: false };
    a.running.set(c.id, rc);
    const ms = (): number => performance.now() - rc.t0;
    const timer = setTimeout(() => {
      settle(a, rc, { outcome: 'error', error_code: 'timeout' }, ms());
      rc.ctl.abort();
    }, L.caseMs);
    timer.unref?.();
    try {
      const id = -(CASE_ID_OFFSET + c.id);
      const row = playerConversation(deps.db, { id, channel: c.channel, patient_id: c.patient_id }, c.id);
      if ('error' in row) {
        settle(a, rc, { outcome: 'error', error_code: row.error }, ms());
        return;
      }
      let conversation = row;
      const history: MessageRow[] = [];
      let offered: TurnSubject['offered'];
      let active: TurnSubject['active'];
      for (const input of c.inputs) {
        if (rc.settled) return;
        history.push(playerMessage(id, history.length + 1, { direction: 'in', body: input, at: nowIso() }));
        const subject: TurnSubject = { conversation, history: history.slice(-PLAYGROUND_HISTORY), input: [input], ...(offered ? { offered } : {}), ...(active ? { active } : {}) };
        const r = await (a.assistant ?? deps.assistant).runDry(subject, { signal: rc.ctl.signal });
        if (rc.settled) return;
        const endedAt = nowIso();
        rc.turns.push({ input, reply: r.reply, outcome: r.outcome, steps: r.steps, tokens_in: r.tokens_in, tokens_out: r.tokens_out, latency_ms: r.latency_ms });
        if (r.reply !== null) history.push(playerMessage(id, history.length + 1, { direction: 'out', body: r.reply, at: endedAt }));
        // The newest successful find_slots so far, read from the last step back, with its turn's time (FD-110). When
        // that turn placed a scenario, the offer carries its scenario and via, for the pick hint (FD-129), as the
        // Playground's does.
        for (let i = r.steps.length - 1; i >= 0; i -= 1) {
          const options = offerIn(r.steps[i]);
          if (options) {
            const placed = placedOffer(r.steps);
            offered = { at: endedAt, options, ...(placed ? { scenario_key: placed.scenario_key, via: placed.via } : {}) };
            break;
          }
        }
        // The scenario this turn leaves the case in, as the Playground's newest turn does (FD-161).
        const left = activeIn(r.outcome, r.steps);
        active = left ? { at: endedAt, ...left } : undefined;
        // A hand-off that paused the assistant holds for the rest of the case, as in the Playground.
        if (pausedBy(r.steps)) conversation = { ...conversation, assistant: 'paused', assistant_paused_until: null };
        const spent = spentOn(r, L.nullUsage);
        a.tokens += spent;
        addRunTokens(deps.db, a.id, spent);
        if (a.tokens >= L.budget) {
          halt(a, 'budget');
          return;
        }
      }
      const failures = checkCase(c.expect, rc.turns, { humanName: humanFirstName(getAssistantSettings(deps.db)) });
      settle(a, rc, { outcome: failures.length === 0 ? 'passed' : 'failed', failures }, ms());
    } catch (err) {
      if (!rc.settled) deps.log.warn({ run_id: a.id, case_id: c.id, err_class: classOf(err) }, 'suite case engine failed');
      settle(a, rc, { outcome: 'error', error_code: 'engine_failed' }, ms());
    } finally {
      clearTimeout(timer);
      a.running.delete(c.id);
    }
  }

  async function worker(a: ActiveRun): Promise<void> {
    while (a.stopped === null && a.next < a.cases.length) {
      const i = a.next;
      a.next += 1;
      await runCase(a, a.cases[i] as StoredCase, i + 1);
    }
  }

  async function execute(a: ActiveRun): Promise<void> {
    const t0 = performance.now();
    const timer = setTimeout(() => halt(a, 'timeout'), L.runMs);
    timer.unref?.();
    try {
      await Promise.all(Array.from({ length: Math.min(L.concurrency, a.cases.length) }, () => worker(a)));
    } finally {
      clearTimeout(timer);
    }
    if (a.stopped === null) {
      const r = getRun(deps.db, a.id);
      if (r) endRun(deps.db, a.id, r.cases_passed === r.cases_total ? 'passed' : 'failed', null);
    }
    pruneRuns(deps.db, a.suiteId);
    const r = getRun(deps.db, a.id);
    deps.log.info(
      {
        run_id: a.id,
        suite_id: a.suiteId,
        state: r?.state ?? null,
        stop_reason: r?.stop_reason ?? null,
        passed: r?.cases_passed ?? 0,
        failed: r?.cases_failed ?? 0,
        errors: r?.cases_error ?? 0,
        tokens: a.tokens,
        ms: Math.round(performance.now() - t0),
      },
      'suite run ended',
    );
  }

  return {
    start(suiteId, actor, o) {
      const suite = getSuite(deps.db, suiteId);
      if (!suite) throw new RunRefused('not_found');
      const cases = suiteCases(deps.db, suiteId);
      if (cases.length === 0) throw new RunRefused('empty_suite');
      if (active !== null || runningRun(deps.db) !== null) throw new RunRefused('run_in_progress');
      if (runsStartedWithin(deps.db, HOUR_MS) >= STARTS_PER_HOUR) throw new RunRefused('too_many_runs');
      const run = tx(deps.db, () => {
        const model = o?.model === undefined ? undefined : `${o.model.provider}:${o.model.model}`;
        const r = insertRun(deps.db, { suite_id: suiteId, model: model ?? runModel(deps.db), setup_fingerprint: setupFingerprint(deps.db, model), cases_total: cases.length });
        recordAudit(deps.db, { actor, action: 'test_run.start', target: { kind: 'test_run', id: r.id }, detail: { suite: suiteId } });
        return r;
      });
      const a: ActiveRun = { id: run.id, suiteId, cases, next: 0, running: new Map(), tokens: 0, stopped: null, assistant: o?.assistant ?? null };
      active = a;
      deps.log.info({ run_id: run.id, suite_id: suiteId, cases: cases.length }, 'suite run started');
      const p: Promise<void> = execute(a)
        .catch((err: unknown) => deps.log.error({ run_id: a.id, err_class: classOf(err) }, 'suite run failed'))
        .finally(() => {
          if (active === a) active = null;
          if (current === p) current = null;
          // After the runner is free, so the hook may start the next run (FD-105's second model).
          if (o?.onEnd) {
            try {
              const final = getRun(deps.db, a.id);
              if (final) o.onEnd(final);
            } catch (err) {
              deps.log.error({ run_id: a.id, err_class: classOf(err) }, 'suite run end hook failed');
            }
          }
        });
      current = p;
      return run;
    },
    stop(runId, reason) {
      if (active !== null && active.id === runId) {
        halt(active, reason);
        return getRun(deps.db, runId);
      }
      const r = getRun(deps.db, runId);
      // A row left running with nothing in flight for it: end it as asked.
      if (r?.state === 'running') {
        endRun(deps.db, runId, 'stopped', reason);
        return getRun(deps.db, runId);
      }
      return r;
    },
    stopAll() {
      if (active !== null) halt(active, 'shutdown');
    },
    async idle() {
      while (current !== null) await current;
    },
  };
}
