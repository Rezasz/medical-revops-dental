import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { openPatientConversation, recordInbound, recordOutbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_VOICE_SETTINGS, getVoiceSettings } from './coverage.js';

// FD-64's calls API. Invented staff and numbers; the calls are written straight into the record.
const NOW = zonedInstant('2026-11-10', '10:00', PRACTICE_TIME_ZONE).getTime();
let clockMs = NOW;
const DAY_MS = 24 * 3_600_000;

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  setClockForTests(null);
});

interface Setup {
  t: TestApp;
  owner: string;
  admin: string;
  member: string;
}

async function setup(): Promise<Setup> {
  clockMs = NOW;
  setClockForTests(() => clockMs);
  const t = await buildTestApp();
  cleanups.push(() => t.cleanup());
  createTeam(t.db, { key: 'front_office', name: 'Front office' });
  createTeam(t.db, { key: 'billing', name: 'Billing' });
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    // Sessions last a day, so a test can move the clock hours ahead.
    owner: authCookie(t.app, t.db, { kind: 'owner' }, DAY_MS),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }, DAY_MS),
    member: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }, DAY_MS),
  };
}

function req(t: TestApp, method: 'GET' | 'PUT', url: string, cookie: string | null, payload?: unknown): Promise<LightMyRequestResponse> {
  const opts: InjectOptions = { method, url, headers: cookie ? { cookie } : {} };
  if (payload !== undefined) opts.payload = payload as InjectOptions['payload'];
  return t.app.inject(opts);
}

let seq = 0;
/** An ended call on its own thread, with a caller turn and an agent turn. */
function call(t: TestApp, o: { day?: string; time?: string; handled_by?: string | null; outcome?: string; patient_id?: string | null; team?: string | null; via?: string | null } = {}): number {
  seq += 1;
  const phone = `+148055501${String(seq).padStart(2, '0')}`;
  const conv = openPatientConversation(t.db, { channel: 'voice', address: phone, patient_id: o.patient_id ?? null }, { kind: 'system' }).conversation;
  const floor = t.db.prepare('SELECT COALESCE(MAX(id), 0) FROM conversation_messages').pluck().get() as number;
  recordInbound(t.db, { channel: 'voice', address: phone, body: 'Hi, I would like to book a cleaning.', provider_message_id: `turn_in_${seq}`, kind: 'call_turn' });
  const out = recordOutbound(t.db, conv.id, { body: 'Sure, I can help with that.', author: { kind: 'assistant' }, delivery: 'sent', provider_message_id: `turn_out_${seq}`, kind: 'call_turn' });
  const at = zonedInstant(o.day ?? '2026-11-10', o.time ?? '09:00', PRACTICE_TIME_ZONE).toISOString();
  return Number(
    t.db
      .prepare(
        `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, outcome, patient_id, handoff_team, handoff_via,
                            message_floor, message_ceiling, event_floor, turn_floor, facts, started_at, ended_at, duration_s, created_at, updated_at)
         VALUES (?, ?, 'inbound', 'ended', 'agent', ?, ?, ?, ?, ?, ?, ?, 0, 0, '{"identity":"unverified"}', ?, ?, 20, ?, ?)`,
      )
      .run(`call_route_${seq}`, conv.id, o.handled_by === undefined ? 'agent' : o.handled_by, o.outcome ?? 'answered', o.patient_id ?? null, o.team ?? null, o.via ?? null, floor, out.id, at, at, at, at).lastInsertRowid,
  );
}

const views = (t: TestApp, action: string): { actor_kind: string; target_id: string | null; detail: string | null }[] =>
  t.db.prepare('SELECT actor_kind, target_id, detail FROM audit_log WHERE action = ? ORDER BY id').all(action) as { actor_kind: string; target_id: string | null; detail: string | null }[];

describe('the calls API', () => {
  it('calls and transcripts need a signed-in user; voice settings are admin to change and audited by key', async () => {
    const s = await setup();
    const id = call(s.t);
    for (const url of ['/api/calls', `/api/calls/${id}`, '/api/voice/settings']) expect((await req(s.t, 'GET', url, null)).statusCode).toBe(401);
    for (const cookie of [s.owner, s.admin, s.member]) {
      expect((await req(s.t, 'GET', '/api/calls', cookie)).statusCode).toBe(200);
      const one = await req(s.t, 'GET', `/api/calls/${id}`, cookie);
      expect(one.statusCode).toBe(200);
      expect(one.json().call.transcript.map((x: { speaker: string; text: string; at_ms: number }) => [x.speaker, x.text, x.at_ms])).toEqual([
        ['caller', 'Hi, I would like to book a cleaning.', 0],
        // speechMs: 8 words at 400 ms, then the 700-ms gap.
        ['agent', 'Sure, I can help with that.', 3900],
      ]);
    }
    expect((await req(s.t, 'GET', '/api/calls/999', s.member)).statusCode).toBe(404);
    const got = await req(s.t, 'GET', '/api/voice/settings', s.member);
    expect(got.json()).toEqual({ settings: DEFAULT_VOICE_SETTINGS, ready: { channel: false, llm: true }, answering_now: false });

    const next = { coverage: 'always', greeting: "Hi, you've reached the practice. I'm its virtual assistant." };
    expect((await req(s.t, 'PUT', '/api/voice/settings', s.member, next)).statusCode).toBe(403);
    expect((await req(s.t, 'PUT', '/api/voice/settings', s.admin, { ...next, greeting: 'Hi, this is the practice.' })).json()).toMatchObject({ error: 'greeting_disclosure' });
    expect((await req(s.t, 'PUT', '/api/voice/settings', s.admin, { ...next, greeting: 'Our virtual assistant guarantees a cleaning costs $40.' })).json()).toMatchObject({ error: 'greeting_unsafe' });
    expect((await req(s.t, 'PUT', '/api/voice/settings', s.admin, { ...next, extra: 1 })).statusCode).toBe(400);
    expect(views(s.t, 'settings.change')).toEqual([]);
    const put = await req(s.t, 'PUT', '/api/voice/settings', s.admin, next);
    expect(put.statusCode).toBe(200);
    expect(put.json().settings).toEqual(next);
    expect(getVoiceSettings(s.t.db)).toEqual(next);
    // Saved again unchanged: no second audit.
    await req(s.t, 'PUT', '/api/voice/settings', s.admin, next);
    expect(views(s.t, 'settings.change').map((v) => JSON.parse(v.detail ?? '{}'))).toEqual([{ key: 'voice_agent' }]);
  });

  it('opening a call is audited once per 10 minutes', async () => {
    const s = await setup();
    const id = call(s.t);
    await req(s.t, 'GET', `/api/calls/${id}`, s.member);
    await req(s.t, 'GET', `/api/calls/${id}`, s.member);
    await req(s.t, 'GET', `/api/calls/${id}`, s.owner);
    expect(views(s.t, 'call.view').map((v) => [v.actor_kind, v.target_id])).toEqual([
      ['staff', String(id)],
      ['break_glass', String(id)],
    ]);
    clockMs += 10 * 60_000 + 1;
    await req(s.t, 'GET', `/api/calls/${id}`, s.member);
    expect(views(s.t, 'call.view')).toHaveLength(3);
    // List polling is not audited.
    await req(s.t, 'GET', '/api/calls', s.member);
    expect(views(s.t, 'call.view')).toHaveLength(3);
    expect(views(s.t, 'patient.view')).toEqual([]);
  });

  it('filters, the day and the patient narrow the list', async () => {
    const s = await setup();
    const agent = call(s.t, { handled_by: 'agent', outcome: 'booked' });
    const staff = call(s.t, { handled_by: 'staff', outcome: 'answered' });
    const handed = call(s.t, { handled_by: 'agent', outcome: 'handed_off', team: 'billing', via: 'card:money' });
    const yesterday = call(s.t, { day: '2026-11-09', handled_by: 'agent', outcome: 'answered' });
    addCrmPatient(s.t.db, { id: 'pat_route_1', phone: '+16025550112' });
    const mine = call(s.t, { patient_id: 'pat_route_1', outcome: 'answered' });
    const ids = async (q: string): Promise<number[]> => ((await req(s.t, 'GET', `/api/calls${q}`, s.member)).json().calls as { id: number }[]).map((c) => c.id);
    expect(await ids('')).toEqual([mine, yesterday, handed, staff, agent]);
    expect(await ids('?filter=agent')).toEqual([mine, yesterday, handed, agent]);
    expect(await ids('?filter=staff')).toEqual([staff]);
    expect(await ids('?filter=handed_off')).toEqual([handed]);
    expect(await ids('?day=2026-11-09')).toEqual([yesterday]);
    expect(await ids('?patient_id=pat_route_1')).toEqual([mine]);
    expect(views(s.t, 'patient.view').map((v) => [v.target_id, JSON.parse(v.detail ?? '{}')])).toEqual([['pat_route_1', { section: 'calls' }]]);
    const page = (await req(s.t, 'GET', '/api/calls?limit=2', s.member)).json();
    expect(page.calls.map((c: { id: number }) => c.id)).toEqual([mine, yesterday]);
    expect(await ids(`?limit=2&before=${page.next_before}`)).toEqual([handed, staff]);
    const list = (await req(s.t, 'GET', '/api/calls?filter=handed_off', s.member)).json();
    expect(list.calls[0]).toMatchObject({ handoff_team: 'Billing', summary: 'Handed off to Billing: Money · Caller ID match' });
    expect(list.stats).toMatchObject({ from: '2026-11-10', to: '2026-11-10', calls: 4 });
    for (const bad of ['?limit=0', '?limit=101', '?filter=nope', '?day=11/10', '?before=x', '?other=1']) expect((await req(s.t, 'GET', `/api/calls${bad}`, s.member)).statusCode, bad).toBe(400);
  });
  // FD-64's minor 5: a list for a patient the mirror does not know is 404, as every other patient section is, and writes no audit row.
  it("a patient's calls for a patient who does not exist are 404 and write no audit row", async () => {
    const s = await setup();
    addCrmPatient(s.t.db, { id: 'pat_route_known', phone: '+16025550111' });
    const mine = call(s.t, { patient_id: 'pat_route_known' });
    const ghost = await req(s.t, 'GET', '/api/calls?patient_id=pat_route_nobody', s.member);
    expect([ghost.statusCode, ghost.json()]).toEqual([404, { error: 'not_found' }]);
    expect(views(s.t, 'patient.view')).toEqual([]);
    // A known patient is listed and audited once, as before.
    const known = await req(s.t, 'GET', '/api/calls?patient_id=pat_route_known', s.member);
    expect((known.json().calls as { id: number }[]).map((c) => c.id)).toEqual([mine]);
    expect(views(s.t, 'patient.view').map((v) => [v.target_id, JSON.parse(v.detail ?? '{}')])).toEqual([['pat_route_known', { section: 'calls' }]]);
  });
  // FD-65 decision 12: the pill is green when the agent would answer now. Only the server knows the hours and the line.
  it('the voice settings say whether the agent would answer a call now, by coverage and hours', async () => {
    const s = await setup();
    const answering = async (cookie = s.member): Promise<boolean> => (await req(s.t, 'GET', '/api/voice/settings', cookie)).json().answering_now as boolean;
    const save = async (coverage: string): Promise<unknown> =>
      (await req(s.t, 'PUT', '/api/voice/settings', s.admin, { coverage, greeting: getVoiceSettings(s.t.db).greeting })).json();
    const line = s.t.deps.channels;
    const withLine = (): void => {
      s.t.deps.channels = { ...line, voiceControl: () => ({}) as unknown as NonNullable<ReturnType<NonNullable<typeof line.voiceControl>>> };
    };
    // Open (Tuesday 10:00) and closed (20:00), with a voice line: only the modes that cover the hour answer. A busy desk
    // is known only during a call, so the overflow modes read "no" while the practice is open.
    withLine();
    const open = NOW;
    const closed = zonedInstant('2026-11-10', '20:00', PRACTICE_TIME_ZONE).getTime();
    const table: [string, number, boolean][] = [
      ['off', open, false],
      ['off', closed, false],
      ['after_hours', open, false],
      ['after_hours', closed, true],
      ['overflow', open, false],
      ['overflow', closed, false],
      ['after_hours_overflow', open, false],
      ['after_hours_overflow', closed, true],
      ['always', open, true],
      ['always', closed, true],
    ];
    const seen: [string, number, boolean][] = [];
    for (const [coverage, at] of table) {
      clockMs = at;
      const put = (await save(coverage)) as { answering_now: boolean };
      // The PUT's answer and the GET agree.
      expect(put.answering_now).toBe(await answering());
      seen.push([coverage, at, put.answering_now]);
    }
    expect(seen).toEqual(table);

    // The mode alone is not enough: no voice line, or no model, and the agent would not answer.
    clockMs = open;
    await save('always');
    expect(await answering()).toBe(true);
    s.t.deps.channels = line;
    expect(await answering()).toBe(false);
    withLine();
    s.t.deps.env = { ...s.t.deps.env, OPENAI_API_KEY: undefined, DEEPINFRA_API_KEY: undefined };
    expect((await req(s.t, 'GET', '/api/voice/settings', s.member)).json()).toMatchObject({ ready: { channel: true, llm: false }, answering_now: false });
  });
});
