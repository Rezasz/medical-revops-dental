import { Worker } from 'node:worker_threads';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';
import { LABEL_COLORS, TEAMS_ROUTES, type LabelRow, type PromiseTargets, type TeamRow } from '../contracts.js';
import { addLabel, getConversation, listEvents, recordInbound, updateConversation } from '../conversations/core.js';
import { DEFAULT_PROMISE_TARGETS, getPromiseTargets } from '../conversations/promises.js';
import { createLabel, createTeam, listLabels, listTeams, setTeamMembers } from '../conversations/teams.js';
import { routeParts } from '../http.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function setup() {
  t = await buildTestApp();
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    admin,
    member,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
function call(method: Method, url: string, cookie: string | null, payload?: unknown): Promise<LightMyRequestResponse> {
  const opts: InjectOptions = { method, url, headers: cookie ? { cookie } : {} };
  if (payload !== undefined) opts.payload = payload as InjectOptions['payload'];
  return t!.app.inject(opts);
}

type AuditRow = { action: string; actor_kind: string; actor_id: number | null; target_kind: string | null; target_id: string | null; detail: string };
const auditRows = () =>
  t!.db
    .prepare("SELECT action, actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'team.%' OR action LIKE 'label.%' OR action LIKE 'promise_targets.%' ORDER BY id")
    .all() as AuditRow[];

const SYSTEM = { kind: 'system' } as const;
let addressSeq = 0;
/** A patient thread; the number is invented. */
function thread(): number {
  addressSeq += 1;
  return recordInbound(t!.db, { channel: 'sms', address: `+160255501${String(10 + addressSeq)}`, body: 'hello', provider_message_id: `p-${addressSeq}` }).conversation.id;
}

const custom: PromiseTargets = { ...DEFAULT_PROMISE_TARGETS, first_reply: { minutes: 20 }, resolution: { business_days: 2 } };

describe('teams routes', () => {
  it('teams, labels and targets are readable by staff and writable by admins only', async () => {
    const { t, admin, member, owner, adminCookie, memberCookie } = await setup();
    const team = createTeam(t.db, { key: 'front_desk', name: 'Front desk' });
    setTeamMembers(t.db, team.id, [{ staff_id: member.id, is_lead: true }]);
    const label = createLabel(t.db, { key: 'recall', name: 'Recall', color: 'teal' });

    const requests: Record<(typeof TEAMS_ROUTES)[number], { url: string; body?: unknown }> = {
      'GET /api/teams': { url: '/api/teams' },
      'POST /api/teams': { url: '/api/teams', body: { key: 'billing', name: 'Billing' } },
      'PATCH /api/teams/:id': { url: `/api/teams/${team.id}`, body: { name: 'Front office' } },
      'PUT /api/teams/:id/members': { url: `/api/teams/${team.id}/members`, body: { members: [{ staff_id: admin.id }] } },
      'DELETE /api/teams/:id': { url: `/api/teams/${team.id}` },
      'GET /api/labels': { url: '/api/labels' },
      'POST /api/labels': { url: '/api/labels', body: { key: 'new_patient', name: 'New patient', color: 'blue' } },
      'PATCH /api/labels/:id': { url: `/api/labels/${label.id}`, body: { color: 'red' } },
      'DELETE /api/labels/:id': { url: `/api/labels/${label.id}` },
      'GET /api/settings/promises': { url: '/api/settings/promises' },
      'PUT /api/settings/promises': { url: '/api/settings/promises', body: { targets: custom } },
    };
    expect(Object.keys(requests).sort()).toEqual([...TEAMS_ROUTES].sort());
    const isRead = (route: string) => route.startsWith('GET ');

    const before = { teams: listTeams(t.db), labels: listLabels(t.db), targets: getPromiseTargets(t.db) };
    for (const route of TEAMS_ROUTES) {
      const { method } = routeParts(route);
      const { url, body } = requests[route];
      expect((await call(method, url, null, body)).statusCode, `${route} signed out`).toBe(401);
      const asMember = await call(method, url, memberCookie, body);
      expect(asMember.statusCode, `${route} staff`).toBe(isRead(route) ? 200 : 403);
    }
    // nothing the refused calls asked for happened
    expect({ teams: listTeams(t.db), labels: listLabels(t.db), targets: getPromiseTargets(t.db) }).toEqual(before);
    expect(auditRows()).toEqual([]);

    // what a signed-in reader sees
    const teams = await call('GET', '/api/teams', memberCookie);
    expect(teams.json()).toEqual({
      teams: [{ id: team.id, key: 'front_desk', name: 'Front desk', members: [{ staff_id: member.id, name: 'Pell Ruddock', is_lead: true }] }],
    });
    const labels = await call('GET', '/api/labels', memberCookie);
    expect(labels.json<{ labels: LabelRow[] }>().labels.map((l) => l.key)).toEqual(['recall']);
    expect((await call('GET', '/api/settings/promises', memberCookie)).json()).toEqual({ targets: DEFAULT_PROMISE_TARGETS });

    // an admin and the owner may write
    for (const route of TEAMS_ROUTES) {
      const { method } = routeParts(route);
      const { url, body } = requests[route];
      expect((await call(method, url, adminCookie, body)).statusCode, `${route} admin`).toBe(200);
    }
    const created = await call('POST', '/api/teams', owner, { key: 'owner_team', name: 'Owner team' });
    expect(created.statusCode).toBe(200);
    expect(created.json<{ team: TeamRow }>().team).toMatchObject({ key: 'owner_team', name: 'Owner team' });
    expect(getPromiseTargets(t.db)).toEqual(custom);
  });

  it('every write is audited', async () => {
    const { t, admin, member, owner, adminCookie } = await setup();
    const make = await call('POST', '/api/teams', adminCookie, { key: 'front_desk', name: 'Front desk' });
    expect(make.statusCode).toBe(200);
    const team = make.json<{ team: TeamRow }>().team;
    expect((await call('PATCH', `/api/teams/${team.id}`, adminCookie, { name: 'Front office' })).statusCode).toBe(200);
    expect((await call('PUT', `/api/teams/${team.id}/members`, adminCookie, { members: [{ staff_id: member.id, is_lead: true }] })).statusCode).toBe(200);
    const made = await call('POST', '/api/labels', adminCookie, { key: 'recall', name: 'Recall', color: 'teal' });
    expect(made.statusCode).toBe(200);
    const label = made.json<{ label: LabelRow }>().label;
    expect((await call('PATCH', `/api/labels/${label.id}`, adminCookie, { name: 'Recalls', color: 'amber' })).statusCode).toBe(200);
    expect((await call('PUT', '/api/settings/promises', adminCookie, { targets: custom })).statusCode).toBe(200);
    expect((await call('DELETE', `/api/labels/${label.id}`, adminCookie)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/teams/${team.id}`, owner)).statusCode).toBe(200);

    const rows = auditRows().map((r) => ({ ...r, detail: JSON.parse(r.detail) as unknown }));
    expect(rows).toEqual([
      { action: 'team.create', actor_kind: 'staff', actor_id: admin.id, target_kind: 'team', target_id: String(team.id), detail: { key: 'front_desk' } },
      { action: 'team.update', actor_kind: 'staff', actor_id: admin.id, target_kind: 'team', target_id: String(team.id), detail: { fields: 'name' } },
      { action: 'team.members', actor_kind: 'staff', actor_id: admin.id, target_kind: 'team', target_id: String(team.id), detail: {} },
      { action: 'label.create', actor_kind: 'staff', actor_id: admin.id, target_kind: 'label', target_id: String(label.id), detail: { key: 'recall' } },
      { action: 'label.update', actor_kind: 'staff', actor_id: admin.id, target_kind: 'label', target_id: String(label.id), detail: { fields: 'name,color' } },
      { action: 'promise_targets.update', actor_kind: 'staff', actor_id: admin.id, target_kind: null, target_id: null, detail: { fields: 'first_reply,resolution' } },
      { action: 'label.delete', actor_kind: 'staff', actor_id: admin.id, target_kind: 'label', target_id: String(label.id), detail: {} },
      { action: 'team.delete', actor_kind: 'break_glass', actor_id: null, target_kind: 'team', target_id: String(team.id), detail: {} },
    ]);
    // names and values never reach the log
    const text = JSON.stringify(rows);
    for (const secret of ['Front desk', 'Front office', 'Recall', 'Recalls', 'Pell', 'Ruddock']) expect(text).not.toContain(secret);

    // a write that changes nothing or is refused leaves no entry
    const count = auditRows().length;
    expect((await call('PUT', '/api/settings/promises', adminCookie, { targets: custom })).statusCode).toBe(200); // the same targets again
    expect((await call('POST', '/api/teams', adminCookie, { key: 'Bad Key', name: 'x' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/teams/999999', adminCookie, { name: 'x' })).statusCode).toBe(404);
    expect((await call('PUT', '/api/teams/999999/members', adminCookie, { members: [] })).statusCode).toBe(404);
    expect((await call('DELETE', '/api/labels/999999', adminCookie)).statusCode).toBe(404);
    expect((await call('PUT', '/api/settings/promises', adminCookie, { targets: { ...custom, approval: { minutes: 0 } } })).statusCode).toBe(400);
    expect(auditRows()).toHaveLength(count);
  });

  it('a team in use cannot be deleted', async () => {
    const { t, admin, adminCookie } = await setup();
    const clinical = createTeam(t.db, { key: 'clinical', name: 'Clinical team' });
    const other = createTeam(t.db, { key: 'billing', name: 'Billing team' });
    setTeamMembers(t.db, clinical.id, [{ staff_id: admin.id }]);
    const open = thread();
    const snoozed = thread();
    const resolved = thread();
    const elsewhere = thread();
    for (const id of [open, snoozed, resolved]) updateConversation(t.db, id, { team_id: clinical.id }, SYSTEM);
    updateConversation(t.db, elsewhere, { team_id: other.id, status: 'resolved' }, SYSTEM);
    updateConversation(t.db, snoozed, { status: 'snoozed', snoozed_until: '2099-01-01T09:00:00.000Z' }, SYSTEM);
    updateConversation(t.db, resolved, { status: 'resolved' }, SYSTEM);
    const teamEvents = (id: number) => listEvents(t.db, id).filter((e) => e.type === 'team');

    // open and snoozed conversations hold the team: 409, and nothing moves, the resolved one included
    const refused = await call('DELETE', `/api/teams/${clinical.id}`, adminCookie);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'team_in_use' });
    expect(listTeams(t.db).map((x) => x.key)).toEqual(['clinical', 'billing']);
    expect(getConversation(t.db, resolved)!.team_id).toBe(clinical.id);
    expect(teamEvents(resolved)).toHaveLength(1); // only the assignment

    updateConversation(t.db, open, { status: 'resolved' }, SYSTEM);
    expect((await call('DELETE', `/api/teams/${clinical.id}`, adminCookie)).statusCode).toBe(409); // the snoozed one still holds it
    updateConversation(t.db, snoozed, { status: 'resolved' }, SYSTEM);

    const done = await call('DELETE', `/api/teams/${clinical.id}`, adminCookie);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toEqual({ ok: true });
    expect(listTeams(t.db).map((x) => x.key)).toEqual(['billing']);
    expect(t.db.prepare('SELECT COUNT(*) FROM team_members WHERE team_id = ?').pluck().get(clinical.id)).toBe(0);
    for (const id of [open, snoozed, resolved]) {
      expect(getConversation(t.db, id)!.team_id, `conversation ${id}`).toBeNull();
      // one team event for the assignment, one for the removal, written by the person who deleted the team
      expect(teamEvents(id).map((e) => e.detail)).toEqual([
        { from: null, to: 'clinical' },
        { from: 'clinical', to: null },
      ]);
      expect(teamEvents(id)[1]).toMatchObject({ actor_kind: 'staff', actor_id: admin.id });
    }
    // another team's conversations are left alone
    expect(getConversation(t.db, elsewhere)!.team_id).toBe(other.id);
    expect(teamEvents(elsewhere)).toHaveLength(1);

    // a team nobody holds, and one that is gone
    expect((await call('DELETE', `/api/teams/${other.id}`, adminCookie)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/teams/${other.id}`, adminCookie)).statusCode).toBe(404);
    expect((await call('DELETE', '/api/teams/abc', adminCookie)).statusCode).toBe(404);
  });

  it('deleting a label removes it from conversations', async () => {
    const { t, adminCookie } = await setup();
    createLabel(t.db, { key: 'recall', name: 'Recall', color: 'teal' });
    const keep = createLabel(t.db, { key: 'vip', name: 'VIP', color: 'purple' });
    const id = thread();
    addLabel(t.db, id, 'recall', SYSTEM);
    addLabel(t.db, id, 'vip', SYSTEM);
    const recall = listLabels(t.db).find((l) => l.key === 'recall')!;
    expect((await call('DELETE', `/api/labels/${recall.id}`, adminCookie)).statusCode).toBe(200);
    expect(t.db.prepare('SELECT label_id FROM conversation_labels WHERE conversation_id = ?').pluck().all(id)).toEqual([keep.id]);
    expect(getConversation(t.db, id)).not.toBeNull();
  });

  it('members must be active staff', async () => {
    const { t, admin, member, adminCookie } = await setup();
    const gone = seedAgent(t.db, { first_name: 'Dov', last_name: 'Haleck', active: false });
    const team = createTeam(t.db, { key: 'front_desk', name: 'Front desk' });
    setTeamMembers(t.db, team.id, [{ staff_id: member.id }]);
    const members = () => listTeams(t.db)[0]!.members;

    for (const list of [[{ staff_id: gone.id }], [{ staff_id: 999_999 }], [{ staff_id: admin.id }, { staff_id: gone.id }]]) {
      const res = await call('PUT', `/api/teams/${team.id}/members`, adminCookie, { members: list });
      expect(res.statusCode, JSON.stringify(list)).toBe(400);
      expect(res.json()).toMatchObject({ error: 'unknown_staff' });
      expect(members()).toEqual([{ staff_id: member.id, is_lead: false }]); // all or nothing
    }
    for (const bad of [{}, { members: 'x' }, { members: [{ staff_id: 'a' }] }, { members: [{ staff_id: 1.5 }] }, { members: [{ staff_id: admin.id, is_lead: 'yes' }] }, { members: [{ staff_id: admin.id, name: 'x' }] }]) {
      expect((await call('PUT', `/api/teams/${team.id}/members`, adminCookie, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await call('PUT', '/api/teams/999999/members', adminCookie, { members: [] })).statusCode).toBe(404);

    const ok = await call('PUT', `/api/teams/${team.id}/members`, adminCookie, { members: [{ staff_id: admin.id, is_lead: true }, { staff_id: member.id }] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true });
    expect(members()).toEqual([
      { staff_id: member.id, is_lead: false },
      { staff_id: admin.id, is_lead: true },
    ].sort((a, b) => a.staff_id - b.staff_id));
    // the list replaces the members, and may be empty
    expect((await call('PUT', `/api/teams/${team.id}/members`, adminCookie, { members: [] })).statusCode).toBe(200);
    expect(members()).toEqual([]);
  });

  it('a malformed body is answered with field names only', async () => {
    const { t, adminCookie } = await setup();
    const team = createTeam(t.db, { key: 'front_desk', name: 'Front desk' });
    const label = createLabel(t.db, { key: 'recall', name: 'Recall', color: LABEL_COLORS[0]! });
    const unknown = { 'Zelda Probe 6025550199': 'Zelda Probe 6025550199' }; // a name and a number, as a key and as a value
    const cases: [Method, string, unknown][] = [
      ['POST', '/api/teams', { key: 'ok_key', name: 'x', ...unknown }],
      ['PATCH', `/api/teams/${team.id}`, { name: 'x', ...unknown }],
      ['PUT', `/api/teams/${team.id}/members`, { members: [], ...unknown }],
      ['PUT', `/api/teams/${team.id}/members`, { members: [{ staff_id: 1, ...unknown }] }],
      ['POST', '/api/labels', { key: 'ok_key', name: 'x', color: LABEL_COLORS[0], ...unknown }],
      ['PATCH', `/api/labels/${label.id}`, { name: 'x', ...unknown }],
      ['PUT', '/api/settings/promises', { targets: DEFAULT_PROMISE_TARGETS, ...unknown }],
      ['POST', '/api/teams', { key: 'Zelda Probe 6025550199', name: 'x' }], // a bad value
      ['POST', '/api/labels', { key: 'ok_key', name: 'x', color: 'Zelda Probe 6025550199' }],
    ];
    for (const [method, url, body] of cases) {
      const res = await call(method, url, adminCookie, body);
      expect(res.statusCode, `${method} ${url}`).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_request' });
      expect(res.body, `${method} ${url}`).not.toContain('Zelda');
      expect(res.body, `${method} ${url}`).not.toContain('6025550199');
    }
    // the body names the fields that were wrong
    expect((await call('POST', '/api/teams', adminCookie, { key: 'Bad Key', name: '' })).json()).toMatchObject({ message: 'invalid: key, name' });
  });

  it('keys, names, colours and targets are validated', async () => {
    const { t, adminCookie } = await setup();
    const post = (url: string, body: unknown) => call('POST', url, adminCookie, body);

    // team keys: ^[a-z][a-z0-9_]{1,31}$
    for (const key of ['front_desk', 'ab', 'a1', 'x'.repeat(32)]) expect((await post('/api/teams', { key, name: 'Team' })).statusCode, key).toBe(200);
    for (const key of ['', 'a', 'A1', '1ab', '_ab', 'a-b', 'a b', 'ab.c', 'x'.repeat(33), 'é1']) {
      expect((await post('/api/teams', { key, name: 'Team' })).statusCode, `key "${key}"`).toBe(400);
    }
    expect((await post('/api/teams', { key: 'front_desk', name: 'Again' })).statusCode).toBe(409); // unique
    expect((await post('/api/teams', { key: 'front_desk', name: 'Again' })).json()).toMatchObject({ error: 'key_taken' });
    expect(listTeams(t.db)).toHaveLength(4);

    // team names: 1-60 characters after trimming
    expect((await post('/api/teams', { key: 'name_ok', name: '  Front desk  ' })).json<{ team: TeamRow }>().team.name).toBe('Front desk');
    expect((await post('/api/teams', { key: 'name_max', name: 'n'.repeat(60) })).statusCode).toBe(200);
    for (const name of ['', '   ', 'n'.repeat(61), 7, null, undefined]) {
      expect((await post('/api/teams', { key: 'name_bad', name })).statusCode, `name ${JSON.stringify(name)}`).toBe(400);
    }
    expect((await post('/api/teams', { key: 'extra_field', name: 'x', color: 'red' })).statusCode).toBe(400);
    expect((await post('/api/teams', { name: 'No key' })).statusCode).toBe(400);
    const team = listTeams(t.db)[0]!;
    expect((await call('PATCH', `/api/teams/${team.id}`, adminCookie, { name: 'n'.repeat(61) })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/teams/${team.id}`, adminCookie, { name: '' })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/teams/${team.id}`, adminCookie, {})).statusCode).toBe(400);
    expect((await call('PATCH', `/api/teams/${team.id}`, adminCookie, { key: 'renamed' })).statusCode).toBe(400); // keys do not change
    expect((await call('PATCH', `/api/teams/${team.id}`, adminCookie, { name: 'Renamed' })).statusCode).toBe(200);
    expect(listTeams(t.db)[0]!.name).toBe('Renamed');

    // labels: the same key rule, names 1-40, a colour from the list
    for (const color of LABEL_COLORS) expect((await post('/api/labels', { key: `l_${color}`, name: 'Label', color })).statusCode, color).toBe(200);
    for (const color of ['pink', 'Blue', '', null, 3, undefined]) {
      expect((await post('/api/labels', { key: 'bad_color', name: 'Label', color })).statusCode, `colour ${JSON.stringify(color)}`).toBe(400);
    }
    for (const key of ['', 'a', 'A1', '1ab', 'a-b', 'x'.repeat(33)]) expect((await post('/api/labels', { key, name: 'Label', color: 'red' })).statusCode, `key "${key}"`).toBe(400);
    expect((await post('/api/labels', { key: 'name_max', name: 'n'.repeat(40), color: 'red' })).statusCode).toBe(200);
    for (const name of ['', '  ', 'n'.repeat(41)]) expect((await post('/api/labels', { key: 'name_bad', name, color: 'red' })).statusCode, `name "${name}"`).toBe(400);
    expect((await post('/api/labels', { key: 'l_red', name: 'Again', color: 'red' })).statusCode).toBe(409);
    const label = listLabels(t.db)[0]!;
    expect((await call('PATCH', `/api/labels/${label.id}`, adminCookie, { color: 'pink' })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/labels/${label.id}`, adminCookie, { name: 'n'.repeat(41) })).statusCode).toBe(400);
    expect((await call('PATCH', `/api/labels/${label.id}`, adminCookie, {})).statusCode).toBe(400);
    const patched = await call('PATCH', `/api/labels/${label.id}`, adminCookie, { color: 'gray' });
    expect(patched.json<{ label: LabelRow }>().label).toMatchObject({ id: label.id, color: 'gray' });
    expect((await call('PATCH', '/api/labels/999999', adminCookie, { color: 'gray' })).statusCode).toBe(404);

    // targets: minutes 1-10080, business days 1-10, whole numbers, exactly one of the two, every target present
    const put = (targets: unknown) => call('PUT', '/api/settings/promises', adminCookie, { targets });
    const withTarget = (name: keyof PromiseTargets, value: unknown) => ({ ...DEFAULT_PROMISE_TARGETS, [name]: value });
    for (const ok of [{ minutes: 1 }, { minutes: 10_080 }, { business_days: 1 }, { business_days: 10 }]) {
      expect((await put(withTarget('next_reply', ok))).statusCode, JSON.stringify(ok)).toBe(200);
    }
    for (const bad of [
      { minutes: 0 },
      { minutes: 10_081 },
      { minutes: 1.5 },
      { minutes: '15' },
      { business_days: 0 },
      { business_days: 11 },
      { business_days: 2.5 },
      { minutes: 5, business_days: 1 },
      { hours: 2 },
      {},
      null,
      15,
    ]) {
      expect((await put(withTarget('first_reply', bad))).statusCode, JSON.stringify(bad)).toBe(400);
    }
    const { approval: _dropped, ...missing } = DEFAULT_PROMISE_TARGETS;
    expect((await put(missing)).statusCode).toBe(400);
    expect((await put({ ...DEFAULT_PROMISE_TARGETS, surprise: { minutes: 5 } })).statusCode).toBe(400);
    expect((await call('PUT', '/api/settings/promises', adminCookie, {})).statusCode).toBe(400);
    // a refused write saved nothing
    expect(getPromiseTargets(t.db)).toEqual(withTarget('next_reply', { business_days: 10 }));
    const echoed = await put(DEFAULT_PROMISE_TARGETS);
    expect(echoed.json()).toEqual({ targets: DEFAULT_PROMISE_TARGETS });
  });
});

// ───────────── two connections at once ─────────────

interface DeleteOutcome {
  errors: string[];
  deleted: { teamId: number; result: string }[];
  assigned: number[];
  refused: { teamId: number; code: string }[];
}

describe('a team delete and a new assignment at once', () => {
  it('each team is either deleted with nobody on it, or kept with its new conversation', async () => {
    const { t } = await setup();
    const rounds = 40;
    const cases = Array.from({ length: rounds }, (_, i) => {
      const team = createTeam(t.db, { key: `race_${i}`, name: `Race ${i}` });
      return { teamId: team.id, conversationId: thread() };
    });

    const gate = new Int32Array(new SharedArrayBuffer(4));
    const spawn = (mode: string) =>
      new Worker(new URL('../conversations/promises.race.worker.mjs', import.meta.url), {
        workerData: { file: t.db.name, start: gate.buffer, mode, teams: cases },
      });
    const workers = [spawn('delete'), spawn('assign')];
    const results = workers.map(
      (w) =>
        new Promise<DeleteOutcome>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (m: unknown) => {
            if (m !== 'ready') resolve(m as DeleteOutcome);
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    const [del, assign] = await Promise.all(results);
    expect([...del!.errors, ...assign!.errors]).toEqual([]);

    const tally = { deleted: 0, kept: 0 };
    for (const c of cases) {
      const result = del!.deleted.find((d) => d.teamId === c.teamId)!.result;
      const stillThere = t.db.prepare('SELECT COUNT(*) FROM teams WHERE id = ?').pluck().get(c.teamId) as number;
      const teamId = getConversation(t.db, c.conversationId)!.team_id;
      if (result === 'deleted') {
        // the delete won: the assignment found no team, and no conversation points at one
        tally.deleted += 1;
        expect(stillThere).toBe(0);
        expect(teamId).toBeNull();
        expect(assign!.refused.find((r) => r.teamId === c.teamId)?.code).toBe('unknown_team');
      } else {
        // the assignment won: the open conversation holds the team, so it stays
        tally.kept += 1;
        expect(result).toBe('in_use');
        expect(stillThere).toBe(1);
        expect(teamId).toBe(c.teamId);
        expect(assign!.assigned).toContain(c.teamId);
      }
    }
    expect(tally.deleted + tally.kept).toBe(rounds);
    expect(t.db.pragma('foreign_key_check')).toEqual([]);
  });
});
