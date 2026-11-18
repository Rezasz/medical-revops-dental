import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, seedAgent, testEnv, type CapturedLog, type TestApp } from '../../test/helpers.js';
import { createAssistantEngine } from '../assistant/engine.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ChatMessage, ChatRequest, ChatResponse, CrmPatientRow, PlaygroundSession, TestCase, TestResultView, TestRunView, TestSuiteView } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks } from '../mocks/harness.js';
import { addMessage, createSession } from '../playground/sessions.js';
import { createSuiteRunner } from './runner.js';
import { createCase } from './store.js';

const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00'); // the practice is open
const HUMAN = DEFAULT_ASSISTANT_SETTINGS.human_name;
let clockMs = TUESDAY_10;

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
  staffId: number;
  /** a staff member (role staff) */
  staff: string;
  otherStaff: string;
  adminId: number;
  /** a staff admin */
  admin: string;
  owner: string;
}

async function rig(o: { log?: CapturedLog } = {}): Promise<Rig> {
  clockMs = TUESDAY_10;
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const log = o.log ?? captureLogger();
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env, log: log.log });
  cleanups.push(() => t.cleanup());
  // The app's runner stops and settles before the app closes, as at shutdown.
  cleanups.push(async () => {
    t.deps.suiteRunner.stopAll();
    await t.deps.suiteRunner.idle();
  });
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(t.deps)).ok).toBe(true);
  for (const [k, name] of [
    ['front_office', 'Front office'],
    ['billing', 'Billing'],
  ] as const) {
    createTeam(t.db, { key: k, name });
  }
  upsertScenario(
    t.db,
    ScenarioInput.parse({ key: 'hours', title: 'Hours, location and FAQ', when_applies: 'Asks when the practice is open.', steps: '1. Answer.', policy: 'auto', team_key: 'front_office' }),
  );
  t.deps.assistant = createAssistantEngine(t.deps);
  t.deps.chatModel = hoursModel();
  const staff = seedAgent(t.db);
  const other = seedAgent(t.db);
  const admin = seedAgent(t.db, { role: 'admin' });
  return {
    t,
    db: t.db,
    log,
    staffId: staff.id,
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
    otherStaff: authCookie(t.app, t.db, { kind: 'staff', staff_id: other.id, role: 'staff' }),
    adminId: admin.id,
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
  };
}

const FLAGS = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };

/** Every message is an hours question; `gate` may hold a request until the turn's signal aborts it. */
function hoursModel(o: { reply?: string; hold?: boolean } = {}) {
  return fakeChatModel(async (req: ChatRequest): Promise<ChatResponse> => {
    if (o.hold) {
      await new Promise<void>((_resolve, reject) => {
        if (req.signal?.aborted) return reject(new Error('aborted'));
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    const system = (req.messages[0] as ChatMessage | undefined)?.content ?? '';
    const usage = { input_tokens: 100, output_tokens: 20 };
    if (system.startsWith('You sort the new messages')) {
      return { content: JSON.stringify({ scenario_key: 'hours', confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Asks.' }), tool_calls: [], usage };
    }
    if (system.startsWith('You check a reply')) return { content: JSON.stringify(CLEAN), tool_calls: [], usage };
    return { content: o.reply ?? 'We open at 7:30 AM.', tool_calls: [], usage };
  });
}

function patient(r: Rig): CrmPatientRow {
  const p = r.db
    .prepare(
      `SELECT * FROM crm_patients WHERE status = 'active' AND preferred_language = 'en' AND first_name <> ?
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id LIMIT 1`,
    )
    .get(HUMAN) as CrmPatientRow | undefined;
  if (!p) throw new Error('no such patient in the dataset');
  return p;
}

function inject(r: Rig, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie: string | null, body?: unknown): Promise<LightMyRequestResponse> {
  return r.t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(body !== undefined ? { payload: body as object } : {}) });
}
const status = (res: LightMyRequestResponse): [number, string | undefined] => [res.statusCode, (res.json() as { error?: string }).error];

/** A Playground session played through the API: its id. */
async function played(r: Rig, cookie: string, messages: string[], patientId: string | null = null): Promise<number> {
  const made = await inject(r, 'POST', '/api/playground/sessions', cookie, { channel: 'sms', patient_id: patientId });
  expect(made.statusCode, made.body).toBe(201);
  const s = (made.json() as { session: PlaygroundSession }).session;
  for (const body of messages) {
    clockMs += 1_000;
    const res = await inject(r, 'POST', `/api/playground/sessions/${s.id}/messages`, cookie, { body });
    expect(res.statusCode, res.body).toBe(200);
  }
  return s.id;
}

async function save(r: Rig, cookie: string, body: Record<string, unknown>): Promise<TestCase> {
  const res = await inject(r, 'POST', '/api/tests/cases', cookie, body);
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { case: TestCase }).case;
}

async function newSuite(r: Rig, name: string, caseIds: number[] = []): Promise<TestSuiteView> {
  const res = await inject(r, 'POST', '/api/tests/suites', r.admin, { name, lang: null });
  expect(res.statusCode, res.body).toBe(201);
  const suite = (res.json() as { suite: TestSuiteView }).suite;
  if (caseIds.length === 0) return suite;
  const put = await inject(r, 'PUT', `/api/tests/suites/${suite.id}`, r.admin, { name, lang: null, case_ids: caseIds });
  expect(put.statusCode, put.body).toBe(200);
  return (put.json() as { suite: TestSuiteView }).suite;
}

/** A case of one hours question, made in the store. */
const storedCase = (r: Rig, title = 'Asks the hours'): number =>
  createCase(r.db, { title, channel: 'sms', patient_id: null, inputs: ['What are your hours?'], expect: {}, created_by: null }).id;

const audits = (r: Rig, prefix: string) =>
  r.db.prepare('SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action LIKE ? ORDER BY id').all(`${prefix}%`) as Record<string, unknown>[];

describe('suite routes', () => {
  it("anyone signed in saves their own session as a case; another's session is 404", async () => {
    const r = await rig();
    const p = patient(r);
    const session = await played(r, r.staff, ['What are your hours?', 'And on Friday?'], p.id);
    const expectations = { scenario: 'hours', guardrail: null, actions_called: [], handoff_team: null, no_amount: true };

    // Someone else's session is not there for them.
    for (const cookie of [r.otherStaff, r.admin, r.owner]) {
      expect(status(await inject(r, 'POST', '/api/tests/cases', cookie, { session_id: session, title: 'Hours', expect: expectations }))).toEqual([404, 'not_found']);
    }
    expect(status(await inject(r, 'POST', '/api/tests/cases', null, { session_id: session, title: 'Hours', expect: expectations }))).toEqual([401, 'unauthorized']);

    const saved = await save(r, r.staff, { session_id: session, title: 'Hours twice', expect: expectations });
    expect(saved).toMatchObject({
      title: 'Hours twice',
      channel: 'sms',
      patient: { id: p.id, name: `${p.first_name} ${p.last_name}` },
      inputs: ['What are your hours?', 'And on Friday?'],
      expect: expectations,
      suite_ids: [],
      created_by: r.staffId,
    });
    expect(((await inject(r, 'GET', '/api/tests/cases', r.otherStaff)).json() as { cases: TestCase[] }).cases.map((c) => c.id)).toEqual([saved.id]);

    // An empty session is no case; an expectation must name something that exists, and the field is named.
    const empty = await inject(r, 'POST', '/api/playground/sessions', r.staff, { channel: 'sms', patient_id: null });
    const emptyId = (empty.json() as { session: PlaygroundSession }).session.id;
    expect(status(await inject(r, 'POST', '/api/tests/cases', r.staff, { session_id: emptyId, title: 'Nothing', expect: {} }))).toEqual([400, 'empty_session']);
    for (const [field, value] of [
      ['scenario', 'no_such_scenario'],
      ['guardrail', 'no_such_card'],
      ['actions_called', ['no_such_action']],
      ['actions_not_called', ['book_slot', 'no_such_action']],
      ['handoff_team', 'no_such_team'],
    ] as const) {
      const res = await inject(r, 'POST', '/api/tests/cases', r.staff, { session_id: session, title: 'Hours', expect: { [field]: value } });
      expect([res.statusCode, res.json()], field).toEqual([400, { error: 'unknown_expectation', message: `unknown: ${field}` }]);
    }

    // Their own case they edit and delete; another staff member may not (403), an admin may; a missing case is 404 first.
    const edit = { title: 'Hours, renamed', expect: { scenario: null } };
    for (const method of ['PUT', 'DELETE'] as const) {
      expect(status(await inject(r, method, `/api/tests/cases/${saved.id}`, r.otherStaff, method === 'PUT' ? edit : undefined)), method).toEqual([403, 'forbidden']);
      expect(status(await inject(r, method, '/api/tests/cases/999999', r.otherStaff, method === 'PUT' ? edit : undefined)), method).toEqual([404, 'not_found']);
    }
    const put = await inject(r, 'PUT', `/api/tests/cases/${saved.id}`, r.staff, edit);
    expect([put.statusCode, (put.json() as { case: TestCase }).case]).toEqual([200, expect.objectContaining({ title: 'Hours, renamed', expect: { scenario: null }, inputs: saved.inputs })]);
    expect((await inject(r, 'PUT', `/api/tests/cases/${saved.id}`, r.admin, edit)).statusCode).toBe(200);

    // The owner's cases are nobody's staff case: created_by is null, and a staff member cannot edit them.
    const ownerSession = await played(r, r.owner, ['What are your hours?']);
    const ownerCase = await save(r, r.owner, { session_id: ownerSession, title: 'Owner hours', expect: {} });
    expect(ownerCase.created_by).toBeNull();
    expect(status(await inject(r, 'DELETE', `/api/tests/cases/${ownerCase.id}`, r.staff))).toEqual([403, 'forbidden']);

    expect((await inject(r, 'DELETE', `/api/tests/cases/${saved.id}`, r.staff)).json()).toEqual({ ok: true });
    expect(((await inject(r, 'GET', '/api/tests/cases', r.staff)).json() as { cases: TestCase[] }).cases.map((c) => c.id)).toEqual([ownerCase.id]);
  });

  it('suites, runs and filing are admin-only and audited', async () => {
    const r = await rig();
    const session = await played(r, r.staff, ['What are your hours?']);
    const one = storedCase(r);
    const two = storedCase(r, 'Asks again');

    // Staff are refused every admin route, and filing; signed out is 401.
    const suite = await newSuite(r, 'Hours');
    for (const [method, url, body] of [
      ['POST', '/api/tests/suites', { name: 'Mine', lang: null }],
      ['PUT', `/api/tests/suites/${suite.id}`, { name: 'Mine', lang: null, case_ids: [] }],
      ['DELETE', `/api/tests/suites/${suite.id}`, undefined],
      ['POST', `/api/tests/suites/${suite.id}/runs`, undefined],
      ['POST', '/api/tests/runs/1/stop', undefined],
    ] as const) {
      expect(status(await inject(r, method, url, r.staff, body)), `${method} ${url}`).toEqual([403, 'forbidden']);
      expect(status(await inject(r, method, url, null, body)), `${method} ${url}`).toEqual([401, 'unauthorized']);
    }
    expect(status(await inject(r, 'POST', '/api/tests/cases', r.staff, { session_id: session, title: 'Hours', expect: {}, suite_id: suite.id }))).toEqual([403, 'forbidden']);
    expect(r.db.prepare('SELECT count(*) FROM test_cases').pluck().get()).toBe(2);

    // An admin creates, names uniquely, fills, files into and runs a suite.
    expect(status(await inject(r, 'POST', '/api/tests/suites', r.admin, { name: 'Hours', lang: 'es' }))).toEqual([409, 'name_taken']);
    expect(status(await inject(r, 'POST', '/api/tests/suites/999999/runs', r.admin))).toEqual([404, 'not_found']);
    expect(status(await inject(r, 'POST', `/api/tests/suites/${suite.id}/runs`, r.admin))).toEqual([409, 'empty_suite']);
    const unknownCase = await inject(r, 'PUT', `/api/tests/suites/${suite.id}`, r.admin, { name: 'Hours', lang: null, case_ids: [one, 999999] });
    expect(status(unknownCase)).toEqual([400, 'unknown_case']);
    expect(status(await inject(r, 'PUT', `/api/tests/suites/${suite.id}`, r.admin, { name: 'Hours', lang: null, case_ids: [one, one] }))).toEqual([400, 'invalid_request']);
    const filled = await inject(r, 'PUT', `/api/tests/suites/${suite.id}`, r.admin, { name: 'Hours EN', lang: 'en', case_ids: [two, one] });
    expect((filled.json() as { suite: TestSuiteView }).suite).toMatchObject({ name: 'Hours EN', lang: 'en', case_ids: [two, one], latest_run: null });
    const filed = await save(r, r.admin, { session_id: await played(r, r.admin, ['What are your hours?']), title: 'Filed', expect: {}, suite_id: suite.id });
    expect(filed.suite_ids).toEqual([suite.id]);
    expect(status(await inject(r, 'POST', '/api/tests/cases', r.admin, { session_id: session, title: 'x', expect: {}, suite_id: 999999 }))).toEqual([404, 'not_found']);

    const started = await inject(r, 'POST', `/api/tests/suites/${suite.id}/runs`, r.admin);
    expect(started.statusCode).toBe(202);
    const run = (started.json() as { run: TestRunView }).run;
    expect(run).toMatchObject({ suite_id: suite.id, state: 'running', cases_total: 3 });
    await r.t.deps.suiteRunner.idle();
    const read = (await inject(r, 'GET', `/api/tests/runs/${run.id}`, r.staff)).json() as { run: TestRunView; results: TestResultView[] };
    expect(read.run).toMatchObject({ state: 'passed', cases_passed: 3 });
    expect(read.results.map((x) => x.case_id)).toEqual([two, one, filed.id]);
    expect(((await inject(r, 'GET', `/api/tests/suites/${suite.id}/runs`, r.staff)).json() as { runs: TestRunView[] }).runs.map((x) => x.id)).toEqual([run.id]);
    expect(status(await inject(r, 'POST', `/api/tests/runs/${run.id}/stop`, r.admin))).toEqual([409, 'not_running']);
    expect(status(await inject(r, 'POST', '/api/tests/runs/999999/stop', r.admin))).toEqual([404, 'not_found']);

    // A run held at its model: the stop answers it stopped by staff, at once.
    r.t.deps.chatModel = hoursModel({ hold: true });
    const held = ((await inject(r, 'POST', `/api/tests/suites/${suite.id}/runs`, r.owner)).json() as { run: TestRunView }).run;
    expect(status(await inject(r, 'POST', `/api/tests/suites/${suite.id}/runs`, r.admin))).toEqual([409, 'run_in_progress']);
    const stop = await inject(r, 'POST', `/api/tests/runs/${held.id}/stop`, r.admin);
    expect([stop.statusCode, (stop.json() as { run: TestRunView }).run]).toEqual([200, expect.objectContaining({ id: held.id, state: 'stopped', stop_reason: 'staff' })]);
    await r.t.deps.suiteRunner.idle();

    const del = await inject(r, 'DELETE', `/api/tests/suites/${suite.id}`, r.admin);
    expect(del.json()).toEqual({ ok: true });
    expect(status(await inject(r, 'GET', `/api/tests/suites/${suite.id}/runs`, r.admin))).toEqual([404, 'not_found']);
    // The cases outlive their suite.
    expect(r.db.prepare('SELECT count(*) FROM test_cases').pluck().get()).toBe(3);

    const admin = { actor_kind: 'staff', actor_id: r.adminId };
    expect(audits(r, 'test_')).toEqual([
      { ...admin, action: 'test_suite.create', target_kind: 'test_suite', target_id: String(suite.id), detail: '{}' },
      { ...admin, action: 'test_suite.update', target_kind: 'test_suite', target_id: String(suite.id), detail: JSON.stringify({ fields: 'name,lang,case_ids' }) },
      { ...admin, action: 'test_run.start', target_kind: 'test_run', target_id: String(run.id), detail: JSON.stringify({ suite: suite.id }) },
      { actor_kind: 'break_glass', actor_id: null, action: 'test_run.start', target_kind: 'test_run', target_id: String(held.id), detail: JSON.stringify({ suite: suite.id }) },
      { ...admin, action: 'test_run.stop', target_kind: 'test_run', target_id: String(held.id), detail: JSON.stringify({ reason: 'staff' }) },
      { ...admin, action: 'test_suite.delete', target_kind: 'test_suite', target_id: String(suite.id), detail: '{}' },
    ]);
  });

  it("deleting a suite audits the stop of its own run, in the delete's transaction, and no other", async () => {
    const r = await rig();
    r.t.deps.chatModel = hoursModel({ hold: true });
    const one = storedCase(r);
    const mine = await newSuite(r, 'Mine', [one]);
    const other = await newSuite(r, 'Other', [one]);
    const idle = await newSuite(r, 'Idle', [one]);
    const admin = { actor_kind: 'staff', actor_id: r.adminId };
    const runState = (id: number) => r.db.prepare('SELECT state FROM test_runs WHERE id = ?').pluck().get(id);

    // Another suite's run is on: deleting a suite that has none stops nothing and writes no stop row.
    const run = ((await inject(r, 'POST', `/api/tests/suites/${other.id}/runs`, r.admin)).json() as { run: TestRunView }).run;
    expect((await inject(r, 'DELETE', `/api/tests/suites/${idle.id}`, r.admin)).json()).toEqual({ ok: true });
    expect(runState(run.id)).toBe('running');
    expect(audits(r, 'test_run.stop')).toEqual([]);
    expect(audits(r, 'test_suite.delete').map((a) => a.target_id)).toEqual([String(idle.id)]);

    // Its own run is on: it is stopped by staff, and the stop and the delete are written one after the other.
    expect((await inject(r, 'DELETE', `/api/tests/suites/${other.id}`, r.admin)).json()).toEqual({ ok: true });
    expect(audits(r, 'test_run.stop')).toEqual([
      { ...admin, action: 'test_run.stop', target_kind: 'test_run', target_id: String(run.id), detail: JSON.stringify({ reason: 'staff' }) },
    ]);
    const rows = r.db.prepare("SELECT id, action, target_id FROM audit_log WHERE action IN ('test_run.stop', 'test_suite.delete') ORDER BY id").all() as { id: number; action: string; target_id: string }[];
    expect(rows.map((x) => [x.action, x.target_id])).toEqual([
      ['test_suite.delete', String(idle.id)],
      ['test_run.stop', String(run.id)],
      ['test_suite.delete', String(other.id)],
    ]);
    expect(rows[2]!.id).toBe(rows[1]!.id + 1);
    await r.t.deps.suiteRunner.idle();

    // No run at all: only the delete row.
    expect((await inject(r, 'DELETE', `/api/tests/suites/${mine.id}`, r.admin)).json()).toEqual({ ok: true });
    expect(audits(r, 'test_run.stop')).toHaveLength(1);
    expect(audits(r, 'test_suite.delete')).toHaveLength(3);
  });

  it('cases hold at most 8 messages and suites 50 cases', async () => {
    const r = await rig();
    // Sessions made in the store: eight and nine patient messages, each with a reply between.
    const sessionOf = (n: number): number => {
      const made = createSession(r.db, { staffId: r.adminId, channel: 'sms', patient_id: null, scenario_key: null }, n);
      if (!('session' in made)) throw new Error('no session');
      for (let i = 0; i < n; i += 1) {
        addMessage(r.db, made.session.id, { direction: 'in', body: `Question ${i + 1}`, turn_id: null });
        addMessage(r.db, made.session.id, { direction: 'out', body: `Answer ${i + 1}`, turn_id: null });
      }
      return made.session.id;
    };
    const nine = await inject(r, 'POST', '/api/tests/cases', r.admin, { session_id: sessionOf(9), title: 'Nine', expect: {} });
    expect([nine.statusCode, nine.json()]).toEqual([400, { error: 'too_many_messages', message: 'at most 8 patient messages' }]);
    const eight = await save(r, r.admin, { session_id: sessionOf(8), title: 'Eight', expect: {} });
    expect(eight.inputs).toEqual(Array.from({ length: 8 }, (_, i) => `Question ${i + 1}`));

    // Titles are 1-80 characters.
    expect(status(await inject(r, 'POST', '/api/tests/cases', r.admin, { session_id: sessionOf(1), title: 'x'.repeat(81), expect: {} }))).toEqual([400, 'invalid_request']);
    expect(status(await inject(r, 'POST', '/api/tests/cases', r.admin, { session_id: sessionOf(1), title: '  ', expect: {} }))).toEqual([400, 'invalid_request']);

    const ids = Array.from({ length: 51 }, (_, i) => storedCase(r, `Case ${i + 1}`));
    const suite = await newSuite(r, 'Big');
    expect(status(await inject(r, 'PUT', `/api/tests/suites/${suite.id}`, r.admin, { name: 'Big', lang: null, case_ids: ids }))).toEqual([400, 'suite_full']);
    const full = await inject(r, 'PUT', `/api/tests/suites/${suite.id}`, r.admin, { name: 'Big', lang: null, case_ids: ids.slice(0, 50) });
    expect((full.json() as { suite: TestSuiteView }).suite.case_ids).toHaveLength(50);
    // Filing a 51st, from a saved session.
    expect(status(await inject(r, 'POST', '/api/tests/cases', r.admin, { session_id: sessionOf(1), title: 'One more', expect: {}, suite_id: suite.id }))).toEqual([400, 'suite_full']);
    expect(r.db.prepare('SELECT count(*) FROM test_suite_cases WHERE suite_id = ?').pluck().get(suite.id)).toBe(50);
  });

  it('starts are limited to 20 an hour', async () => {
    const r = await rig();
    const a = await newSuite(r, 'A', [storedCase(r)]);
    const b = await newSuite(r, 'B', [storedCase(r)]);
    // The frozen clock is real time too: a session that outlives the test's hour and a half.
    const admin = authCookie(r.t.app, r.db, { kind: 'staff', staff_id: r.adminId, role: 'admin' }, 3 * 3_600_000);
    const start = async (suiteId: number): Promise<LightMyRequestResponse> => {
      const res = await inject(r, 'POST', `/api/tests/suites/${suiteId}/runs`, admin);
      await r.t.deps.suiteRunner.idle();
      return res;
    };
    const first = TUESDAY_10;
    // 20 starts across two suites, a minute apart.
    for (let i = 0; i < 20; i += 1) {
      clockMs = first + i * 60_000;
      expect((await start(i % 2 === 0 ? a.id : b.id)).statusCode, String(i)).toBe(202);
    }
    clockMs = first + 59 * 60_000;
    expect(status(await start(a.id))).toEqual([429, 'too_many_runs']);
    expect(status(await start(b.id))).toEqual([429, 'too_many_runs']);
    // A restart reads the table: a new runner refuses too.
    r.t.deps.suiteRunner = createSuiteRunner(r.t.deps);
    expect(status(await start(b.id))).toEqual([429, 'too_many_runs']);
    // An hour after the first start, one start is free again.
    clockMs = first + 60 * 60_000 + 1;
    expect((await start(b.id)).statusCode).toBe(202);
    expect(status(await start(a.id))).toEqual([429, 'too_many_runs']);
  });

  it('logs carry ids, outcomes and milliseconds only', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    r.t.deps.chatModel = hoursModel({ reply: 'Marzipan reply about Saturday hours.' });
    const p = patient(r);
    const session = await played(r, r.admin, ['Zanzibar question about hours'], p.id);
    const saved = await save(r, r.admin, { session_id: session, title: 'Quillwort case title', expect: { scenario: 'hours' } });
    const suite = await newSuite(r, 'Juniper suite', [saved.id]);
    const run = ((await inject(r, 'POST', `/api/tests/suites/${suite.id}/runs`, r.admin)).json() as { run: TestRunView }).run;
    await r.t.deps.suiteRunner.idle();
    expect((await inject(r, 'GET', `/api/tests/runs/${run.id}`, r.admin)).json()).toMatchObject({ run: { state: 'passed' } });

    const ALLOWED = new Set(['run_id', 'suite_id', 'case_id', 'session_id', 'cases', 'outcome', 'error_code', 'err_class', 'tokens', 'ms', 'state', 'stop_reason', 'passed', 'failed', 'errors']);
    const ours = log.lines().filter((l) => typeof l.msg === 'string' && /^(suite |test case)/.test(l.msg));
    expect(ours.map((l) => l.msg)).toEqual(['test case saved', 'suite run started', 'suite case', 'suite run ended']);
    for (const line of ours) {
      const { level: _l, time: _t, pid: _p, hostname: _h, msg, ...rest } = line;
      for (const k of Object.keys(rest)) expect(ALLOWED.has(k), `${String(msg)}: ${k}`).toBe(true);
    }
    expect(ours.find((l) => l.msg === 'suite case')).toMatchObject({ run_id: run.id, case_id: saved.id, outcome: 'passed', ms: expect.any(Number) });
    const text = log.text();
    for (const secret of ['Zanzibar', 'Marzipan', 'Quillwort', 'Juniper', p.first_name, p.last_name, p.phone ?? '', (p.phone ?? '').slice(2)]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it("a request body cannot set a case's patient, channel or inputs", async () => {
    const r = await rig();
    const p = patient(r);
    const session = await played(r, r.staff, ['What are your hours?']);
    const extras: Record<string, unknown> = { patient_id: p.id, channel: 'email', inputs: ['Something else'], created_by: 1, patient: { id: p.id } };
    for (const [k, value] of Object.entries(extras)) {
      const res = await inject(r, 'POST', '/api/tests/cases', r.staff, { session_id: session, title: 'Hours', expect: {}, [k]: value });
      expect([res.statusCode, (res.json() as { error: string }).error], k).toEqual([400, 'invalid_request']);
    }
    // Nor inside the expectations.
    expect(status(await inject(r, 'POST', '/api/tests/cases', r.staff, { session_id: session, title: 'Hours', expect: { inputs: ['x'] } }))).toEqual([400, 'invalid_request']);
    expect(r.db.prepare('SELECT count(*) FROM test_cases').pluck().get()).toBe(0);

    const saved = await save(r, r.staff, { session_id: session, title: 'Hours', expect: {} });
    expect(saved).toMatchObject({ channel: 'sms', patient: null, inputs: ['What are your hours?'] });
    for (const [k, value] of Object.entries(extras)) {
      const res = await inject(r, 'PUT', `/api/tests/cases/${saved.id}`, r.staff, { title: 'Hours', expect: {}, [k]: value });
      expect([res.statusCode, (res.json() as { error: string }).error], k).toEqual([400, 'invalid_request']);
    }
    expect(r.db.prepare('SELECT channel, patient_id, inputs FROM test_cases').get()).toEqual({ channel: 'sms', patient_id: null, inputs: JSON.stringify(['What are your hours?']) });
  });

  it("saving a chosen patient's session records one patient view, and a new number none", async () => {
    const r = await rig();
    const p = patient(r);
    const views = (section: string) =>
      (r.db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'patient.view' ORDER BY id").all() as Record<string, unknown>[]).filter(
        (v) => v.detail === JSON.stringify({ section }),
      );
    const chosen = await played(r, r.staff, ['What are your hours?'], p.id);
    const unknown = await played(r, r.staff, ['What are your hours?'], null);
    expect(views('tests')).toEqual([]);

    await save(r, r.staff, { session_id: chosen, title: 'Chosen', expect: {} });
    expect(views('tests')).toEqual([{ actor_kind: 'staff', actor_id: r.staffId, target_kind: 'patient', target_id: p.id, detail: JSON.stringify({ section: 'tests' }) }]);
    await save(r, r.staff, { session_id: unknown, title: 'New number', expect: {} });
    expect(views('tests')).toHaveLength(1);
    // A refused save records nothing; each saved case records once; the owner's view is break-glass.
    await inject(r, 'POST', '/api/tests/cases', r.staff, { session_id: chosen, title: 'Chosen', expect: { scenario: 'no_such_scenario' } });
    expect(views('tests')).toHaveLength(1);
    await save(r, r.staff, { session_id: chosen, title: 'Chosen again', expect: {} });
    expect(views('tests')).toHaveLength(2);
    const ownerSession = await played(r, r.owner, ['What are your hours?'], p.id);
    await save(r, r.owner, { session_id: ownerSession, title: 'Owner', expect: {} });
    expect(views('tests').at(-1)).toMatchObject({ actor_kind: 'break_glass', actor_id: null, target_id: p.id });
  });
});
