import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, seedAgent, testEnv, type CapturedLog, type FakeChatModel, type TestApp } from '../../test/helpers.js';
import { createAssistantEngine } from '../assistant/engine.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import type { ChatMessage, ChatRequest, ChatResponse, CompareView, ModelChoice, ModelOption } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { setClockForTests } from '../lib/clock.js';
import { saveModelChoices } from '../llm/models.js';
import { setupFingerprint } from './fingerprint.js';
import { createCase, createSuite, endRun, fileCase, getRun, insertRun } from './store.js';

const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00'); // the practice is open
let clockMs = TUESDAY_10;

// Both choices are DeepInfra's, so one invented key makes both ready. A is the configured model (the default), B another.
const A: ModelChoice = { provider: 'deepinfra', model: 'google/gemini-3.1-flash-lite' };
const B: ModelChoice = { provider: 'deepinfra', model: 'meta/invented-8b' };
const A_NAME = 'deepinfra:google/gemini-3.1-flash-lite';
const B_NAME = 'deepinfra:meta/invented-8b';
const INVENTED = 'invented-value-for-compare-0001'; // the provider's stored credential: never in a response
const HOURS_Q = 'What are your hours?';
const FRIDAY_Q = 'Are you open Friday?';
const REPLY = 'We open at 7:30 AM.';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  t: TestApp;
  db: Db;
  log: CapturedLog;
  adminId: number;
  staff: string;
  admin: string;
  owner: string;
}

interface Script {
  /** a request for this model waits here before it is answered (it ends when the turn's signal aborts) */
  hold?: (model: string | undefined) => Promise<void> | null;
}

const FLAGS = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };

/** Answers by `req.model`: model B places no scenario for the hours question, so it fails a case A passes. */
function scripted(o: Script = {}): FakeChatModel {
  return fakeChatModel(async (req: ChatRequest): Promise<ChatResponse> => {
    const held = o.hold?.(req.model) ?? null;
    if (held) {
      await new Promise<void>((resolve, reject) => {
        if (req.signal?.aborted) return reject(new Error('aborted'));
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        void held.then(resolve, reject);
      });
    }
    const system = (req.messages[0] as ChatMessage | undefined)?.content ?? '';
    const usage = { input_tokens: 100, output_tokens: 20 };
    if (system.startsWith('You sort the new messages')) {
      const asksHours = JSON.stringify(req.messages).includes(HOURS_Q);
      const scenario_key = req.model === B.model && asksHours ? null : 'hours';
      return { content: JSON.stringify({ scenario_key, confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Asks.' }), tool_calls: [], usage };
    }
    if (system.startsWith('You check a reply')) return { content: JSON.stringify(CLEAN), tool_calls: [], usage };
    return { content: REPLY, tool_calls: [], usage };
  });
}

async function rig(o: Script = {}): Promise<Rig> {
  clockMs = TUESDAY_10;
  setClockForTests(() => clockMs);
  const log = captureLogger();
  const env = testEnv();
  const t = await buildTestApp({ env, log: log.log });
  cleanups.push(() => t.cleanup());
  // The app's runner stops and settles before the app closes, as at shutdown.
  cleanups.push(async () => {
    t.deps.suiteRunner.stopAll();
    await t.deps.suiteRunner.idle();
  });
  createTeam(t.db, { key: 'front_office', name: 'Front office' });
  upsertScenario(t.db, ScenarioInput.parse({ key: 'hours', title: 'Hours, location and FAQ', when_applies: 'Asks when the practice is open.', steps: '1. Answer.', policy: 'auto', team_key: 'front_office' }));
  t.deps.assistant = createAssistantEngine(t.deps);
  t.deps.chatModel = scripted(o);
  // Two ready choices through FD-83's store: the default model, and a drafting model that differs from it. Classify
  // stays on the default, so the fingerprint's model part is the plain `<provider>:<model>` of the patient chat.
  const row = createIntegration(t.db, { kind: 'llm', provider: 'deepinfra', name: 'Invented DeepInfra', config: {} });
  setSecret(t.db, parseSettingsKey(env.SETTINGS_KEY), row.id, 'api_key', INVENTED);
  setEnabled(t.db, row.id, true);
  saveModelChoices(t.db, { drafting: B });
  const staff = seedAgent(t.db);
  const admin = seedAgent(t.db, { role: 'admin' });
  return {
    t,
    db: t.db,
    log,
    adminId: admin.id,
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
  };
}

function inject(r: Rig, method: 'GET' | 'POST', url: string, cookie: string | null, body?: unknown): Promise<LightMyRequestResponse> {
  return r.t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(body !== undefined ? { payload: body as object } : {}) });
}
const status = (res: LightMyRequestResponse): [number, string | undefined] => [res.statusCode, (res.json() as { error?: string }).error];
const compare = (r: Rig, suiteId: number, body: unknown, cookie: string | null = r.admin): Promise<LightMyRequestResponse> => inject(r, 'POST', `/api/tests/suites/${suiteId}/compare`, cookie, body);
const view = async (r: Rig, id: number): Promise<CompareView> => {
  const res = await inject(r, 'GET', `/api/tests/comparisons/${id}`, r.admin);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { comparison: CompareView }).comparison;
};

let suiteSeq = 0;
/** A suite of one case per question, in order, each an invented title. */
function suite(r: Rig, cases: { inputs: string[]; expect?: Record<string, unknown> }[]): { id: number; caseIds: number[] } {
  const s = createSuite(r.db, { name: `Suite ${(suiteSeq += 1)}`, lang: null });
  if (!s) throw new Error('suite not made');
  const caseIds = cases.map((c, i) => {
    const made = createCase(r.db, { title: `Case ${i + 1}`, channel: 'sms', patient_id: null, inputs: c.inputs, expect: c.expect ?? {}, created_by: null });
    fileCase(r.db, s.id, made.id, 50);
    return made.id;
  });
  return { id: s.id, caseIds };
}
/** Case 1 passes on A and fails on B; case 2 passes on both. */
const twoCases = (r: Rig): { id: number; caseIds: number[] } => suite(r, [{ inputs: [HOURS_Q], expect: { scenario: 'hours' } }, { inputs: [FRIDAY_Q], expect: {} }]);

const count = (r: Rig, sql: string): number => r.db.prepare(sql).pluck().get() as number;
const rows = (r: Rig, sql: string): Record<string, unknown>[] => r.db.prepare(sql).all() as Record<string, unknown>[];
const model = (r: Rig): FakeChatModel => r.t.deps.chatModel as FakeChatModel;

/** Row counts of every table but the suite's (`test_*`), by name. */
function counts(r: Rig): Record<string, number> {
  const tables = r.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'test_%' ORDER BY name").pluck().all() as string[];
  return Object.fromEntries(tables.map((tb) => [tb, r.db.prepare(`SELECT count(*) FROM "${tb}"`).pluck().get() as number]));
}

describe('model comparison', () => {
  it('a comparison runs the suite once per model and records each', async () => {
    const r = await rig();
    const s = twoCases(r);

    const started = await compare(r, s.id, { a: A, b: B });
    expect(started.statusCode, started.body).toBe(202);
    const first = (started.json() as { comparison: CompareView }).comparison;
    // Run a is running at once and run b has not started; both sides of each case are still empty.
    expect(first).toMatchObject({ suite_id: s.id, model_b: B_NAME, b: null, a: { suite_id: s.id, state: 'running', model: A_NAME } });
    expect(first.cases).toEqual([
      { case_id: s.caseIds[0], case_title: 'Case 1', a: null, b: null },
      { case_id: s.caseIds[1], case_title: 'Case 2', a: null, b: null },
    ]);

    await r.t.deps.suiteRunner.idle();
    const done = await view(r, first.id);
    expect(done).toMatchObject({ id: first.id, suite_id: s.id, model_b: B_NAME });
    expect(done.a).toMatchObject({ id: first.a.id, state: 'passed', model: A_NAME, cases_total: 2, cases_passed: 2 });
    expect(done.b).toMatchObject({ state: 'failed', model: B_NAME, cases_total: 2, cases_passed: 1, cases_failed: 1 });
    // Each run has its own tokens: 2 cases, each a classify and a reply and a check, 120 tokens a call.
    expect(done.a.tokens).toBeGreaterThan(0);
    expect(done.b?.tokens).toBeGreaterThan(0);
    // The cases pair by id in the suite's order, with each run's own result.
    expect(done.cases.map((c) => [c.case_id, c.case_title, c.a?.outcome, c.b?.outcome])).toEqual([
      [s.caseIds[0], 'Case 1', 'passed', 'failed'],
      [s.caseIds[1], 'Case 2', 'passed', 'passed'],
    ]);
    expect(done.cases[0]?.b?.failures[0]).toMatchObject({ check: 'scenario' });

    // The table: one comparison, run_b written, the two runs the only runs, each on its own model.
    expect(rows(r, 'SELECT suite_id, run_a, run_b, model_b, created_by FROM test_comparisons')).toEqual([
      { suite_id: s.id, run_a: first.a.id, run_b: done.b?.id, model_b: B_NAME, created_by: r.adminId },
    ]);
    expect(rows(r, 'SELECT model, state FROM test_runs ORDER BY id')).toEqual([
      { model: A_NAME, state: 'passed' },
      { model: B_NAME, state: 'failed' },
    ]);

    // One after the other: the model heard every request for A before the first for B, and each run's requests carry
    // that run's own choice (the provider is forced with it).
    const heard = model(r).requests.map((q) => `${q.provider}:${q.model}`);
    expect(new Set(heard)).toEqual(new Set([A_NAME, B_NAME]));
    expect(heard.lastIndexOf(A_NAME)).toBeLessThan(heard.indexOf(B_NAME));

    // The audit: the comparison once, and each run's own start, all by the admin who asked.
    expect(rows(r, "SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'test_run.%' ORDER BY id")).toEqual([
      { actor_kind: 'staff', actor_id: r.adminId, action: 'test_run.start', target_kind: 'test_run', target_id: String(first.a.id), detail: JSON.stringify({ suite: s.id }) },
      { actor_kind: 'staff', actor_id: r.adminId, action: 'test_run.compare', target_kind: 'test_suite', target_id: String(s.id), detail: JSON.stringify({ suite: s.id }) },
      { actor_kind: 'staff', actor_id: r.adminId, action: 'test_run.start', target_kind: 'test_run', target_id: String(done.b?.id), detail: JSON.stringify({ suite: s.id }) },
    ]);

    // Logs: ids, models and outcomes, never an input or a reply.
    const logged = r.log.text();
    expect(logged).toContain(`"comparison_id":${first.id}`);
    for (const text of [HOURS_Q, FRIDAY_Q, REPLY]) expect(logged).not.toContain(text);
  });

  it('nothing outside the suite tables changes', async () => {
    const r = await rig();
    const s = twoCases(r);
    const before = counts(r);
    const res = await compare(r, s.id, { a: A, b: B }, r.owner);
    expect(res.statusCode, res.body).toBe(202);
    await r.t.deps.suiteRunner.idle();
    const id = (res.json() as { comparison: CompareView }).comparison.id;
    expect((await view(r, id)).b).toMatchObject({ state: 'failed' });
    // Only the audit entries: the comparison's own and one start for each run.
    expect(counts(r)).toEqual({ ...before, audit_log: before.audit_log! + 3 });
    expect(count(r, 'SELECT count(*) FROM test_comparisons')).toBe(1);
  });

  it('same or unknown model 400; staff 403', async () => {
    const r = await rig();
    const s = twoCases(r);
    const empty = suite(r, []);
    const nothingStarted = (): void => {
      expect(count(r, 'SELECT count(*) FROM test_comparisons')).toBe(0);
      expect(count(r, 'SELECT count(*) FROM test_runs')).toBe(0);
      expect(count(r, "SELECT count(*) FROM audit_log WHERE action IN ('test_run.compare', 'test_run.start')")).toBe(0);
    };

    // Who: staff 403, nobody 401, whatever they send.
    expect(status(await compare(r, s.id, { a: A, b: B }, r.staff))).toEqual([403, 'forbidden']);
    expect(status(await compare(r, s.id, { a: A, b: B }, null))).toEqual([401, 'unauthorized']);
    expect(status(await inject(r, 'GET', '/api/tests/models', r.staff))).toEqual([403, 'forbidden']);
    expect(status(await inject(r, 'GET', '/api/tests/models', null))).toEqual([401, 'unauthorized']);
    expect(status(await inject(r, 'GET', '/api/tests/comparisons/1', r.staff))).toEqual([403, 'forbidden']);
    expect(status(await inject(r, 'GET', '/api/tests/comparisons/1', null))).toEqual([401, 'unauthorized']);

    // 1. A body that is not exactly { a, b } of choices.
    for (const body of [undefined, {}, { a: A }, { a: A, b: B, c: A }, { a: A, b: 'x' }, { a: A, b: { provider: 'nope', model: 'x' } }, { a: A, b: { provider: 'openai', model: 'has space' } }, { a: A, b: { ...B, extra: 1 } }]) {
      expect(status(await compare(r, s.id, body)), JSON.stringify(body)).toEqual([400, 'invalid_input']);
    }
    // 2. The same model on both sides, even when it is unknown (this check comes first).
    expect(status(await compare(r, s.id, { a: A, b: { ...A } }))).toEqual([400, 'same_model']);
    expect(status(await compare(r, s.id, { a: { provider: 'openai', model: 'gpt-invented' }, b: { provider: 'openai', model: 'gpt-invented' } }))).toEqual([400, 'same_model']);
    // 3. A choice that is not among the configured ones: another model, or a provider with no key.
    expect(status(await compare(r, s.id, { a: A, b: { provider: 'deepinfra', model: 'meta/not-configured' } }))).toEqual([400, 'unknown_model']);
    expect(status(await compare(r, s.id, { a: { provider: 'openai', model: 'gpt-invented' }, b: B }))).toEqual([400, 'unknown_model']);
    // Before FD-42's refusals: an unknown model for a suite that is not there is still the model's 400.
    expect(status(await compare(r, 987654, { a: A, b: { provider: 'deepinfra', model: 'meta/not-configured' } }))).toEqual([400, 'unknown_model']);
    // 4. FD-42's refusals.
    expect(status(await compare(r, 987654, { a: A, b: B }))).toEqual([404, 'not_found']);
    expect(status(await compare(r, empty.id, { a: A, b: B }))).toEqual([409, 'empty_suite']);
    nothingStarted();

    // The read: 404 for a comparison that is not there, whatever the id.
    expect(status(await inject(r, 'GET', '/api/tests/comparisons/987654', r.admin))).toEqual([404, 'not_found']);
    expect(status(await inject(r, 'GET', '/api/tests/comparisons/abc', r.admin))).toEqual([404, 'not_found']);

    // The choices: names only, the configured ones, and never the key.
    const models = await inject(r, 'GET', '/api/tests/models', r.admin);
    expect(models.statusCode, models.body).toBe(200);
    const body = models.json() as { models: ModelOption[] };
    expect(body.models).toEqual([
      { ...A, label: 'DeepInfra · google/gemini-3.1-flash-lite' },
      { ...B, label: 'DeepInfra · meta/invented-8b' },
    ]);
    expect(models.body).not.toContain(INVENTED);
  });

  it('the two runs share the hourly limit and run one at a time', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const r = await rig({ hold: (m) => (m === A.model ? gate : null) });
    const s = twoCases(r);
    // Past runs of another suite, started in the last hour: n of them.
    const other = suite(r, [{ inputs: [HOURS_Q] }]);
    const past: number[] = [];
    const seed = (n: number): void => {
      for (let i = 0; i < n; i += 1) {
        const run = insertRun(r.db, { suite_id: other.id, model: A_NAME, setup_fingerprint: 'x', cases_total: 1 });
        endRun(r.db, run.id, 'passed', null);
        past.push(run.id);
      }
    };

    // 19 starts in the hour: one more fits, two do not. Nothing is written for the refusal.
    seed(19);
    expect(status(await compare(r, s.id, { a: A, b: B }))).toEqual([429, 'too_many_runs']);
    expect(count(r, 'SELECT count(*) FROM test_comparisons')).toBe(0);
    expect(count(r, 'SELECT count(*) FROM test_runs')).toBe(19);
    expect(count(r, "SELECT count(*) FROM audit_log WHERE action = 'test_run.compare'")).toBe(0);
    // 18 starts: both fit.
    r.db.prepare('DELETE FROM test_runs WHERE id = ?').run(past.pop());
    const started = await compare(r, s.id, { a: A, b: B });
    expect(started.statusCode, started.body).toBe(202);
    const id = (started.json() as { comparison: CompareView }).comparison.id;

    // While a runs, no other run starts and b waits: the model is held on A.
    expect(status(await compare(r, s.id, { a: A, b: B }))).toEqual([409, 'run_in_progress']);
    expect(status(await inject(r, 'POST', `/api/tests/suites/${s.id}/runs`, r.admin))).toEqual([409, 'run_in_progress']);
    const waiting = await view(r, id);
    expect(waiting).toMatchObject({ b: null, a: { state: 'running' } });
    expect(count(r, `SELECT count(*) FROM test_runs WHERE suite_id = ${s.id}`)).toBe(1);

    open();
    await r.t.deps.suiteRunner.idle();
    expect((await view(r, id)).b).toMatchObject({ state: 'failed', model: B_NAME });
    // 18 + 2 = the 20 an hour: the comparison counted as two, and nothing starts now.
    expect(count(r, 'SELECT count(*) FROM test_runs')).toBe(20);
    expect(status(await compare(r, s.id, { a: A, b: B }))).toEqual([429, 'too_many_runs']);
    expect(status(await inject(r, 'POST', `/api/tests/suites/${s.id}/runs`, r.admin))).toEqual([429, 'too_many_runs']);
    // One at a time: never a request for B before the last one for A.
    const heard = model(r).requests.map((q) => q.model);
    expect(heard.lastIndexOf(A.model)).toBeLessThan(heard.indexOf(B.model));
  });

  it('a stopped first run leaves the second unstarted', async () => {
    // Only A's requests are held: were a second run started, it would finish, and the assertions below would fail.
    const gate = new Promise<void>(() => {});
    const r = await rig({ hold: (m) => (m === A.model ? gate : null) });
    const s = twoCases(r);
    const res = await compare(r, s.id, { a: A, b: B });
    expect(res.statusCode, res.body).toBe(202);
    const first = (res.json() as { comparison: CompareView }).comparison;

    const stopped = await inject(r, 'POST', `/api/tests/runs/${first.a.id}/stop`, r.admin);
    expect(stopped.statusCode, stopped.body).toBe(200);
    await r.t.deps.suiteRunner.idle();

    const after = await view(r, first.id);
    expect(after.a).toMatchObject({ state: 'stopped', stop_reason: 'staff' });
    // b is not started, and is still named.
    expect(after.b).toBeNull();
    expect(after.model_b).toBe(B_NAME);
    expect(rows(r, 'SELECT run_a, run_b FROM test_comparisons')).toEqual([{ run_a: first.a.id, run_b: null }]);
    expect(count(r, 'SELECT count(*) FROM test_runs')).toBe(1);
    expect(model(r).requests.some((q) => q.model === B.model)).toBe(false);
    // The suite is free again: the app's runner holds no run.
    expect(getRun(r.db, first.a.id)?.state).toBe('stopped');
  });

  it("a comparison's run proves the current setup only when its model is the current one", async () => {
    const r = await rig();
    const s = suite(r, [{ inputs: [FRIDAY_Q], expect: {} }]);
    // The configured chat model is A; B is another. Both runs pass.
    const res = await compare(r, s.id, { a: A, b: B });
    expect(res.statusCode, res.body).toBe(202);
    const id = (res.json() as { comparison: CompareView }).comparison.id;
    await r.t.deps.suiteRunner.idle();

    const done = await view(r, id);
    expect(done.a.state).toBe('passed');
    expect(done.b?.state).toBe('passed');
    // Each run names its own choice, and a's fingerprint is the setup's now; b's differs, so b proves nothing.
    expect(getRun(r.db, done.a.id)).toMatchObject({ model: A_NAME, setup_fingerprint: setupFingerprint(r.db) });
    const b = getRun(r.db, done.b!.id)!;
    expect(b.model).toBe(B_NAME);
    expect(b.setup_fingerprint).not.toBe(setupFingerprint(r.db));
    // The check FD-40's prove reads: a passing run on the current fingerprint.
    const proving = rows(r, `SELECT id FROM test_runs WHERE suite_id = ${s.id} AND state = 'passed' AND setup_fingerprint = '${setupFingerprint(r.db)}'`);
    expect(proving).toEqual([{ id: done.a.id }]);
  });
});

it('a comparison changes no row outside the suite tables: only its three audit rows are added', async () => {
  const r = await rig();
  const s = twoCases(r);
  // Every row of every table but the suite's (`test_*`), as JSON, by table: an UPDATE in place shows here, as a count does not
  const rowsOf = (): Record<string, string[]> => {
    const tables = r.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'test_%' ORDER BY name").pluck().all() as string[];
    return Object.fromEntries(tables.map((tb) => [tb, (r.db.prepare(`SELECT * FROM "${tb}"`).all() as unknown[]).map((row) => JSON.stringify(row)).sort()]));
  };
  const before = rowsOf();
  const res = await compare(r, s.id, { a: A, b: B }, r.owner);
  expect(res.statusCode, res.body).toBe(202);
  await r.t.deps.suiteRunner.idle();
  expect((await view(r, (res.json() as { comparison: CompareView }).comparison.id)).b).toMatchObject({ state: 'failed' });
  const after = rowsOf();
  const changed = Object.keys({ ...before, ...after }).filter((tb) => tb !== 'audit_log' && JSON.stringify(before[tb] ?? null) !== JSON.stringify(after[tb] ?? null));
  expect(changed).toEqual([]);
  // The audit log keeps every older row as it was, and gains the comparison's entry and one start for each run
  const added = (after.audit_log ?? []).filter((row) => !(before.audit_log ?? []).includes(row));
  expect((before.audit_log ?? []).filter((row) => !(after.audit_log ?? []).includes(row))).toEqual([]);
  expect(added.map((row) => (JSON.parse(row) as { action: string }).action).sort()).toEqual(['test_run.compare', 'test_run.start', 'test_run.start']);
});
