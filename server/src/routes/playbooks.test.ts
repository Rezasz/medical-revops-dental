import { afterEach, describe, expect, it } from 'vitest';
import type { AiEngine, ApiError, Category, LeadType, Playbook, TestChatRequest, TestChatResponse } from '../contracts.js';
import { SEED_PLAYBOOKS, createAiEngine, ensureSeedPlaybooks } from '../ai/index.js';
import { getPlaybook } from '../db/index.js';
import { authCookie, buildTestApp, fakeChatModel, seedAgent, type TestApp } from '../../test/helpers.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function admin(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  t = await buildTestApp(overrides);
  ensureSeedPlaybooks(t.db);
  return { t, cookie: authCookie(t.app, t.db, { role: 'admin' }) };
}

const valid = { ...SEED_PLAYBOOKS.rental };
const testReq: TestChatRequest = { transcript: [{ role: 'lead', text: 'hi' }] };

const ROUTES = [
  { method: 'GET', url: '/api/playbooks' },
  { method: 'POST', url: '/api/playbooks', payload: { label: 'Commercial', when_to_use: 'Offices.' } },
  { method: 'PUT', url: '/api/playbooks/rental', payload: valid },
  { method: 'POST', url: '/api/playbooks/rental/test', payload: testReq },
] as const;

describe('playbook routes are admin only', () => {
  for (const r of ROUTES) {
    it(`${r.method} ${r.url}: signed out 401, agent 403`, async () => {
      const { t } = await admin();
      const agent = seedAgent(t.db);
      const agentCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
      const base = { method: r.method, url: r.url, ...('payload' in r ? { payload: r.payload } : {}) };
      expect((await t.app.inject(base)).statusCode).toBe(401);
      expect((await t.app.inject({ ...base, headers: { cookie: agentCookie } })).statusCode).toBe(403);
    });
  }
});

describe('GET /api/playbooks', () => {
  it('lists the three playbooks in their order', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'GET', url: '/api/playbooks', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json<Playbook[]>().map((p) => p.category)).toEqual(['offplan', 'secondary', 'rental']);
  });
});

describe('POST /api/playbooks', () => {
  const create = (t: TestApp, cookie: string, payload: object) => t.app.inject({ method: 'POST', url: '/api/playbooks', headers: { cookie }, payload });

  it('adds a lead type with a starter playbook', async () => {
    const { t, cookie } = await admin();
    const res = await create(t, cookie, { label: '  Holiday homes ', when_to_use: 'Short stays for visitors.' });
    expect(res.statusCode).toBe(201);
    expect(res.json<Playbook>()).toMatchObject({ category: 'holiday_homes', label: 'Holiday homes', active: true, built_in: false });
    expect(getPlaybook(t.db, 'holiday_homes')!.when_to_use).toBe('Short stays for visitors.');
  });

  it('409s a name already used', async () => {
    const { t, cookie } = await admin();
    const res = await create(t, cookie, { label: 'Off-Plan', when_to_use: 'x' });
    expect(res.statusCode).toBe(409);
    expect(res.json<ApiError>().error).toBe('name_taken');
  });

  for (const [what, payload] of [
    ['an empty name', { label: ' ', when_to_use: 'x' }],
    ['a name over 40 characters', { label: 'x'.repeat(41), when_to_use: 'x' }],
    ['no when-to-use line', { label: 'Commercial' }],
  ] as const) {
    it(`rejects ${what} with 400`, async () => {
      const { t, cookie } = await admin();
      expect((await create(t, cookie, payload)).statusCode).toBe(400);
      expect((await t.app.inject({ method: 'GET', url: '/api/playbooks', headers: { cookie } })).json<Playbook[]>()).toHaveLength(3);
    });
  }
});

describe('GET /api/categories', () => {
  it('gives any signed-in user the names, retired types included; signed out 401', async () => {
    const { t, cookie } = await admin();
    await t.app.inject({ method: 'POST', url: '/api/playbooks', headers: { cookie }, payload: { label: 'Commercial', when_to_use: 'Offices.' } });
    await t.app.inject({ method: 'PUT', url: '/api/playbooks/commercial', headers: { cookie }, payload: { ...valid, label: 'Commercial', active: false } });
    const agent = seedAgent(t.db);
    const agentCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
    const res = await t.app.inject({ url: '/api/categories', headers: { cookie: agentCookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json<LeadType[]>()).toEqual([
      { category: 'offplan', label: 'Off-plan', active: true, built_in: true },
      { category: 'secondary', label: 'Secondary', active: true, built_in: true },
      { category: 'rental', label: 'Rental', active: true, built_in: true },
      { category: 'commercial', label: 'Commercial', active: false, built_in: false },
    ]);
    expect((await t.app.inject({ url: '/api/categories' })).statusCode).toBe(401);
  });
});

describe('PUT /api/playbooks/:category', () => {
  it('saves and returns the playbook', async () => {
    const { t, cookie } = await admin();
    const body = { ...valid, system_prompt: '  Edited prompt  ', fields: [{ key: 'area', label: 'Area', required: true }] };
    const res = await t.app.inject({ method: 'PUT', url: '/api/playbooks/rental', headers: { cookie }, payload: body });
    expect(res.statusCode).toBe(200);
    const saved = res.json<Playbook>();
    expect(saved.category).toBe('rental');
    expect(saved.system_prompt).toBe('Edited prompt');
    expect(getPlaybook(t.db, 'rental')!.fields).toEqual([{ key: 'area', label: 'Area', required: true }]);
  });

  const bad: [string, unknown][] = [
    ['a non snake_case key', { ...valid, fields: [{ key: 'Move In', label: 'x', required: true }] }],
    ['an empty key', { ...valid, fields: [{ key: '', label: 'x', required: true }] }],
    ['duplicate keys', { ...valid, fields: [{ key: 'a', label: 'x', required: true }, { key: 'a', label: 'y', required: false }] }],
    ['an empty label', { ...valid, fields: [{ key: 'a', label: ' ', required: true }] }],
    ['a non-boolean required', { ...valid, fields: [{ key: 'a', label: 'x', required: 'yes' }] }],
    ['an empty system prompt', { ...valid, system_prompt: '   ' }],
    ['an empty opening message', { ...valid, opening_message: '' }],
    ['a missing agent template', { ...valid, agent_message_template: undefined }],
  ];
  for (const [what, payload] of bad) {
    it(`rejects ${what} with 400 and changes nothing`, async () => {
      const { t, cookie } = await admin();
      const before = getPlaybook(t.db, 'rental');
      const res = await t.app.inject({ method: 'PUT', url: '/api/playbooks/rental', headers: { cookie }, payload: payload as object });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_request' });
      expect(getPlaybook(t.db, 'rental')).toEqual(before);
    });
  }

  it('renames a type; a built-in one cannot be retired', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'PUT', url: '/api/playbooks/rental', headers: { cookie }, payload: { ...valid, label: 'Lettings', active: false } });
    expect(res.json<Playbook>()).toMatchObject({ label: 'Lettings', active: true });
  });

  it('409s renaming a type to another type\'s name', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'PUT', url: '/api/playbooks/rental', headers: { cookie }, payload: { ...valid, label: 'secondary' } });
    expect(res.statusCode).toBe(409);
    expect(getPlaybook(t.db, 'rental')!.label).toBe('Rental');
  });

  it('404s an unknown category', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'PUT', url: '/api/playbooks/villas', headers: { cookie }, payload: valid });
    expect(res.statusCode).toBe(404);
  });
});

describe('POST /api/playbooks/:category/test', () => {
  it('calls deps.ai.testChat with the category and validated body', async () => {
    const calls: { category: Category; req: TestChatRequest }[] = [];
    const out: TestChatResponse = { transcript: [], tool_calls: [], collected: {}, qualified: false, error: null };
    const ai: AiEngine = {
      onLeadMessages: async () => {},
      async testChat(category, req) {
        calls.push({ category, req });
        return out;
      },
    };
    const { t, cookie } = await admin({ ai });
    const payload = { transcript: [{ role: 'lead', text: 'hi' }], collected: { area: 'JVC' }, playbook: valid };
    const res = await t.app.inject({ method: 'POST', url: '/api/playbooks/offplan/test', headers: { cookie }, payload });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(out);
    expect(calls).toEqual([{ category: 'offplan', req: payload }]);
  });

  it('runs the real engine end to end without touching the lead tables', async () => {
    let holder: TestApp['deps'] | undefined;
    const ai: AiEngine = {
      onLeadMessages: async () => {},
      testChat: (c, r) => createAiEngine(holder!).testChat(c, r),
    };
    const { t, cookie } = await admin({ ai, chatModel: fakeChatModel(() => ({ content: 'Which area?', tool_calls: [] })) });
    holder = t.deps;
    const res = await t.app.inject({ method: 'POST', url: '/api/playbooks/rental/test', headers: { cookie }, payload: testReq });
    expect(res.statusCode).toBe(200);
    expect(res.json<TestChatResponse>().transcript.at(-1)).toEqual({ role: 'ai', text: 'Which area?' });
  });

  const bad: [string, unknown][] = [
    ['an empty transcript', { transcript: [] }],
    ['a transcript ending with the AI', { transcript: [{ role: 'lead', text: 'a' }, { role: 'ai', text: 'b' }] }],
    ['an unknown role', { transcript: [{ role: 'admin', text: 'a' }] }],
    ['an invalid playbook', { transcript: [{ role: 'lead', text: 'a' }], playbook: { ...valid, fields: [{ key: 'A B', label: 'x', required: true }] } }],
  ];
  for (const [what, payload] of bad) {
    it(`rejects ${what} with 400`, async () => {
      const { t, cookie } = await admin();
      const res = await t.app.inject({ method: 'POST', url: '/api/playbooks/rental/test', headers: { cookie }, payload: payload as object });
      expect(res.statusCode).toBe(400);
    });
  }
});
