// The suite tables (FD-42, migration 019): cases, suites, their cases in run order, runs and each run's results. The
// runner (runner.ts) and the routes (routes.ts) write only through here. Times come from the clock.

import type { CaseExpectations, CheckFailure, IsoTime, LanguageCode, PlaygroundChannel, TestCase, TestErrorCode, TestResultOutcome, TestResultView, TestRunState, TestRunView, TestStopReason, TestSuiteView, TestTurn } from '../contracts.js';
import { getCrmPatient } from '../crm/read.js';
import { parseJson, tx, type Db } from '../db/core.js';
import { nowIso, nowMs } from '../lib/clock.js';

/** A suite keeps its newest this many runs. */
export const RUNS_KEPT = 50;
/** Of those, its newest this many keep their turns. */
export const TURNS_KEPT = 5;

export interface StoredCase {
  id: number;
  title: string;
  channel: PlaygroundChannel;
  patient_id: string | null;
  inputs: string[];
  expect: CaseExpectations;
  created_by: number | null;
  updated_at: IsoTime;
}

interface CaseRaw extends Omit<StoredCase, 'inputs' | 'expect'> {
  inputs: string;
  expect: string;
}

const CASE_COLUMNS = 'c.id, c.title, c.channel, c.patient_id, c.inputs, c.expect, c.created_by, c.updated_at';
const caseOf = (r: CaseRaw): StoredCase => ({ ...r, inputs: parseJson<string[]>(r.inputs, []), expect: parseJson<CaseExpectations>(r.expect, {}) });

// ───────────── cases ─────────────

export function getCase(db: Db, id: number): StoredCase | null {
  const r = db.prepare(`SELECT ${CASE_COLUMNS} FROM test_cases c WHERE c.id = ?`).get(id) as CaseRaw | undefined;
  return r ? caseOf(r) : null;
}

/** A suite's cases in run order. */
export function suiteCases(db: Db, suiteId: number): StoredCase[] {
  return (
    db.prepare(`SELECT ${CASE_COLUMNS} FROM test_cases c JOIN test_suite_cases sc ON sc.case_id = c.id WHERE sc.suite_id = ? ORDER BY sc.position, c.id`).all(suiteId) as CaseRaw[]
  ).map(caseOf);
}

export function caseView(db: Db, c: StoredCase): TestCase {
  const p = c.patient_id === null ? null : getCrmPatient(db, c.patient_id);
  const suiteIds = db.prepare('SELECT suite_id FROM test_suite_cases WHERE case_id = ? ORDER BY suite_id').pluck().all(c.id) as number[];
  return {
    id: c.id,
    title: c.title,
    channel: c.channel,
    patient: c.patient_id === null ? null : { id: c.patient_id, name: p ? `${p.first_name} ${p.last_name}` : c.patient_id },
    inputs: c.inputs,
    expect: c.expect,
    suite_ids: suiteIds,
    created_by: c.created_by,
    updated_at: c.updated_at,
  };
}

/** Every case, newest first; or a suite's, in run order. */
export function listCases(db: Db, o: { suiteId?: number } = {}): TestCase[] {
  const rows =
    o.suiteId === undefined
      ? (db.prepare(`SELECT ${CASE_COLUMNS} FROM test_cases c ORDER BY c.id DESC`).all() as CaseRaw[]).map(caseOf)
      : suiteCases(db, o.suiteId);
  return rows.map((c) => caseView(db, c));
}

export function createCase(
  db: Db,
  c: { title: string; channel: PlaygroundChannel; patient_id: string | null; inputs: string[]; expect: CaseExpectations; created_by: number | null },
): StoredCase {
  const at = nowIso();
  const id = Number(
    db
      .prepare('INSERT INTO test_cases (title, channel, patient_id, inputs, expect, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.title, c.channel, c.patient_id, JSON.stringify(c.inputs), JSON.stringify(c.expect), c.created_by, at, at).lastInsertRowid,
  );
  return getCase(db, id) as StoredCase;
}

export function updateCase(db: Db, id: number, c: { title: string; expect: CaseExpectations }): StoredCase | null {
  db.prepare('UPDATE test_cases SET title = ?, expect = ?, updated_at = ? WHERE id = ?').run(c.title, JSON.stringify(c.expect), nowIso(), id);
  return getCase(db, id);
}

/** Deletes the case and its places in suites; runs keep their results. */
export function deleteCase(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM test_cases WHERE id = ?').run(id).changes > 0;
}

/** Appends the case to the suite's end; false when the suite already holds `max` cases. Filing twice is a no-op. */
export function fileCase(db: Db, suiteId: number, caseId: number, max: number): boolean {
  return tx(db, () => {
    const n = db.prepare('SELECT count(*) FROM test_suite_cases WHERE suite_id = ?').pluck().get(suiteId) as number;
    if (n >= max) return false;
    const next = db.prepare('SELECT coalesce(max(position), 0) + 1 FROM test_suite_cases WHERE suite_id = ?').pluck().get(suiteId) as number;
    db.prepare('INSERT INTO test_suite_cases (suite_id, case_id, position) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(suiteId, caseId, next);
    db.prepare('UPDATE test_suites SET updated_at = ? WHERE id = ?').run(nowIso(), suiteId);
    return true;
  });
}

// ───────────── suites ─────────────

interface SuiteRaw {
  id: number;
  name: string;
  lang: LanguageCode | null;
}

function suiteView(db: Db, s: SuiteRaw): TestSuiteView {
  const caseIds = db.prepare('SELECT case_id FROM test_suite_cases WHERE suite_id = ? ORDER BY position, case_id').pluck().all(s.id) as number[];
  return { id: s.id, name: s.name, lang: s.lang, case_ids: caseIds, latest_run: latestRun(db, s.id) };
}

export function getSuite(db: Db, id: number): TestSuiteView | null {
  const s = db.prepare('SELECT id, name, lang FROM test_suites WHERE id = ?').get(id) as SuiteRaw | undefined;
  return s ? suiteView(db, s) : null;
}

/** Every suite, by name. */
export function listSuites(db: Db): TestSuiteView[] {
  return (db.prepare('SELECT id, name, lang FROM test_suites ORDER BY name COLLATE NOCASE, id').all() as SuiteRaw[]).map((s) => suiteView(db, s));
}

const nameTaken = (db: Db, name: string, exceptId: number | null): boolean =>
  db.prepare('SELECT 1 FROM test_suites WHERE name = ? AND id IS NOT ?').get(name, exceptId) !== undefined;

/** A new suite with no cases; null when the name is taken. */
export function createSuite(db: Db, s: { name: string; lang: LanguageCode | null }): TestSuiteView | null {
  return tx(db, () => {
    if (nameTaken(db, s.name, null)) return null;
    const at = nowIso();
    const id = Number(db.prepare('INSERT INTO test_suites (name, lang, created_at, updated_at) VALUES (?, ?, ?, ?)').run(s.name, s.lang, at, at).lastInsertRowid);
    return getSuite(db, id);
  });
}

/**
 * Sets the suite's name, language and cases, in the given order. The caller has checked the cases exist. The names of
 * the fields that changed; `name_taken` when another suite has the name.
 */
export function updateSuite(db: Db, id: number, s: { name: string; lang: LanguageCode | null; case_ids: number[] }): { fields: string[] } | 'name_taken' {
  return tx(db, () => {
    const before = getSuite(db, id);
    if (!before) return { fields: [] };
    if (nameTaken(db, s.name, id)) return 'name_taken';
    const fields: string[] = [];
    if (before.name !== s.name) fields.push('name');
    if (before.lang !== s.lang) fields.push('lang');
    if (before.case_ids.join(',') !== s.case_ids.join(',')) fields.push('case_ids');
    db.prepare('UPDATE test_suites SET name = ?, lang = ?, updated_at = ? WHERE id = ?').run(s.name, s.lang, nowIso(), id);
    db.prepare('DELETE FROM test_suite_cases WHERE suite_id = ?').run(id);
    const insert = db.prepare('INSERT INTO test_suite_cases (suite_id, case_id, position) VALUES (?, ?, ?)');
    s.case_ids.forEach((caseId, i) => insert.run(id, caseId, i + 1));
    return { fields };
  });
}

/** Deletes the suite with its runs and results; its cases stay. */
export function deleteSuite(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM test_suites WHERE id = ?').run(id).changes > 0;
}

// ───────────── runs ─────────────

const RUN_COLUMNS =
  'id, suite_id, state, stop_reason, model, setup_fingerprint, cases_total, cases_passed, cases_failed, cases_error, tokens, started_at, finished_at';

export function getRun(db: Db, id: number): TestRunView | null {
  return (db.prepare(`SELECT ${RUN_COLUMNS} FROM test_runs WHERE id = ?`).get(id) as TestRunView | undefined) ?? null;
}

function latestRun(db: Db, suiteId: number): TestRunView | null {
  return (db.prepare(`SELECT ${RUN_COLUMNS} FROM test_runs WHERE suite_id = ? ORDER BY id DESC LIMIT 1`).get(suiteId) as TestRunView | undefined) ?? null;
}

/** The suite's runs, newest first. */
export function listRuns(db: Db, suiteId: number): TestRunView[] {
  return db.prepare(`SELECT ${RUN_COLUMNS} FROM test_runs WHERE suite_id = ? ORDER BY id DESC`).all(suiteId) as TestRunView[];
}

/** A run still marked running, in any suite. */
export function runningRun(db: Db): TestRunView | null {
  return (db.prepare(`SELECT ${RUN_COLUMNS} FROM test_runs WHERE state = 'running' ORDER BY id DESC LIMIT 1`).get() as TestRunView | undefined) ?? null;
}

/** Runs started in the last `ms` by the practice clock, across suites. */
export function runsStartedWithin(db: Db, ms: number): number {
  return db.prepare('SELECT count(*) FROM test_runs WHERE started_at > ?').pluck().get(new Date(nowMs() - ms).toISOString()) as number;
}

export function insertRun(db: Db, r: { suite_id: number; model: string; setup_fingerprint: string; cases_total: number }): TestRunView {
  const id = Number(
    db
      .prepare("INSERT INTO test_runs (suite_id, state, model, setup_fingerprint, cases_total, started_at) VALUES (?, 'running', ?, ?, ?, ?)")
      .run(r.suite_id, r.model, r.setup_fingerprint, r.cases_total, nowIso()).lastInsertRowid,
  );
  return getRun(db, id) as TestRunView;
}

export function addRunTokens(db: Db, runId: number, tokens: number): void {
  db.prepare('UPDATE test_runs SET tokens = tokens + ? WHERE id = ?').run(tokens, runId);
}

/** One case's result, counted on the run. False when the run is gone (its suite deleted). */
export function recordResult(
  db: Db,
  runId: number,
  r: { case_id: number; case_title: string; position: number; outcome: TestResultOutcome; failures: CheckFailure[]; error_code: TestErrorCode | null; turns: TestTurn[] | null },
): boolean {
  return tx(db, () => {
    if (!getRun(db, runId)) return false;
    db.prepare('INSERT INTO test_results (run_id, case_id, case_title, position, outcome, failures, error_code, turns) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      runId,
      r.case_id,
      r.case_title,
      r.position,
      r.outcome,
      JSON.stringify(r.failures),
      r.error_code,
      r.turns === null ? null : JSON.stringify(r.turns),
    );
    const column = r.outcome === 'passed' ? 'cases_passed' : r.outcome === 'failed' ? 'cases_failed' : r.outcome === 'error' ? 'cases_error' : null;
    if (column) db.prepare(`UPDATE test_runs SET ${column} = ${column} + 1 WHERE id = ?`).run(runId);
    return true;
  });
}

/** Ends a running run; a run that is no longer running keeps its state. */
export function endRun(db: Db, runId: number, state: Exclude<TestRunState, 'running'>, reason: TestStopReason | null): void {
  db.prepare("UPDATE test_runs SET state = ?, stop_reason = ?, finished_at = ? WHERE id = ? AND state = 'running'").run(state, reason, nowIso(), runId);
}

/** Keeps the suite's newest 50 runs, and the turns of its newest 5 only. */
export function pruneRuns(db: Db, suiteId: number): void {
  tx(db, () => {
    db.prepare('DELETE FROM test_runs WHERE suite_id = ? AND id NOT IN (SELECT id FROM test_runs WHERE suite_id = ? ORDER BY id DESC LIMIT ?)').run(suiteId, suiteId, RUNS_KEPT);
    db.prepare(
      `UPDATE test_results SET turns = NULL WHERE turns IS NOT NULL AND run_id IN
         (SELECT id FROM test_runs WHERE suite_id = ? AND id NOT IN (SELECT id FROM test_runs WHERE suite_id = ? ORDER BY id DESC LIMIT ?))`,
    ).run(suiteId, suiteId, TURNS_KEPT);
  });
}

interface ResultRaw {
  case_id: number;
  case_title: string;
  outcome: TestResultOutcome;
  failures: string;
  error_code: TestErrorCode | null;
  turns: string | null;
}

/** A run's results, in the suite's order. */
export function listResults(db: Db, runId: number): TestResultView[] {
  return (
    db.prepare('SELECT case_id, case_title, outcome, failures, error_code, turns FROM test_results WHERE run_id = ? ORDER BY position, id').all(runId) as ResultRaw[]
  ).map((r) => ({ ...r, failures: parseJson<CheckFailure[]>(r.failures, []), turns: r.turns === null ? null : parseJson<TestTurn[]>(r.turns, []) }));
}

/** Whether the suite's latest run passed on that setup (FD-40 and FD-43 read it). */
export function passedOnSetup(db: Db, suiteId: number, fingerprint: string): boolean {
  const r = latestRun(db, suiteId);
  return r !== null && r.state === 'passed' && r.setup_fingerprint === fingerprint;
}

/** At boot: every run still marked running was lost with the last process. Their count. */
export function markInterrupted(db: Db): number {
  return db.prepare("UPDATE test_runs SET state = 'interrupted', finished_at = ? WHERE state = 'running'").run(nowIso()).changes;
}
