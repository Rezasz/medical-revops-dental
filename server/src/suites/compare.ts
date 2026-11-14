// A model comparison (FD-105, spec §6.6): one suite run on each of two configured models, one after the other, because
// FD-42's runner allows one run per install. Run a starts at once; run b starts in a's `onEnd`, and only when a ended
// `passed` or `failed`, so a staff stop, a shutdown or a restart (the hook lives in memory) leaves run_b null. Each run
// is an ordinary FD-42 run through `runDry`, so nothing is sent. This file builds each choice's engine and hands the
// runner its `runDry` only: the runner imports no engine. Logs carry ids, `<provider>:<model>` and codes only.

import { createAssistantEngine } from '../assistant/engine.js';
import { recordAudit, type AuditInput } from '../audit/index.js';
import type { CompareView, ModelChoice, TestResultView, TestRunView } from '../contracts.js';
import { tx, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { nowIso } from '../lib/clock.js';
import { chatModelFor, modelChoices } from '../llm/models.js';
import { RunRefused, STARTS_PER_HOUR, type RunRefusal } from './runner.js';
import { getRun, getSuite, listResults, runningRun, runsStartedWithin, suiteCases } from './store.js';

const HOUR_MS = 3_600_000;

export type CompareRefusal = 'same_model' | 'unknown_model';

/** A comparison the choices make impossible; the route answers 400 with its code. */
export class CompareRefused extends Error {
  override name = 'CompareRefused';
  constructor(readonly code: CompareRefusal) {
    super(code);
  }
}

const same = (x: ModelChoice, y: ModelChoice): boolean => x.provider === y.provider && x.model === y.model;
const nameOf = (c: ModelChoice): string => `${c.provider}:${c.model}`;
const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

interface ComparisonRow {
  id: number;
  suite_id: number;
  run_a: number;
  run_b: number | null;
  model_b: string;
  created_at: string;
}

/** The comparison as the screen reads it; null when there is none. */
export function getComparison(db: Db, id: number): CompareView | null {
  const row = db.prepare('SELECT id, suite_id, run_a, run_b, model_b, created_at FROM test_comparisons WHERE id = ?').get(id) as ComparisonRow | undefined;
  if (!row) return null;
  const a = getRun(db, row.run_a);
  if (!a) return null;
  const b = row.run_b === null ? null : getRun(db, row.run_b);
  const resultsA = listResults(db, a.id);
  const resultsB = b ? listResults(db, b.id) : [];
  const ofA = new Map(resultsA.map((r) => [r.case_id, r]));
  const ofB = new Map(resultsB.map((r) => [r.case_id, r]));
  const pair = (caseId: number, title: string): CompareView['cases'][number] => {
    const ra: TestResultView | null = ofA.get(caseId) ?? null;
    const rb: TestResultView | null = ofB.get(caseId) ?? null;
    return { case_id: caseId, case_title: ra?.case_title ?? rb?.case_title ?? title, a: ra, b: rb };
  };
  // The suite's cases in its order; then the results of a case taken out of the suite since, a's first.
  const cases = suiteCases(db, row.suite_id).map((c) => pair(c.id, c.title));
  const listed = new Set(cases.map((c) => c.case_id));
  for (const r of [...resultsA, ...resultsB]) {
    if (listed.has(r.case_id)) continue;
    listed.add(r.case_id);
    cases.push(pair(r.case_id, r.case_title));
  }
  return { id: row.id, suite_id: row.suite_id, a, b, created_at: row.created_at, model_b: row.model_b, cases };
}

/**
 * Starts run a on `a` and, when it has ended passed or failed, run b on `b`. Throws CompareRefused for the choices,
 * then RunRefused as FD-42's start does, with `too_many_runs` unless two starts remain in the hour. Nothing is written
 * for a refusal.
 */
export function startComparison(deps: AppDeps, suiteId: number, a: ModelChoice, b: ModelChoice, actor: AuditInput['actor']): CompareView {
  const { db } = deps;
  if (same(a, b)) throw new CompareRefused('same_model');
  const offered = modelChoices(deps);
  if (!offered.some((o) => same(o, a)) || !offered.some((o) => same(o, b))) throw new CompareRefused('unknown_model');
  // FD-42's refusals, in its order, then the hour's: the comparison counts as two starts.
  const refuse = (code: RunRefusal): never => {
    throw new RunRefused(code);
  };
  if (!getSuite(db, suiteId)) refuse('not_found');
  if (suiteCases(db, suiteId).length === 0) refuse('empty_suite');
  if (runningRun(db) !== null) refuse('run_in_progress');
  if (runsStartedWithin(db, HOUR_MS) + 2 > STARTS_PER_HOUR) refuse('too_many_runs');

  // Each run's engine is built from the choice, on the same deps: it creates nothing that runs.
  const engineFor = (c: ModelChoice) => createAssistantEngine({ ...deps, chatModel: chatModelFor(deps, c) });
  const engineA = engineFor(a);
  const engineB = engineFor(b);
  let comparisonId = 0;

  const startSecond = (ended: TestRunView): void => {
    if (ended.state !== 'passed' && ended.state !== 'failed') {
      deps.log.info({ comparison_id: comparisonId, run_id: ended.id, state: ended.state }, 'suite comparison: second run not started');
      return;
    }
    try {
      const run = deps.suiteRunner.start(suiteId, actor, { model: b, assistant: engineB });
      db.prepare('UPDATE test_comparisons SET run_b = ? WHERE id = ?').run(run.id, comparisonId);
      deps.log.info({ comparison_id: comparisonId, run_id: run.id, model: nameOf(b) }, 'suite comparison: second run started');
    } catch (err) {
      if (!(err instanceof RunRefused)) throw err;
      deps.log.warn({ comparison_id: comparisonId, code: err.code }, 'suite comparison: second run refused');
    }
  };

  const runA = deps.suiteRunner.start(suiteId, actor, { model: a, assistant: engineA, onEnd: startSecond });
  // No await between a's start and these rows: a's hook cannot run before the comparison exists.
  comparisonId = tx(db, () => {
    const id = Number(
      db
        .prepare('INSERT INTO test_comparisons (suite_id, run_a, run_b, model_b, created_by, created_at) VALUES (?, ?, NULL, ?, ?, ?)')
        .run(suiteId, runA.id, nameOf(b), actor.kind === 'staff' ? (actor.id ?? null) : null, nowIso()).lastInsertRowid,
    );
    recordAudit(db, { actor, action: 'test_run.compare', target: { kind: 'test_suite', id: suiteId }, detail: { suite: suiteId } });
    return id;
  });
  deps.log.info({ comparison_id: comparisonId, suite_id: suiteId, run_id: runA.id, model_a: nameOf(a), model_b: nameOf(b) }, 'suite comparison started');
  return getComparison(db, comparisonId) as CompareView;
}
