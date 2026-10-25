import { afterEach, describe, expect, it } from 'vitest';
import type { Agent, AgentWithWa, AgentInput, CreateAgentResponse, PinIssueResult } from '../contracts.js';
import { ensureSeedPlaybooks } from '../ai/index.js';
import { getAgent } from '../db/index.js';
import { authCookie, buildTestApp, fakePins, seedAgent, type TestApp } from '../../test/helpers.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function setup(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  t = await buildTestApp(overrides);
  ensureSeedPlaybooks(t.db);
  return { t, cookie: authCookie(t.app, t.db, { role: 'admin' }) };
}

const input = (over: Partial<AgentInput> = {}): AgentInput => ({
  first_name: 'Layla',
  last_name: 'Hassan',
  email: 'layla@example.test',
  whatsapp: '+971 50 123 4567',
  categories: ['offplan', 'rental'],
  bitrix_user_id: '17',
  bayut_agent_ref: 'bayut-9',
  pf_agent_ref: null,
  active: true,
  ...over,
});

const sessionCount = (db: TestApp['db'], agentId: number) =>
  (db.prepare('SELECT COUNT(*) FROM sessions WHERE agent_id = ?').pluck().get(agentId) as number);

describe('agent routes are admin only', () => {
  const ROUTES = [
    { method: 'GET', url: '/api/agents' },
    { method: 'POST', url: '/api/agents', payload: input() },
    { method: 'PATCH', url: '/api/agents/1', payload: { first_name: 'X' } },
    { method: 'POST', url: '/api/agents/1/pin' },
    { method: 'POST', url: '/api/agents/1/whatsapp/unlink' },
  ] as const;
  for (const r of ROUTES) {
    it(`${r.method} ${r.url}: signed out 401, agent 403, nothing changed`, async () => {
      const { t } = await setup();
      const agent = seedAgent(t.db);
      const agentCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
      const base = { method: r.method, url: r.url, ...('payload' in r ? { payload: r.payload } : {}) };
      expect((await t.app.inject(base)).statusCode).toBe(401);
      expect((await t.app.inject({ ...base, headers: { cookie: agentCookie } })).statusCode).toBe(403);
      expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(1);
      expect(t.deps.pins.issued).toEqual([]);
      expect(t.deps.waSessions.calls).toEqual([]);
    });
  }
});

describe('GET /api/agents', () => {
  it('lists agents with their WhatsApp link status', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db, { first_name: 'Amal' });
    const b = seedAgent(t.db, { first_name: 'Bilal' });
    t.deps.waSessions.views.set(`agent:${a.id}`, { owner: `agent:${a.id}`, status: 'linked', qr_data_url: null, linked_number: a.whatsapp });
    const res = await t.app.inject({ url: '/api/agents', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const list = res.json<AgentWithWa[]>();
    expect(list.map((x) => x.id)).toEqual([a.id, b.id]);
    expect(list[0]!.wa.status).toBe('linked');
    expect(list[1]!.wa.status).toBe('unlinked');
    expect(res.body).not.toContain('pin_hash');
  });
});

describe('POST /api/agents', () => {
  it('creates the agent with a normalised number and issues a PIN that is not in the response', async () => {
    const { t, cookie } = await setup();
    const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: { cookie }, payload: input({ email: '' }) });
    expect(res.statusCode).toBe(200);
    const body = res.json<CreateAgentResponse>();
    expect(body.pin).toEqual({ ok: true });
    expect(body.agent).toMatchObject({
      first_name: 'Layla',
      whatsapp: '+971501234567',
      email: null,
      categories: ['offplan', 'rental'],
      bitrix_user_id: '17',
      pf_agent_ref: null,
      active: true,
    });
    expect(t.deps.pins.issued).toEqual([body.agent.id]);
    expect(Object.keys(body)).toEqual(['agent', 'pin']);
    expect(getAgent(t.db, body.agent.id)!.whatsapp).toBe('+971501234567');
  });

  it('keeps the agent and reports the PIN failure when WhatsApp is not linked', async () => {
    const pins = fakePins();
    pins.issuePin = async () => ({ ok: false, error: 'whatsapp_not_linked' });
    const { t, cookie } = await setup({ pins });
    const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: { cookie }, payload: input() });
    expect(res.statusCode).toBe(200);
    expect(res.json<CreateAgentResponse>().pin).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(1);
  });

  it('rejects an invalid number with invalid_number', async () => {
    const { t, cookie } = await setup();
    for (const whatsapp of ['12345', 'not a number', '+1 555']) {
      const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: { cookie }, payload: input({ whatsapp }) });
      expect(res.statusCode, whatsapp).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_number' });
    }
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(0);
    expect(t.deps.pins.issued).toEqual([]);
  });

  it('rejects the business number', async () => {
    const { t, cookie } = await setup();
    const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: { cookie }, payload: input({ whatsapp: '050 000 0002' }) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'business_number' });
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(0);
  });

  it('answers 409 duplicate_whatsapp however the existing number is written', async () => {
    const { t, cookie } = await setup();
    seedAgent(t.db, { whatsapp: '+971501234567' });
    const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: { cookie }, payload: input({ whatsapp: '0501234567' }) });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'duplicate_whatsapp' });
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(1);
    expect(t.deps.pins.issued).toEqual([]);
  });

  it('rejects malformed bodies', async () => {
    const { t, cookie } = await setup();
    const bad: unknown[] = [
      { ...input(), first_name: '  ' },
      { ...input(), categories: ['commercial'] },
      { ...input(), email: 'not-an-email' },
      { ...input(), active: 'yes' },
      { first_name: 'only' },
    ];
    for (const payload of bad) {
      const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: { cookie }, payload: payload as object });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_request' });
    }
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(0);
  });
});

describe('PATCH /api/agents/:id', () => {
  const patch = (cookie: string, id: number | string, payload: object) =>
    t!.app.inject({ method: 'PATCH', url: `/api/agents/${id}`, headers: { cookie }, payload });

  it('updates only the given fields', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db, { first_name: 'Amal', bitrix_user_id: '5', categories: ['rental'] });
    const res = await patch(cookie, a.id, { last_name: 'Nasser', categories: ['offplan', 'offplan'], bitrix_user_id: null });
    expect(res.statusCode).toBe(200);
    expect(res.json<Agent>()).toMatchObject({ id: a.id, first_name: 'Amal', last_name: 'Nasser', categories: ['offplan'], bitrix_user_id: null, whatsapp: a.whatsapp, active: true });
    expect(t.deps.waSessions.calls).toEqual([]);
  });

  it('404 for an unknown or malformed id', async () => {
    const { cookie } = await setup();
    expect((await patch(cookie, 999, { first_name: 'X' })).statusCode).toBe(404);
    expect((await patch(cookie, 'abc', { first_name: 'X' })).statusCode).toBe(404);
  });

  it('validates a new number and refuses another agent\'s', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    const b = seedAgent(t.db, { whatsapp: '+971501111111' });
    expect((await patch(cookie, a.id, { whatsapp: '123' })).json()).toMatchObject({ error: 'invalid_number' });
    const dup = await patch(cookie, a.id, { whatsapp: '050 111 1111' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'duplicate_whatsapp' });
    // Saving an agent with their own number is not a duplicate.
    const same = await patch(cookie, b.id, { whatsapp: '+971501111111', first_name: 'Bee' });
    expect(same.statusCode).toBe(200);
    expect(t.deps.waSessions.calls).toEqual([]);
  });

  it('deactivating deletes that agent\'s sessions and unlinks their WhatsApp, leaving others alone', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    const b = seedAgent(t.db);
    authCookie(t.app, t.db, { role: 'agent', agent_id: a.id });
    const aCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: a.id });
    const bCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: b.id });
    expect(sessionCount(t.db, a.id)).toBe(2);

    const res = await patch(cookie, a.id, { active: false });
    expect(res.statusCode).toBe(200);
    expect(res.json<Agent>().active).toBe(false);
    expect(sessionCount(t.db, a.id)).toBe(0);
    expect(sessionCount(t.db, b.id)).toBe(1);
    expect(t.db.prepare(`SELECT COUNT(*) FROM sessions WHERE role = 'admin'`).pluck().get()).toBe(1);
    expect(t.deps.waSessions.calls).toEqual([{ op: 'unlink', owner: `agent:${a.id}` }]);

    // Reactivating does not bring the old cookie back.
    await patch(cookie, a.id, { active: true });
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: aCookie } })).statusCode).toBe(401);
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: bCookie } })).statusCode).toBe(200);
  });

  it('changing the WhatsApp number unlinks the agent\'s session; other edits do not', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    await patch(cookie, a.id, { first_name: 'Same' });
    expect(t.deps.waSessions.calls).toEqual([]);
    const res = await patch(cookie, a.id, { whatsapp: '050 222 3333' });
    expect(res.json<Agent>().whatsapp).toBe('+971502223333');
    expect(t.deps.waSessions.calls).toEqual([{ op: 'unlink', owner: `agent:${a.id}` }]);
  });
});

describe('POST /api/agents/:id/pin', () => {
  it('issues a new PIN and relays the result', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    const res = await t.app.inject({ method: 'POST', url: `/api/agents/${a.id}/pin`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json<PinIssueResult>()).toEqual({ ok: true });
    expect(t.deps.pins.issued).toEqual([a.id]);
  });

  it('relays a failure and 404s an unknown agent', async () => {
    const pins = fakePins();
    pins.issuePin = async () => ({ ok: false, error: 'whatsapp_not_linked' });
    const { t, cookie } = await setup({ pins });
    const a = seedAgent(t.db);
    const res = await t.app.inject({ method: 'POST', url: `/api/agents/${a.id}/pin`, headers: { cookie } });
    expect(res.json()).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    expect((await t.app.inject({ method: 'POST', url: '/api/agents/999/pin', headers: { cookie } })).statusCode).toBe(404);
  });
});

describe('POST /api/agents/:id/whatsapp/unlink', () => {
  it('unlinks that agent\'s session', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    const res = await t.app.inject({ method: 'POST', url: `/api/agents/${a.id}/whatsapp/unlink`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ owner: `agent:${a.id}`, status: 'unlinked' });
    expect(t.deps.waSessions.calls).toEqual([{ op: 'unlink', owner: `agent:${a.id}` }]);
  });

  it('404 for an unknown agent, no unlink', async () => {
    const { t, cookie } = await setup();
    expect((await t.app.inject({ method: 'POST', url: '/api/agents/999/whatsapp/unlink', headers: { cookie } })).statusCode).toBe(404);
    expect(t.deps.waSessions.calls).toEqual([]);
  });
});
