import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type CapturedLog, type TestApp } from '../../test/helpers.js';
import { ACTIONS } from '../actions/catalog.js';
import {
  RESERVED_SCENARIO_KEYS,
  type ActionInfo,
  type Scenario,
  type ScenarioListItem,
  type ScenariosApi,
} from '../contracts.js';
import { recordInbound } from '../conversations/core.js';
import { ATLANTIC_ASSISTANT, ATLANTIC_SCENARIOS, seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { actionsIn, getScenario, listScenarios } from './scenarios.js';
import { getAssistantSettings, saveAssistantSettings } from './settings.js';

// A Tuesday, 10:00 in Phoenix. Every turn below is written at a fixed time from it.
const NOW = '2026-11-10T17:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ago = (ms: number): string => new Date(NOW_MS - ms).toISOString();
// Pino's own keys; anything else on a line was put there by the route.
const PINO_KEYS = ['level', 'time', 'pid', 'hostname', 'reqId', 'msg'];

let t: TestApp | null = null;
let restore: (() => void) | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

interface Rig {
  t: TestApp;
  admin: { id: number; cookie: string };
  staff: string;
  owner: string;
  conversation: number;
}

/** The app at NOW with the Atlantic install's scenarios and teams, and invented staff. */
async function rig(log?: CapturedLog): Promise<Rig> {
  restore = freezeClock(NOW);
  const app = await buildTestApp(log ? { log: log.log } : {});
  t = app;
  const { db } = app;
  seedAtlanticSetup(db);
  const admin = seedAgent(db, { first_name: 'Wren', last_name: 'Okafor', role: 'admin' });
  const member = seedAgent(db, { first_name: 'Ilse', last_name: 'Varga' });
  const conversation = recordInbound(db, { channel: 'sms', address: '+16025550142', body: 'hello', provider_message_id: 'p-1' }).conversation.id;
  return {
    t: app,
    admin: { id: admin.id, cookie: authCookie(app.app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' }) },
    staff: authCookie(app.app, db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
    owner: authCookie(app.app, db, { kind: 'owner' }),
    conversation,
  };
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const call = (r: Rig, method: Method, url: string, cookie: string | null, payload?: unknown) =>
  r.t.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload === undefined ? {} : { payload: payload as object }) });

const turn = (r: Rig, key: string | null, at: string): void => {
  r.t.db
    .prepare("INSERT INTO assistant_turns (conversation_id, started_at, outcome, scenario_key, trace) VALUES (?, ?, 'replied', ?, '[]')")
    .run(r.conversation, at, key);
};

// Bland steps: no amounts, digits or conditions, so they pass the outbound checks whatever their lexicon holds.
const NEW: Scenario = {
  key: 'lab_results',
  title: 'Lab results',
  when_applies: 'A patient asks where their lab results are.',
  steps: '1. Thank them for asking.\n2. Add a private note with @add_note.\n3. Pass it on with @hand_off.',
  policy: 'human',
  team_key: 'clinical',
  priority: 'normal',
  holding: 'person_handoff',
  completes_with: null,
  channels: ['sms', 'webchat'],
  openers: ['Where are my results?'],
  enabled: true,
};
const { key: _key, ...NEW_WRITE } = NEW;

const post = (r: Rig, over: Record<string, unknown> = {}, cookie: string | null = r.admin.cookie) => call(r, 'POST', '/api/scenarios', cookie, { ...NEW, ...over });
const put = (r: Rig, key: string, over: Record<string, unknown> = {}, cookie: string | null = r.admin.cookie) => call(r, 'PUT', `/api/scenarios/${key}`, cookie, { ...NEW_WRITE, ...over });

const auditRows = (r: Rig) =>
  r.t.db.prepare("SELECT action, actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'scenario.%' ORDER BY id").all() as {
    action: string;
    actor_kind: string;
    actor_id: number | null;
    target_kind: string;
    target_id: string;
    detail: string;
  }[];

const stored = (r: Rig, key: string): Scenario | null => getScenario(r.t.db, key);

describe('GET /api/scenarios', () => {
  it("lists every scenario with its actions and this week's runs", async () => {
    const r = await rig();
    // Seven days minus a minute is inside; plus a minute, and eight days, are out; a turn with no scenario counts for none.
    turn(r, 'new_patient_intake', ago(MIN));
    turn(r, 'new_patient_intake', ago(7 * DAY - MIN));
    turn(r, 'new_patient_intake', ago(7 * DAY + MIN));
    turn(r, 'new_patient_intake', ago(8 * DAY));
    turn(r, 'recall_reply', ago(3 * DAY));
    turn(r, 'recall_replyx', ago(3 * DAY)); // compared whole, never as a prefix
    turn(r, null, ago(MIN));

    const res = await call(r, 'GET', '/api/scenarios', r.staff);
    expect(res.statusCode).toBe(200);
    const body = res.json<ScenariosApi['GET /api/scenarios']['res']>();
    expect(body.scenarios.map((s) => s.key)).toEqual(listScenarios(r.t.db).map((s) => s.key));
    expect(body.scenarios).toHaveLength(ATLANTIC_SCENARIOS.length);

    const by = new Map(body.scenarios.map((s) => [s.key, s]));
    expect(by.get('new_patient_intake')?.runs_this_week).toBe(2);
    expect(by.get('recall_reply')?.runs_this_week).toBe(1);
    expect(by.get('hours_faq')?.runs_this_week).toBe(0);
    for (const s of body.scenarios) {
      expect(s.actions, s.key).toEqual(actionsIn(s.steps));
      expect(s.updated_at, s.key).toBe(NOW);
    }
    const intake = by.get('new_patient_intake') as ScenarioListItem;
    expect(intake).toMatchObject({ title: stored(r, 'new_patient_intake')?.title, policy: stored(r, 'new_patient_intake')?.policy });
    expect(body.teams.map((x) => x.key)).toEqual(['front_office', 'billing', 'clinical']);
    expect(body.teams[0]).toEqual({ key: 'front_office', name: 'Front Office' });
    expect(body.human_name).toBe(ATLANTIC_ASSISTANT.human_name);

    expect((await call(r, 'GET', '/api/scenarios', null)).statusCode).toBe(401);
  });
});

describe('writes', () => {
  it('admins create and edit; staff get 403 and the signed-out 401', async () => {
    const r = await rig();
    const created = await post(r);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json<{ scenario: ScenarioListItem }>().scenario).toMatchObject({ ...NEW, actions: ['add_note', 'hand_off'], runs_this_week: 0 });
    expect(stored(r, 'lab_results')).toEqual(NEW);

    const edited = await put(r, 'lab_results', { title: 'Lab and x-ray results', policy: 'draft', holding: null, enabled: false });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(stored(r, 'lab_results')).toMatchObject({ title: 'Lab and x-ray results', policy: 'draft', holding: null, enabled: false });

    // The owner is an admin too.
    expect((await put(r, 'lab_results', { priority: 'high' }, r.owner)).statusCode).toBe(200);

    // Staff and the signed-out change nothing.
    const before = listScenarios(r.t.db);
    for (const cookie of [r.staff, null]) {
      const want = cookie === null ? 401 : 403;
      expect((await post(r, { key: 'another_one' }, cookie)).statusCode).toBe(want);
      expect((await put(r, 'lab_results', { title: 'Hijacked' }, cookie)).statusCode).toBe(want);
      expect((await call(r, 'DELETE', '/api/scenarios/lab_results', cookie)).statusCode).toBe(want);
    }
    expect(listScenarios(r.t.db)).toEqual(before);
  });

  it('steps may mention only catalog actions, and the completing action must be among them', async () => {
    const r = await rig();
    const unknown = await post(r, { steps: '1. Ask for a favour with @launch_rockets.' });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({ error: 'unknown_action' });
    expect(unknown.body).not.toContain('launch_rockets');
    expect(stored(r, 'lab_results')).toBeNull();

    // An email address mentions nothing.
    const email = await post(r, { steps: '1. Tell them to write to frontdesk@example.com.\n2. Add a private note with @add_note.' });
    expect(email.statusCode, email.body).toBe(201);

    const missing = await put(r, 'lab_results', { policy: 'auto', holding: null, completes_with: 'book_slot' });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: 'completes_with_not_in_steps' });
    expect(missing.body).toContain('completes_with');
    expect(stored(r, 'lab_results')?.completes_with).toBeNull();

    const fine = await put(r, 'lab_results', { policy: 'auto', holding: null, steps: '1. Offer times with @find_slots.\n2. Book the one they pick with @book_slot.', completes_with: 'book_slot' });
    expect(fine.statusCode, fine.body).toBe(200);
    expect(stored(r, 'lab_results')?.completes_with).toBe('book_slot');
  });

  it('steps that trip an outbound check are refused', async () => {
    const r = await rig();
    const res = await post(r, { steps: 'Tell them a crown is $1,200.' });
    expect(res.statusCode).toBe(400);
    const body = res.json<{ error: string; message: string }>();
    expect(body.error).toBe('steps_unsafe');
    // The hits' keys, never the text that matched.
    expect(body.message).toContain('steps');
    expect(body.message).toContain('amount');
    expect(res.body).not.toContain('1,200');
    expect(stored(r, 'lab_results')).toBeNull();
    // The same refusal on an edit leaves the stored steps as they were.
    const was = stored(r, 'new_patient_intake')?.steps;
    const edit = await call(r, 'PUT', '/api/scenarios/new_patient_intake', r.admin.cookie, { ...stored(r, 'new_patient_intake'), key: undefined, steps: 'Tell them a crown is $1,200.' });
    expect(edit.statusCode).toBe(400);
    expect(stored(r, 'new_patient_intake')?.steps).toBe(was);
  });

  it('the key is fixed and unique', async () => {
    const r = await rig();
    expect((await post(r)).statusCode).toBe(201);
    const again = await post(r, { title: 'Second try' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'scenario_exists' });
    expect(stored(r, 'lab_results')?.title).toBe('Lab results');

    for (const key of ['Lab', 'a', '1lab', 'lab-results', 'lab results', 'x'.repeat(49), 'lab_12345678']) {
      const bad = await post(r, { key });
      expect(bad.statusCode, key).toBe(400);
      expect(bad.json(), key).toMatchObject({ error: 'invalid_request', message: 'invalid: key' });
    }

    // The path's key is the scenario; a body that names a key is refused, and nothing is renamed.
    const renamed = await call(r, 'PUT', '/api/scenarios/lab_results', r.admin.cookie, { ...NEW, key: 'renamed_results' });
    expect(renamed.statusCode).toBe(400);
    expect(renamed.json()).toMatchObject({ message: 'invalid: key' });
    expect(stored(r, 'renamed_results')).toBeNull();
    expect(stored(r, 'lab_results')).not.toBeNull();

    const none = await put(r, 'not_a_scenario');
    expect(none.statusCode).toBe(404);
    expect(stored(r, 'not_a_scenario')).toBeNull();
  });

  it('an unknown team or a holding message outside human is refused', async () => {
    const r = await rig();
    for (const team_key of ['no_such_team', null]) {
      const res = await post(r, { team_key });
      expect(res.statusCode, String(team_key)).toBe(400);
      expect(res.json(), String(team_key)).toMatchObject({ error: 'unknown_team', message: 'invalid: team_key' });
    }
    expect(stored(r, 'lab_results')).toBeNull();

    for (const policy of ['auto', 'draft']) {
      const res = await post(r, { policy, holding: 'money_holding' });
      expect(res.statusCode, policy).toBe(400);
      expect(res.json(), policy).toMatchObject({ message: 'invalid: holding' });
    }
    expect(stored(r, 'lab_results')).toBeNull();
    // On an auto scenario the holding message is simply null.
    expect((await post(r, { policy: 'auto', holding: null })).statusCode).toBe(201);
    expect(stored(r, 'lab_results')?.holding).toBeNull();
    // And human keeps its own.
    expect((await put(r, 'lab_results', { policy: 'human', holding: 'money_holding' })).statusCode).toBe(200);
    expect(stored(r, 'lab_results')?.holding).toBe('money_holding');
  });

  it('checks run in the contract order, and say which field without a value', async () => {
    const r = await rig();
    // Two faults at once: the earlier rule answers.
    const a = await post(r, { steps: 'Use @launch_rockets.', team_key: 'no_such_team' });
    expect(a.json()).toMatchObject({ error: 'unknown_action' });
    const b = await post(r, { team_key: 'no_such_team', policy: 'auto', holding: 'money_holding' });
    expect(b.json()).toMatchObject({ error: 'unknown_team' });
    const c = await post(r, { title: 'x'.repeat(81), steps: 'Use @launch_rockets.' });
    expect(c.json()).toMatchObject({ error: 'invalid_request', message: 'invalid: title' });
    const d = await post(r, { when_applies: 'x'.repeat(301) });
    expect(d.json()).toMatchObject({ message: 'invalid: when_applies' });
    expect((await post(r, { title: '   ' })).json()).toMatchObject({ message: 'invalid: title' });
    expect((await post(r, { steps: '' })).json()).toMatchObject({ message: 'invalid: steps' });
    expect((await post(r, { steps: 'x'.repeat(4001) })).json()).toMatchObject({ message: 'invalid: steps' });
    expect((await post(r, { channels: [] })).json()).toMatchObject({ message: 'invalid: channels' });
    expect((await post(r, { channels: ['pigeon'] })).json()).toMatchObject({ message: 'invalid: channels' });
    expect((await post(r, { openers: ['a', 'b', 'c', 'd', 'e', 'f'] })).json()).toMatchObject({ message: 'invalid: openers' });
    expect((await post(r, { openers: ['x'.repeat(161)] })).json()).toMatchObject({ message: 'invalid: openers' });
    expect((await post(r, { openers: [''] })).json()).toMatchObject({ message: 'invalid: openers' });
    expect((await post(r, { policy: 'sometimes' })).json()).toMatchObject({ message: 'invalid: policy' });
    expect((await post(r, { surprise: 1 })).json()).toMatchObject({ message: 'invalid: body' });
    expect(stored(r, 'lab_results')).toBeNull();
    // Edge sizes pass.
    const edge = await post(r, { title: 'T'.repeat(80), when_applies: 'W'.repeat(300), openers: ['o', 'p', 'q', 'r', 's'] });
    expect(edge.statusCode, edge.body).toBe(201);
  });
});

describe('audit', () => {
  it('each changed field writes one audit entry of keys; a policy change records from and to', async () => {
    const r = await rig();
    expect((await post(r)).statusCode).toBe(201);
    expect((await put(r, 'lab_results', {})).statusCode).toBe(200); // nothing changed: nothing written
    expect(auditRows(r)).toEqual([
      { action: 'scenario.create', actor_kind: 'staff', actor_id: r.admin.id, target_kind: 'scenario', target_id: 'lab_results', detail: '{"key":"lab_results"}' },
    ]);

    const edit = await put(r, 'lab_results', {
      title: 'Zorblax results',
      steps: '1. Thank them for asking.\n2. Pass it on with @hand_off.',
      policy: 'draft',
      holding: null,
      priority: 'urgent',
      team_key: 'billing',
      enabled: false,
      openers: ['Quizzical opener'],
      channels: ['sms'],
    });
    expect(edit.statusCode, edit.body).toBe(200);
    const rows = auditRows(r).slice(1);
    expect(rows.every((x) => x.action === 'scenario.update' && x.target_kind === 'scenario' && x.target_id === 'lab_results' && x.actor_id === r.admin.id)).toBe(true);
    const details = rows.map((x) => JSON.parse(x.detail) as Record<string, unknown>);
    expect(details).toEqual([
      { key: 'lab_results', field: 'title' },
      { key: 'lab_results', field: 'steps' },
      { key: 'lab_results', field: 'policy', from: 'human', to: 'draft' },
      { key: 'lab_results', field: 'team_key', from: 'clinical', to: 'billing' },
      { key: 'lab_results', field: 'priority', from: 'normal', to: 'urgent' },
      { key: 'lab_results', field: 'holding' },
      { key: 'lab_results', field: 'channels' },
      { key: 'lab_results', field: 'openers' },
      { key: 'lab_results', field: 'enabled', from: true, to: false },
    ]);
    // No text of the scenario reaches an audit detail.
    const all = auditRows(r).map((x) => x.detail).join('\n');
    for (const secret of ['Zorblax', 'Thank them', 'Quizzical', 'person_handoff', 'asking']) expect(all).not.toContain(secret);

    expect((await call(r, 'DELETE', '/api/scenarios/lab_results', r.admin.cookie)).statusCode).toBe(200);
    expect(auditRows(r).at(-1)).toMatchObject({ action: 'scenario.delete', target_id: 'lab_results', detail: '{"key":"lab_results"}' });
    expect(auditRows(r)).toHaveLength(1 + 9 + 1);
  });

  it('the owner is recorded as break-glass', async () => {
    const r = await rig();
    expect((await post(r, {}, r.owner)).statusCode).toBe(201);
    expect(auditRows(r)[0]).toMatchObject({ actor_kind: 'break_glass', actor_id: null, target_id: 'lab_results' });
  });
});

describe('DELETE /api/scenarios/:key', () => {
  it('a reserved or used scenario cannot be deleted; a fresh one can', async () => {
    const r = await rig();
    expect(RESERVED_SCENARIO_KEYS).toEqual(['cancellation_fill', 'anything_else']);
    expect(stored(r, 'cancellation_fill')).not.toBeNull();
    const reserved = await call(r, 'DELETE', '/api/scenarios/cancellation_fill', r.admin.cookie);
    expect(reserved.statusCode).toBe(409);
    expect(reserved.json()).toMatchObject({ error: 'scenario_reserved' });
    expect(stored(r, 'cancellation_fill')).not.toBeNull();

    // Any turn that named it, however long ago, keeps it.
    turn(r, 'hours_faq', ago(40 * DAY));
    const used = await call(r, 'DELETE', '/api/scenarios/hours_faq', r.admin.cookie);
    expect(used.statusCode).toBe(409);
    expect(used.json()).toMatchObject({ error: 'scenario_in_use' });
    expect(stored(r, 'hours_faq')).not.toBeNull();

    expect((await post(r)).statusCode).toBe(201);
    const gone = await call(r, 'DELETE', '/api/scenarios/lab_results', r.admin.cookie);
    expect(gone.statusCode).toBe(200);
    expect(gone.json()).toEqual({ ok: true });
    expect(stored(r, 'lab_results')).toBeNull();
    expect((await call(r, 'DELETE', '/api/scenarios/lab_results', r.admin.cookie)).statusCode).toBe(404);
    // Refusals write no audit entry.
    expect(auditRows(r).map((x) => x.action)).toEqual(['scenario.create', 'scenario.delete']);
  });
});

describe('GET /api/scenarios/actions', () => {
  it('the action list carries kind, group and who may call it', async () => {
    const r = await rig();
    const res = await call(r, 'GET', '/api/scenarios/actions', r.staff);
    expect(res.statusCode).toBe(200);
    const { actions } = res.json<{ actions: ActionInfo[] }>();
    const by = new Map(actions.map((a) => [a.name, a]));
    for (const name of Object.keys(ACTIONS)) expect(by.has(name), name).toBe(true);
    for (const a of actions) {
      expect(['read', 'write'], a.name).toContain(a.kind);
      expect(['builtin', 'practice'], a.name).toContain(a.group);
      expect(a.description, a.name).not.toBe('');
      expect(a.tiers.length, a.name).toBeGreaterThan(0);
      expect(a.channels.length, a.name).toBeGreaterThan(0);
    }
    expect(by.get('add_note')).toMatchObject({ kind: 'write', group: 'builtin', tiers: ['unknown', 'unverified', 'verified'], channels: ['phone', 'other'] });
    expect(by.get('hand_off')?.group).toBe('builtin');
    expect(by.get('knowledge_lookup')?.group).toBe('builtin');
    expect(by.get('find_slots')).toMatchObject({ kind: 'read', group: 'practice' });
    expect(by.get('book_slot')).toMatchObject({ kind: 'write', group: 'practice', tiers: ['verified'], channels: ['phone', 'other'] });
    expect(by.get('register_new_patient')).toMatchObject({ group: 'practice', tiers: ['unknown'], channels: ['phone'] });
    expect((await call(r, 'GET', '/api/scenarios/actions', null)).statusCode).toBe(401);
  });
});

describe('the Atlantic seed', () => {
  it('every seeded scenario writes back through PUT unchanged', async () => {
    const r = await rig();
    const before = listScenarios(r.t.db);
    expect(before).toHaveLength(ATLANTIC_SCENARIOS.length);
    const stamps = r.t.db.prepare('SELECT key, updated_at FROM scenarios ORDER BY id').all();
    for (const s of before) {
      const { key, ...write } = s;
      const res = await call(r, 'PUT', `/api/scenarios/${key}`, r.admin.cookie, write);
      expect(res.statusCode, `${key}: ${res.body}`).toBe(200);
      expect(res.json<{ scenario: Scenario }>().scenario).toMatchObject(s);
    }
    expect(listScenarios(r.t.db)).toEqual(before);
    expect(r.t.db.prepare('SELECT key, updated_at FROM scenarios ORDER BY id').all()).toEqual(stamps);
    expect(auditRows(r)).toEqual([]);
  });
});

describe('logs', () => {
  it('each route logs the route, status, key and time, and nothing a scenario says', async () => {
    const log = captureLogger();
    const r = await rig(log);
    const secrets = ['Zorblax', 'Quizzical', 'Thank them', 'asking', 'results are'];
    const body = { title: 'Zorblax', when_applies: 'Where results are kept', openers: ['Quizzical opener'], steps: '1. Thank them for asking.\n2. Pass it on with @hand_off.' };
    expect((await post(r, body)).statusCode).toBe(201);
    expect((await put(r, 'lab_results', { ...body, priority: 'high' })).statusCode).toBe(200);
    expect((await post(r, body)).statusCode).toBe(409);
    expect((await post(r, { ...body, key: 'second_one', steps: 'Tell them a crown is $1,200. Zorblax' })).statusCode).toBe(400);
    expect((await call(r, 'GET', '/api/scenarios', r.staff)).statusCode).toBe(200);
    expect((await call(r, 'GET', '/api/scenarios/actions', r.staff)).statusCode).toBe(200);
    expect((await call(r, 'DELETE', '/api/scenarios/lab_results', r.admin.cookie)).statusCode).toBe(200);

    const text = log.text();
    for (const secret of [...secrets, '1,200']) expect(text, `a log line carries "${secret}"`).not.toContain(secret);
    const own = log.lines().filter((l) => typeof l.route === 'string' && String(l.route).includes('/api/scenarios'));
    expect(own.map((l) => [l.route, l.status, l.scenario_key])).toEqual([
      ['POST /api/scenarios', 201, 'lab_results'],
      ['PUT /api/scenarios/:key', 200, 'lab_results'],
      ['POST /api/scenarios', 409, 'lab_results'],
      ['POST /api/scenarios', 400, 'second_one'],
      ['GET /api/scenarios', 200, undefined],
      ['GET /api/scenarios/actions', 200, undefined],
      ['DELETE /api/scenarios/:key', 200, 'lab_results'],
    ]);
    for (const line of own) {
      const extra = Object.keys(line).filter((k) => !PINO_KEYS.includes(k));
      expect(extra.filter((k) => !['route', 'status', 'ms', 'scenario_key'].includes(k)), String(line.route)).toEqual([]);
      expect(line.ms).toEqual(expect.any(Number));
    }
  });
});
describe('the outbound check on steps', () => {
  it("is given the assistant's first name: a two-word contact name still refuses \"I'm <first name>\"", async () => {
    const r = await rig();
    saveAssistantSettings(r.t.db, { ...getAssistantSettings(r.t.db), human_name: 'Dana Whitfield' });
    const res = await post(r, { steps: "1. Tell them I'm Dana.\n2. Add a private note with @add_note." });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ error: 'steps_unsafe' });
    expect(res.json<{ message: string }>().message).toContain('impersonation');
    expect(stored(r, 'lab_results')).toBeNull();
  });
});
