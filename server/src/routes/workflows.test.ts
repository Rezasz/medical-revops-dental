import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, authCookie, buildTestApp, captureLogger, seedAgent, testAudience, testCadence, type CapturedLog, type TestApp } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type CadenceSettings, type WorkflowDetail, type WorkflowPreview } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { setOutreachPaused } from '../gate/gate.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { createScheduler } from '../workflows/scheduler.js';
import { WORKFLOW_SEEDS } from '../workflows/seeds.js';
import { insertWorkflow, seedWorkflows } from '../workflows/store.js';

const TODAY = '2026-11-10'; // a Tuesday
const START = zonedInstant(TODAY, '10:00', PRACTICE_TIME_ZONE).getTime();
const TEXT = 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.';

let t: TestApp | undefined;
let clockMs = START;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  setClockForTests(null);
});

let ipSeq = 0;
// A fresh client address per request keeps the per-IP limits out of these tests.
const freshIp = (): string => `10.44.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

interface Rig {
  t: TestApp;
  owner: string;
  admin: string;
  member: string;
  call(method: 'GET' | 'POST' | 'PUT', url: string, cookie?: string, payload?: unknown): Promise<{ status: number; body: Record<string, unknown>; raw: string }>;
}

async function rig(log?: CapturedLog): Promise<Rig> {
  clockMs = START;
  setClockForTests(() => clockMs);
  t = await buildTestApp(log ? { log: log.log } : {});
  const app = t;
  createTeam(app.db, { key: 'front_office', name: 'Front office' });
  setOutreachPaused(app.db, false);
  app.deps.scheduler = createScheduler(app.deps, {
    audiences: [testAudience(), testAudience({ key: 'test_pay', label: 'Test balance', kind: 'balance', fields: ['pay_link'], unavailableFields: () => ['pay_link'] })],
  });
  const admin = seedAgent(app.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(app.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t: app,
    owner: authCookie(app.app, app.db, { kind: 'owner' }),
    admin: authCookie(app.app, app.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    member: authCookie(app.app, app.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
    async call(method, url, cookie, payload) {
      const res = await app.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload !== undefined ? { payload: payload as object } : {}), remoteAddress: freshIp() });
      return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {}, raw: res.body };
    },
  };
}

function workflow(r: Rig, key: string, settings: CadenceSettings = testCadence(), status: 'on' | 'off' = 'off'): number {
  return insertWorkflow(r.t.db, { key, name: `Workflow ${key}`, description: '', pattern: 'cadence', kind: 'recall', status, seeded: false, banner: null }, settings, { kind: 'system' }).id;
}

function runFor(r: Rig, wf: number, patient: string, state = 'active'): number {
  return Number(
    r.t.db
      .prepare(
        `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, state, next_step_id, next_due_at, created_at, updated_at)
         VALUES (?, 'patient', ?, ?, 'due:${TODAY}', '${TODAY}', ?, 's1', ?, ?, ?)`,
      )
      .run(wf, patient, patient, state, new Date(START).toISOString(), new Date(START).toISOString(), new Date(START).toISOString()).lastInsertRowid,
  );
}

const caps = (r: Rig): Record<string, number> => JSON.parse(r.t.db.prepare("SELECT value FROM settings WHERE key = 'outreach_batch_caps'").pluck().get() as string) as Record<string, number>;
const versions = (r: Rig, key: string): number =>
  r.t.db.prepare('SELECT COUNT(*) FROM workflow_versions v JOIN workflows w ON w.id = v.workflow_id WHERE w.key = ?').pluck().get(key) as number;

async function preview(r: Rig, key: string, settings?: CadenceSettings): Promise<WorkflowPreview> {
  const res = await r.call('POST', `/api/workflows/${key}/preview`, r.admin, settings ? { settings } : {});
  expect(res.status).toBe(200);
  return res.body.preview as WorkflowPreview;
}

const READS = ['GET /api/workflows', 'GET /api/workflows/audiences', 'GET /api/workflows/:key', 'GET /api/workflows/:key/live', 'GET /api/workflows/:key/runs'];
const ANYONE_WRITES = ['POST /api/workflows/runs/:id/pause', 'POST /api/workflows/runs/:id/stop'];
const ADMIN_WRITES = ['POST /api/workflows', 'PUT /api/workflows/:key', 'POST /api/workflows/:key/preview', 'POST /api/workflows/:key/status', 'POST /api/workflows/:key/archive', 'POST /api/workflows/runs/:id/resume'];

describe('the workflows API', () => {
  it("every route's access", async () => {
    const r = await rig();
    addCrmPatient(r.t.db, { id: 'p_access', phone: '+16025550191', recall_due: TODAY, contact_email: false });
    const wf = workflow(r, 'wf_access');
    const call = async (route: string, cookie?: string): Promise<number> => {
      const [method, path] = route.split(' ') as ['GET' | 'POST' | 'PUT', string];
      // A fresh run per call, so pause, resume and stop each meet a state they can act on.
      const run = runFor(r, wf, `p_access_${ipSeq}`, route.endsWith('resume') ? 'paused' : 'active');
      const url = path.replace(':key', 'wf_access').replace(':id', String(run));
      const payload = method === 'GET' ? undefined : route === 'POST /api/workflows' ? { name: 'Access copy', from: 'wf_access' } : route === 'PUT /api/workflows/:key' ? { settings: testCadence() } : route.endsWith('status') ? { status: 'off' } : {};
      return (await r.call(method, url, cookie, payload)).status;
    };
    for (const route of [...READS, ...ANYONE_WRITES]) {
      expect(await call(route), `signed out ${route}`).toBe(401);
      for (const [who, cookie] of [['staff', r.member], ['admin', r.admin], ['owner', r.owner]] as const) expect(await call(route, cookie), `${who} ${route}`).toBe(200);
    }
    for (const route of ADMIN_WRITES) {
      expect(await call(route), `signed out ${route}`).toBe(401);
      expect(await call(route, r.member), `staff ${route}`).toBe(403);
      expect(await call(route, r.admin), `admin ${route}`).toBe(200);
      // The archive above took wf_access away; the owner's calls meet a fresh one.
      if (route.endsWith('archive')) {
        r.t.db.prepare("UPDATE workflows SET status = 'off' WHERE key = 'wf_access'").run();
      }
      expect(await call(route, r.owner), `owner ${route}`).toBe(200);
      if (route.endsWith('archive')) r.t.db.prepare("UPDATE workflows SET status = 'off' WHERE key = 'wf_access'").run();
    }
  });

  it('switching on needs a fresh preview token', async () => {
    const r = await rig();
    addCrmPatient(r.t.db, { id: 'p_on', phone: '+16025550192', recall_due: TODAY, contact_email: false });
    workflow(r, 'wf_on');
    const on = (token?: string) => r.call('POST', '/api/workflows/wf_on/status', r.admin, { status: 'on', ...(token !== undefined ? { preview_token: token } : {}) });
    const status = () => r.t.db.prepare("SELECT status FROM workflows WHERE key = 'wf_on'").pluck().get();

    expect((await on()).body).toEqual({ error: 'preview_required' });
    expect((await on('1.abc')).body).toEqual({ error: 'preview_stale' });
    // A token for another workflow's same settings is stale here.
    workflow(r, 'wf_twin');
    expect((await on((await preview(r, 'wf_twin')).token)).body).toEqual({ error: 'preview_stale' });
    // A token older than 15 minutes is stale.
    const old = await preview(r, 'wf_on');
    clockMs = START + 15 * 60_000 + 1_000;
    expect((await on(old.token)).body).toEqual({ error: 'preview_stale' });
    // A token for settings since edited is stale.
    const before = await preview(r, 'wf_on');
    expect((await r.call('PUT', '/api/workflows/wf_on', r.admin, { settings: testCadence({ daily_cap: 9 }) })).status).toBe(200);
    expect((await on(before.token)).body).toEqual({ error: 'preview_stale' });
    expect(status()).toBe('off');

    const fresh = await preview(r, 'wf_on');
    expect(fresh.count).toBe(1);
    const res = await on(fresh.token);
    expect(res.status).toBe(200);
    expect((res.body.workflow as WorkflowDetail).status).toBe('on');
    expect(status()).toBe('on');
    // Off needs no token.
    expect((await r.call('POST', '/api/workflows/wf_on/status', r.admin, { status: 'off' })).status).toBe(200);

    // A field a template uses that the practice cannot fill keeps it off, whatever the token.
    const pay = testCadence({ audience: { key: 'test_pay', params: { days: 30 } }, steps: [{ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: `${TEXT} {pay_link}` }] });
    insertWorkflow(r.t.db, { key: 'wf_pay', name: 'Pay', description: '', pattern: 'cadence', kind: 'balance', status: 'off', seeded: false, banner: null }, pay, { kind: 'system' });
    const p = await preview(r, 'wf_pay');
    expect(p.unavailable_fields).toEqual(['pay_link']);
    expect((await r.call('POST', '/api/workflows/wf_pay/status', r.admin, { status: 'on', preview_token: p.token })).body).toEqual({ error: 'field_unavailable', fields: ['pay_link'] });

    // Patterns 3 and 4 have no preview.
    insertWorkflow(r.t.db, { key: 'wf_report', name: 'Report', description: '', pattern: 'report', kind: null, status: 'off', seeded: false, banner: null }, {}, { kind: 'system' });
    expect((await r.call('POST', '/api/workflows/wf_report/preview', r.admin, {})).body).toEqual({ error: 'no_preview' });
  });

  it('editing an on workflow needs a token and writes a version and the batch cap', async () => {
    const r = await rig();
    addCrmPatient(r.t.db, { id: 'p_edit', phone: '+16025550193', recall_due: TODAY, contact_email: false });
    workflow(r, 'wf_edit', testCadence({ daily_cap: 20 }), 'on');
    const next = testCadence({ daily_cap: 7 });
    const put = (token?: string, settings: unknown = next) => r.call('PUT', '/api/workflows/wf_edit', r.admin, { settings, ...(token !== undefined ? { preview_token: token } : {}) });
    expect(caps(r)).toEqual({ wf_edit: 20 });

    expect((await put()).body).toEqual({ error: 'preview_required' });
    // A preview of the settings as they are does not cover new ones.
    expect((await put((await preview(r, 'wf_edit')).token)).body).toEqual({ error: 'preview_stale' });
    expect([versions(r, 'wf_edit'), caps(r)]).toEqual([1, { wf_edit: 20 }]);

    // Settings refused name every issue by path and code, never a value.
    const bad = await put((await preview(r, 'wf_edit', next)).token, testCadence({ steps: [{ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: 'A crown is $1,200. Reply STOP to opt out.' }] }));
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'invalid_settings', issues: [{ path: 'steps.0.template', code: 'template_flagged', card: 'money' }] });
    expect(bad.raw).not.toContain('1,200');

    const ok = await put((await preview(r, 'wf_edit', next)).token);
    expect(ok.status).toBe(200);
    expect((ok.body.workflow as WorkflowDetail).version).toBe(2);
    expect((ok.body.workflow as WorkflowDetail & { settings: CadenceSettings }).settings.daily_cap).toBe(7);
    expect([versions(r, 'wf_edit'), caps(r)]).toEqual([2, { wf_edit: 7 }]);

    // While off, an edit needs no token, and still writes its cap.
    expect((await r.call('POST', '/api/workflows/wf_edit/status', r.admin, { status: 'off' })).status).toBe(200);
    expect((await put(undefined, testCadence({ daily_cap: 4 }))).status).toBe(200);
    expect([versions(r, 'wf_edit'), caps(r)]).toEqual([3, { wf_edit: 4 }]);
  });

  it('create blank or from a copy; seeded workflows cannot be archived', async () => {
    const r = await rig();
    // Blank: one SMS step over the audience, its own cap written (PM consult 26's extra: create writes the cap).
    const blank = await r.call('POST', '/api/workflows', r.admin, { name: 'Spring recall', from: null, audience_key: 'test_recall' });
    expect(blank.status).toBe(200);
    const made = blank.body.workflow as WorkflowDetail & { settings: CadenceSettings };
    expect([made.key, made.name, made.status, made.pattern, made.kind, made.version, made.seeded]).toEqual(['recall_2', 'Spring recall', 'off', 'cadence', 'recall', 1, false]);
    expect(made.settings.steps).toEqual([{ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: expect.stringContaining('STOP') }]);
    expect(made.settings.audience).toEqual({ key: 'test_recall', params: { days: 30 } });
    expect(made.updated_by).toBe('Oriel Quast');
    // A copy keeps its source's settings and cap; the same name is no clash, since the key is the kind's next number.
    workflow(r, 'wf_source', testCadence({ daily_cap: 7 }));
    const copy = await r.call('POST', '/api/workflows', r.owner, { name: 'Spring recall', from: 'wf_source' });
    expect(copy.status).toBe(200);
    const copied = copy.body.workflow as WorkflowDetail & { settings: CadenceSettings };
    expect([copied.key, copied.name, copied.status, copied.settings.daily_cap, copied.updated_by]).toEqual(['recall_3', 'Spring recall', 'off', 7, 'Owner']);
    expect(caps(r)).toEqual({ recall_2: 50, wf_source: 7, recall_3: 7 });
    expect((await r.call('POST', '/api/workflows', r.admin, { name: 'Nope', from: null, audience_key: 'no_such' })).body).toEqual({ error: 'invalid_request', message: 'invalid: audience_key' });
    expect((await r.call('POST', '/api/workflows', r.admin, { name: 'Nope', from: 'no_such' })).status).toBe(404);

    // Archive: its runs stop, and it reads as gone.
    const src = r.t.db.prepare("SELECT id FROM workflows WHERE key = 'recall_3'").pluck().get() as number;
    const run = runFor(r, src, 'p_arch');
    expect((await r.call('POST', '/api/workflows/recall_3/archive', r.admin)).body).toEqual({ ok: true });
    expect(r.t.db.prepare('SELECT state, exit_reason FROM workflow_runs WHERE id = ?').get(run)).toEqual({ state: 'exited', exit_reason: 'stopped' });
    expect((await r.call('GET', '/api/workflows/recall_3', r.admin)).status).toBe(404);
    expect(((await r.call('GET', '/api/workflows', r.member)).body.workflows as { key: string }[]).map((w) => w.key)).toEqual(['recall_2', 'wf_source']);

    // A seeded workflow can be switched off but not archived.
    seedWorkflows(r.t.db, 'atlantic', [{ key: 'seed_recall', name: 'Seeded recall', description: 'A seed.', pattern: 'cadence', kind: 'recall', settings: testCadence(), on_in_atlantic: true, banner: 'Seeded' }], {
      audiences: r.t.deps.scheduler.audiences,
    });
    expect((await r.call('POST', '/api/workflows/seed_recall/archive', r.admin)).body).toEqual({ error: 'seeded' });
    expect((await r.call('POST', '/api/workflows/seed_recall/status', r.admin, { status: 'off' })).status).toBe(200);
    expect((await r.call('POST', '/api/workflows/seed_recall/archive', r.admin)).body).toEqual({ error: 'seeded' });
  });

  it('create refuses a name holding seven digits in a row, and writes nothing', async () => {
    const r = await rig();
    workflow(r, 'wf_src');
    const written = (): number[] =>
      ['workflows', 'workflow_versions', "audit_log WHERE action LIKE 'workflow.%'"].map((t) => r.t.db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get() as number);
    const before = written();
    for (const payload of [
      { name: 'Recall 6025550123', from: null, audience_key: 'test_recall' },
      { name: 'Recall 6025550123', from: 'wf_src' },
      { name: '1234567 recall', from: null, audience_key: 'test_recall' },
    ]) {
      const res = await r.call('POST', '/api/workflows', r.admin, payload);
      expect([res.status, res.body], payload.name).toEqual([400, { error: 'invalid_settings', issues: [{ path: 'name', code: 'digit_run' }] }]);
    }
    expect(written()).toEqual(before);
    // Six digits are an ordinary name.
    const six = await r.call('POST', '/api/workflows', r.admin, { name: 'Recall 602555', from: null, audience_key: 'test_recall' });
    expect([six.status, (six.body.workflow as WorkflowDetail).key]).toEqual([200, 'recall_2']);
  });

  it('a rename refuses a name holding seven digits in a row, as create does, and writes nothing', async () => {
    const r = await rig();
    workflow(r, 'wf_ren');
    const stored = (): unknown => r.t.db.prepare("SELECT name, version, updated_at FROM workflows WHERE key = 'wf_ren'").get();
    const written = (): number[] =>
      ['workflows', 'workflow_versions', "audit_log WHERE action LIKE 'workflow.%'"].map((t) => r.t.db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get() as number);
    const before = [stored(), written()];
    const res = await r.call('PUT', '/api/workflows/wf_ren', r.admin, { name: 'Recall 6025550123', settings: testCadence() });
    expect([res.status, res.body]).toEqual([400, { error: 'invalid_settings', issues: [{ path: 'name', code: 'digit_run' }] }]);
    expect([stored(), written()]).toEqual(before);
    // A plain name is an ordinary rename.
    const ok = await r.call('PUT', '/api/workflows/wf_ren', r.admin, { name: 'Recall reminders', settings: testCadence() });
    expect([ok.status, (ok.body.workflow as WorkflowDetail).name]).toEqual([200, 'Recall reminders']);
    expect(r.t.db.prepare("SELECT name FROM workflows WHERE key = 'wf_ren'").pluck().get()).toBe('Recall reminders');
  });

  it('create audits a copy as its source’s stored key and a blank as blank; no workflow is keyed blank', async () => {
    const r = await rig();
    workflow(r, 'wf_src');
    const named = await r.call('POST', '/api/workflows', r.admin, { name: 'Blank', from: null, audience_key: 'test_recall' });
    expect([named.status, (named.body.workflow as WorkflowDetail).key]).toEqual([200, 'recall_2']);
    await r.call('POST', '/api/workflows', r.admin, { name: 'Copy of blank', from: 'recall_2' });
    await r.call('POST', '/api/workflows', r.admin, { name: 'Copy of source', from: 'wf_src' });
    expect(r.t.db.prepare("SELECT COUNT(*) FROM workflows WHERE key = 'blank'").pluck().get()).toBe(0);
    const details = (r.t.db.prepare("SELECT detail FROM audit_log WHERE action = 'workflow.create' ORDER BY id").pluck().all() as string[]).map((d) => JSON.parse(d) as unknown);
    expect(details).toEqual([
      { key: 'recall_2', from: 'blank' },
      { key: 'recall_3', from: 'recall_2' },
      { key: 'recall_4', from: 'wf_src' },
    ]);
  });

  it('no seed takes a created workflow’s key shape: every seed key fails /_\\d+$/', () => {
    // seedWorkflows skips a seed whose key a create already took, so a seed keyed <kind>_<digits> could be lost. The list
    // is read now, so later seeds are checked too. A seed that fails is renamed by its own task; never loosen this.
    for (const seed of WORKFLOW_SEEDS) expect(seed.key, seed.key).not.toMatch(/_\d+$/);
  });

  it('a created workflow is keyed <kind>_<n>, from 2 up, never reusing a key any row has held', async () => {
    const r = await rig();
    workflow(r, 'wf_src');
    const create = async (payload: Record<string, unknown>): Promise<unknown> => {
      const res = await r.call('POST', '/api/workflows', r.admin, payload);
      return [res.status, (res.body.workflow as WorkflowDetail | undefined)?.key, (res.body.workflow as WorkflowDetail | undefined)?.name];
    };
    // Two blank creates from one audience; the name stays a display field.
    expect(await create({ name: 'Spring recall', from: null, audience_key: 'test_recall' })).toEqual([200, 'recall_2', 'Spring recall']);
    expect(await create({ name: 'Spring recall', from: null, audience_key: 'test_recall' })).toEqual([200, 'recall_3', 'Spring recall']);
    // An archived key is never handed out again.
    expect((await r.call('POST', '/api/workflows/recall_2/archive', r.admin)).body).toEqual({ ok: true });
    expect(await create({ name: 'Autumn recall', from: null, audience_key: 'test_recall' })).toEqual([200, 'recall_4', 'Autumn recall']);
    // A copy keeps its source's kind in the key; another audience's kind counts on its own.
    expect(await create({ name: 'Copy', from: 'wf_src' })).toEqual([200, 'recall_5', 'Copy']);
    expect(await create({ name: 'Balances', from: null, audience_key: 'test_pay' })).toEqual([200, 'balance_2', 'Balances']);
    expect(await create({ name: 'Balances again', from: 'balance_2' })).toEqual([200, 'balance_3', 'Balances again']);
    expect(r.t.db.prepare('SELECT key, kind, status FROM workflows ORDER BY id').all()).toEqual([
      { key: 'wf_src', kind: 'recall', status: 'off' },
      { key: 'recall_2', kind: 'recall', status: 'archived' },
      { key: 'recall_3', kind: 'recall', status: 'off' },
      { key: 'recall_4', kind: 'recall', status: 'off' },
      { key: 'recall_5', kind: 'recall', status: 'off' },
      { key: 'balance_2', kind: 'balance', status: 'off' },
      { key: 'balance_3', kind: 'balance', status: 'off' },
    ]);
  });

  it('a created workflow’s name reaches no audit row and no log line, in any form', async () => {
    const log = captureLogger();
    const r = await rig(log);
    const a = await r.call('POST', '/api/workflows', r.admin, { name: 'Follow up Zephyrine Testperson', from: null, audience_key: 'test_recall' });
    const b = await r.call('POST', '/api/workflows', r.owner, { name: 'Recall 602 555 0123', from: 'recall_2' });
    const keyOf = (res: { body: Record<string, unknown> }): string | undefined => (res.body.workflow as WorkflowDetail | undefined)?.key;
    expect([a.status, keyOf(a), b.status, keyOf(b)]).toEqual([200, 'recall_2', 200, 'recall_3']);
    // Shown as given, to the people who read workflows.
    expect(((await r.call('GET', '/api/workflows/recall_2', r.member)).body.workflow as WorkflowDetail).name).toBe('Follow up Zephyrine Testperson');
    const settings = (a.body.workflow as WorkflowDetail & { settings: CadenceSettings }).settings;
    await r.call('PUT', '/api/workflows/recall_3', r.admin, { settings: { ...settings, daily_cap: 9 } });
    await r.call('POST', '/api/workflows/recall_3/archive', r.admin);

    const rows = r.t.db.prepare("SELECT action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'workflow.%' ORDER BY id").all() as { action: string; target_kind: string; target_id: string; detail: string }[];
    expect(rows.map((x) => [x.action, `${x.target_kind}:${x.target_id}`])).toEqual([
      ['workflow.create', 'workflow:recall_2'],
      ['workflow.create', 'workflow:recall_3'],
      ['workflow.update', 'workflow:recall_3'],
      ['workflow.archive', 'workflow:recall_3'],
    ]);
    const every = (r.t.db.prepare('SELECT target_kind, target_id, detail FROM audit_log').all() as Record<string, string>[]).map((x) => Object.values(x).join(' ')).join(' ');
    for (const word of ['zephyrine', 'testperson']) expect(every.toLowerCase(), word).not.toContain(word);
    expect(every.replace(/\D+/g, ''), 'digits').not.toContain('6025550123');
    const text = log.text();
    for (const word of ['zephyrine', 'testperson']) expect(text.toLowerCase(), word).not.toContain(word);
    expect(text.replace(/\D+/g, ''), 'digits in the log').not.toContain('6025550123');
  });

  it('create copies only a cadence: from naming an exception or report workflow is 400, and nothing is written', async () => {
    const r = await rig();
    insertWorkflow(r.t.db, { key: 'wf_exc', name: 'An exception', description: '', pattern: 'exception', kind: null, status: 'off', seeded: false, banner: null }, {}, { kind: 'system' });
    insertWorkflow(r.t.db, { key: 'wf_rep', name: 'A report', description: '', pattern: 'report', kind: null, status: 'off', seeded: false, banner: null }, {}, { kind: 'system' });
    const written = (): number[] =>
      ['workflows', 'workflow_versions', "audit_log WHERE action LIKE 'workflow.%'"].map((t) => r.t.db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get() as number);
    const before = written();
    for (const from of ['wf_exc', 'wf_rep']) {
      const res = await r.call('POST', '/api/workflows', r.admin, { name: 'A copy', from });
      expect([res.status, res.body], from).toEqual([400, { error: 'invalid_request', message: 'invalid: from' }]);
    }
    expect(written()).toEqual(before);
  });

  it('an edit cannot move a cadence to an audience of another kind, and the stored workflow is unchanged', async () => {
    const r = await rig();
    workflow(r, 'wf_kind', testCadence({ daily_cap: 9 }));
    const stored = (): unknown => r.t.db.prepare("SELECT w.kind, w.version, v.settings FROM workflows w JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.version WHERE w.key = 'wf_kind'").get();
    const before = stored();
    const res = await r.call('PUT', '/api/workflows/wf_kind', r.admin, { settings: testCadence({ daily_cap: 9, audience: { key: 'test_pay', params: { days: 30 } } }) });
    expect([res.status, res.body]).toEqual([400, { error: 'invalid_settings', issues: [{ path: 'audience.key', code: 'invalid' }] }]);
    expect(stored()).toEqual(before);
    expect([versions(r, 'wf_kind'), caps(r)]).toEqual([1, { wf_kind: 9 }]);
    // The same kind is an ordinary edit.
    expect((await r.call('PUT', '/api/workflows/wf_kind', r.admin, { settings: testCadence({ daily_cap: 9, audience: { key: 'test_recall', params: { days: 31 } } }) })).status).toBe(200);
  });

  it('each action is audited with ids only', async () => {
    const r = await rig();
    addCrmPatient(r.t.db, { id: 'p_audit', first_name: 'Velmira', phone: '+16025550194', recall_due: TODAY, contact_email: false });
    const created = await r.call('POST', '/api/workflows', r.admin, { name: 'Audit recall', from: null, audience_key: 'test_recall' });
    const settings = (created.body.workflow as WorkflowDetail & { settings: CadenceSettings }).settings;
    await r.call('POST', '/api/workflows', r.owner, { name: 'Audit copy', from: 'recall_2' });
    const edited = { ...settings, daily_cap: 12 };
    await r.call('PUT', '/api/workflows/recall_2', r.admin, { settings: edited });
    const p = await preview(r, 'recall_2');
    await r.call('POST', '/api/workflows/recall_2/status', r.admin, { status: 'on', preview_token: p.token });
    const wf = r.t.db.prepare("SELECT id FROM workflows WHERE key = 'recall_2'").pluck().get() as number;
    const run = runFor(r, wf, 'p_audit');
    await r.call('POST', `/api/workflows/runs/${run}/pause`, r.member);
    await r.call('POST', `/api/workflows/runs/${run}/resume`, r.admin);
    await r.call('POST', `/api/workflows/runs/${run}/stop`, r.member);
    await r.call('POST', '/api/workflows/recall_2/archive', r.owner);

    const rows = r.t.db.prepare("SELECT actor_kind, action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'workflow.%' ORDER BY id").all() as { actor_kind: string; action: string; target_kind: string; target_id: string; detail: string }[];
    expect(rows.map((x) => ({ ...x, detail: JSON.parse(x.detail) as unknown }))).toEqual([
      { actor_kind: 'staff', action: 'workflow.create', target_kind: 'workflow', target_id: 'recall_2', detail: { key: 'recall_2', from: 'blank' } },
      { actor_kind: 'break_glass', action: 'workflow.create', target_kind: 'workflow', target_id: 'recall_3', detail: { key: 'recall_3', from: 'recall_2' } },
      { actor_kind: 'staff', action: 'workflow.update', target_kind: 'workflow', target_id: 'recall_2', detail: { key: 'recall_2', version: 2 } },
      { actor_kind: 'staff', action: 'workflow.status', target_kind: 'workflow', target_id: 'recall_2', detail: { key: 'recall_2', to: 'on', count: 1 } },
      { actor_kind: 'staff', action: 'workflow.run_pause', target_kind: 'run', target_id: String(run), detail: { key: 'recall_2', run } },
      { actor_kind: 'staff', action: 'workflow.run_resume', target_kind: 'run', target_id: String(run), detail: { key: 'recall_2', run } },
      { actor_kind: 'staff', action: 'workflow.run_stop', target_kind: 'run', target_id: String(run), detail: { key: 'recall_2', run } },
      { actor_kind: 'break_glass', action: 'workflow.archive', target_kind: 'workflow', target_id: 'recall_2', detail: { key: 'recall_2' } },
    ]);
    const all = JSON.stringify(rows);
    for (const secret of [p.token, 'Velmira', '+16025550194', 'cleaning']) expect(all).not.toContain(secret);
    // A wrong state is refused and writes nothing.
    expect((await r.call('POST', `/api/workflows/runs/${run}/resume`, r.admin)).body).toEqual({ error: 'run_state' });
    expect(r.t.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action LIKE 'workflow.%'").pluck().get()).toBe(8);
  });

  it('no patient detail reaches the logs', async () => {
    const log = captureLogger();
    const r = await rig(log);
    addCrmPatient(r.t.db, { id: 'p_log', first_name: 'Zephyrine', phone: '+16025550195', email: 'zephyrine@example.com', recall_due: TODAY });
    workflow(r, 'wf_log');
    const p = await preview(r, 'wf_log');
    // The admin's preview shows the patient; the log never does.
    expect(p.first_batch[0]?.name).toBe('Zephyrine Testperson');
    expect((await r.call('POST', '/api/workflows/wf_log/status', r.admin, { status: 'on', preview_token: p.token })).status).toBe(200);
    await r.t.deps.scheduler.tick();
    const runs = await r.call('GET', '/api/workflows/wf_log/runs', r.member);
    expect((runs.body.runs as { name: string }[]).map((x) => x.name)).toEqual(['Zephyrine Testperson']);
    const run = (runs.body.runs as { id: number }[])[0]?.id as number;
    await r.call('POST', `/api/workflows/runs/${run}/pause`, r.member);
    await r.call('GET', '/api/workflows/wf_log/live', r.member);
    await r.call('PUT', '/api/workflows/wf_log', r.admin, { settings: testCadence({ steps: [{ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: 'Zephyrine, a crown is $1,200. STOP' }] }) });

    const text = log.text();
    expect(text).toContain('"workflow":"wf_log"');
    for (const detail of ['Zephyrine', 'Testperson', '+16025550195', '6025550195', 'zephyrine@example.com', 'cleaning', '1,200', p.token, p.token.split('.')[1] as string]) {
      expect(text, detail).not.toContain(detail);
    }
  });
});

describe('the read fields the workflow pages need (FD-46)', () => {
  /** A scheduler whose audiences carry the fields under test. */
  function withAudiences(r: Rig, ...audiences: ReturnType<typeof testAudience>[]): void {
    r.t.deps.scheduler = createScheduler(r.t.deps, { audiences });
  }
  const setGoal = (r: Rig, runId: number, goal: string | null, goalAt: string | null, endedAt: string | null = null): void => {
    r.t.db.prepare('UPDATE workflow_runs SET goal = ?, goal_at = ?, ended_at = ? WHERE id = ?').run(goal, goalAt, endedAt, runId);
  };
  type Summary = { key: string; goal: string | null; cadence: CadenceSettings | null; results_7d: { sent: number; replied: number; booked: number; goals: number } };
  const summaries = async (r: Rig): Promise<Summary[]> => (await r.call('GET', '/api/workflows', r.member)).body.workflows as Summary[];

  it('each audience carries its reply scenario, or null', async () => {
    const r = await rig();
    withAudiences(r, testAudience({ reply_scenario: 'recall_reply' }), testAudience({ key: 'test_pay', label: 'Test balance', kind: 'balance', reply_scenario: null }));
    const list = (await r.call('GET', '/api/workflows/audiences', r.member)).body.audiences as { key: string; reply_scenario: string | null }[];
    expect(list.map((a) => [a.key, a.reply_scenario])).toEqual([['test_recall', 'recall_reply'], ['test_pay', null]]);
    // The workflow's own audience carries it too, and a workflow whose audience left the code has none.
    workflow(r, 'wf_reply');
    expect(((await r.call('GET', '/api/workflows/wf_reply', r.member)).body.workflow as WorkflowDetail & { audience: { reply_scenario: string | null } }).audience.reply_scenario).toBe('recall_reply');
    withAudiences(r);
    expect(((await r.call('GET', '/api/workflows/wf_reply', r.member)).body.workflow as WorkflowDetail & { audience: { reply_scenario: string | null } }).audience.reply_scenario).toBeNull();
  });

  it('a cadence summary carries its audience goal and its settings; patterns 3-4 carry null of both', async () => {
    const r = await rig();
    withAudiences(r, testAudience({ goal: 'treatment_scheduled' }), testAudience({ key: 'test_pay', label: 'Test balance', kind: 'balance', goal: null }));
    const mine = testCadence({ daily_cap: 33, exit_on: ['treatment_scheduled'] });
    workflow(r, 'wf_goal', mine);
    insertWorkflow(r.t.db, { key: 'wf_nogoal', name: 'No goal', description: '', pattern: 'cadence', kind: 'balance', status: 'off', seeded: false, banner: null }, testCadence({ audience: { key: 'test_pay', params: { days: 30 } } }), { kind: 'system' });
    insertWorkflow(r.t.db, { key: 'wf_rep', name: 'A report', description: '', pattern: 'report', kind: null, status: 'off', seeded: false, banner: null }, {}, { kind: 'system' });
    const by = Object.fromEntries((await summaries(r)).map((w) => [w.key, w])) as Record<string, Summary>;
    expect(by.wf_goal?.goal).toBe('treatment_scheduled');
    expect(by.wf_goal?.cadence).toEqual(mine);
    expect(by.wf_nogoal?.goal).toBeNull();
    expect(by.wf_nogoal?.cadence?.audience.key).toBe('test_pay');
    expect([by.wf_rep?.goal, by.wf_rep?.cadence]).toEqual([null, null]);
    // The detail carries both too, since a detail is a summary and more.
    const detail = (await r.call('GET', '/api/workflows/wf_goal', r.member)).body.workflow as Record<string, unknown>;
    expect([detail.goal, detail.cadence]).toEqual(['treatment_scheduled', mine]);
  });

  it('results_7d.goals counts every goal reached in 7 days; booked stays the booked ones', async () => {
    const r = await rig();
    withAudiences(r, testAudience());
    const wf = workflow(r, 'wf_goals');
    const other = workflow(r, 'wf_other');
    const day = 86_400_000;
    const at = (daysAgo: number): string => new Date(START - daysAgo * day).toISOString();
    const ids = ['p_g1', 'p_g2', 'p_g3', 'p_g4', 'p_g5'].map((p, i) => runFor(r, i === 4 ? other : wf, p, 'exited'));
    setGoal(r, ids[0] as number, 'booked', at(1));
    setGoal(r, ids[1] as number, 'paid', at(2));
    setGoal(r, ids[2] as number, 'treatment_scheduled', at(6));
    setGoal(r, ids[3] as number, 'booked', at(9)); // outside the 7 days
    setGoal(r, ids[4] as number, 'paid', at(1)); // another workflow's
    const by = Object.fromEntries((await summaries(r)).map((w) => [w.key, w.results_7d])) as Record<string, Summary['results_7d']>;
    expect(by.wf_goals).toEqual({ sent: 0, replied: 0, booked: 1, goals: 3 });
    expect(by.wf_other).toEqual({ sent: 0, replied: 0, booked: 0, goals: 1 });
  });

  it('a run row carries when it ended, null while it has not', async () => {
    const r = await rig();
    withAudiences(r, testAudience());
    const wf = workflow(r, 'wf_ended');
    const live = runFor(r, wf, 'p_e1', 'active');
    const done = runFor(r, wf, 'p_e2', 'exited');
    const ended = new Date(START - 3_600_000).toISOString();
    setGoal(r, done, null, null, ended);
    const rows = (await r.call('GET', '/api/workflows/wf_ended/runs', r.member)).body.runs as { id: number; ended_at: string | null }[];
    expect(rows.map((x) => [x.id, x.ended_at])).toEqual([[done, ended], [live, null]]);
    // An action's answer is a row too: stopping ends it now.
    const stopped = (await r.call('POST', `/api/workflows/runs/${live}/stop`, r.member)).body.run as { ended_at: string | null };
    expect(stopped.ended_at).toBe(new Date(clockMs).toISOString());
  });

  it('the 409 field_unavailable body names the fields and nothing else, on a switch and on a save', async () => {
    const r = await rig();
    const pay = testCadence({ audience: { key: 'test_pay', params: { days: 30 } }, steps: [{ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: `${TEXT} {pay_link}` }] });
    insertWorkflow(r.t.db, { key: 'wf_pay', name: 'Pay', description: '', pattern: 'cadence', kind: 'balance', status: 'off', seeded: false, banner: null }, pay, { kind: 'system' });
    const p = await preview(r, 'wf_pay');
    const sw = await r.call('POST', '/api/workflows/wf_pay/status', r.admin, { status: 'on', preview_token: p.token });
    expect([sw.status, sw.body]).toEqual([409, { error: 'field_unavailable', fields: ['pay_link'] }]);
    // A save of an on workflow meets the same refusal.
    r.t.db.prepare("UPDATE workflows SET status = 'on' WHERE key = 'wf_pay'").run();
    const put = await r.call('PUT', '/api/workflows/wf_pay', r.admin, { settings: pay, preview_token: (await preview(r, 'wf_pay', pay)).token });
    expect([put.status, put.body]).toEqual([409, { error: 'field_unavailable', fields: ['pay_link'] }]);
    // Names only: no template text, no token, no patient.
    for (const raw of [sw.raw, put.raw]) for (const secret of [p.token, 'cleaning', 'Reply to book']) expect(raw).not.toContain(secret);
    // The other 409s keep their one-key body.
    expect((await r.call('POST', '/api/workflows/wf_pay/status', r.admin, { status: 'on' })).body).toEqual({ error: 'preview_required' });
  });
});
