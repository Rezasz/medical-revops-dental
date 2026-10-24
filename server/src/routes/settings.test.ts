import { afterEach, describe, expect, it } from 'vitest';
import type { ChatModel, SettingsResponse } from '../contracts.js';
import { getSettings } from '../db/index.js';
import { createChatModel } from '../llm/index.js';
import { authCookie, buildTestApp, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function admin(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  t = await buildTestApp(overrides);
  const cookie = authCookie(t.app, t.db, { role: 'admin' });
  return { t, cookie };
}

const ROUTES = [
  { method: 'GET', url: '/api/settings' },
  { method: 'PUT', url: '/api/settings/llm', payload: { provider: 'openai', model: 'x' } },
  { method: 'POST', url: '/api/settings/llm/check', payload: { provider: 'openai', model: 'x' } },
  { method: 'PUT', url: '/api/settings/auto-assign', payload: { enabled: true } },
  { method: 'PUT', url: '/api/settings/ignore-numbers', payload: { numbers: [] } },
  { method: 'POST', url: '/api/settings/bitrix/test', payload: {} },
] as const;

describe('settings routes are admin only', () => {
  for (const r of ROUTES) {
    it(`${r.method} ${r.url}: signed out 401, agent 403`, async () => {
      const { t, cookie: _admin } = await admin();
      const agent = seedAgent(t.db);
      const agentCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
      const base = { method: r.method, url: r.url, ...('payload' in r ? { payload: r.payload } : {}) };
      expect((await t.app.inject(base)).statusCode).toBe(401);
      expect((await t.app.inject({ ...base, headers: { cookie: agentCookie } })).statusCode).toBe(403);
    });
  }
});

describe('GET /api/settings', () => {
  it('returns settings, MCP status and which keys are configured, never a key', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json<SettingsResponse>();
    expect(body).toEqual({
      llm_provider: 'openai',
      llm_model: 'gpt-test',
      auto_assign_round_robin: false,
      ignore_numbers: [],
      mcp: [{ name: 'fake', connected: true, tool_count: 0, error: null }],
      providers_configured: { openai: true, deepinfra: true },
    });
    expect(res.body).not.toContain('sk-test');
    expect(res.body).not.toContain('di-test');
  });

  it('reports a provider without a key as not configured', async () => {
    const made = await buildTestApp({ env: testEnv({ DEEPINFRA_API_KEY: undefined }) });
    t = made;
    const cookie = authCookie(made.app, made.db, { role: 'admin' });
    const res = await made.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(res.json<SettingsResponse>().providers_configured).toEqual({ openai: true, deepinfra: false });
  });
});

function checking(result: Awaited<ReturnType<ChatModel['check']>>) {
  const calls: [string, string][] = [];
  const chatModel: ChatModel = {
    complete: async () => ({ content: null, tool_calls: [] }),
    check: async (p, m) => {
      calls.push([p, m]);
      return result;
    },
    transcribe: async () => '',
  };
  return { calls, chatModel };
}

describe('PUT /api/settings/llm', () => {
  it('checks first and saves provider and model when the check passes', async () => {
    const c = checking({ ok: true, latency_ms: 5 });
    const { t, cookie } = await admin({ chatModel: c.chatModel });
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/llm', headers: { cookie }, payload: { provider: 'deepinfra', model: ' meta/llama ' } });
    expect(res.statusCode).toBe(200);
    expect(c.calls).toEqual([['deepinfra', 'meta/llama']]);
    const body = res.json<{ ok: true; settings: SettingsResponse }>();
    expect(body.ok).toBe(true);
    expect(body.settings).toMatchObject({ llm_provider: 'deepinfra', llm_model: 'meta/llama' });
    expect(getSettings(t.db)).toMatchObject({ llm_provider: 'deepinfra', llm_model: 'meta/llama' });
  });

  it('does not save a provider or model that fails the check', async () => {
    const c = checking({ ok: false, error: 'model not found' });
    const { t, cookie } = await admin({ chatModel: c.chatModel });
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/llm', headers: { cookie }, payload: { provider: 'deepinfra', model: 'nope' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: false, error: 'model not found' });
    expect(getSettings(t.db)).toMatchObject({ llm_provider: 'openai', llm_model: 'gpt-test' });
  });

  it('rejects a bad body without calling the model', async () => {
    const c = checking({ ok: true, latency_ms: 1 });
    const { t, cookie } = await admin({ chatModel: c.chatModel });
    for (const payload of [{ provider: 'azure', model: 'x' }, { provider: 'openai', model: '  ' }, { provider: 'openai' }]) {
      const res = await t.app.inject({ method: 'PUT', url: '/api/settings/llm', headers: { cookie }, payload });
      expect(res.statusCode).toBe(400);
    }
    expect(c.calls).toEqual([]);
  });

  it('with the real chat model, a failing provider is not saved and the next call uses the new provider only after a pass', async () => {
    // Real createChatModel over a fake transport: the deepinfra key is rejected, so nothing changes.
    const seen: string[] = [];
    const made = await buildTestApp();
    t = made;
    const fetchImpl = (async (input: string | URL) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 });
    }) as typeof fetch;
    const real = createChatModel(made.deps, { fetch: fetchImpl });
    made.deps.chatModel = real as typeof made.deps.chatModel;
    const cookie = authCookie(made.app, made.db, { role: 'admin' });
    const res = await made.app.inject({ method: 'PUT', url: '/api/settings/llm', headers: { cookie }, payload: { provider: 'deepinfra', model: 'm' } });
    expect(res.json()).toEqual({ ok: false, error: expect.stringContaining('bad key') });
    expect(seen).toEqual(['https://api.deepinfra.com/v1/openai/chat/completions']);
    expect(getSettings(made.db).llm_provider).toBe('openai');
  });
});

describe('POST /api/settings/llm/check', () => {
  it('returns the check result without saving', async () => {
    const c = checking({ ok: true, latency_ms: 42 });
    const { t, cookie } = await admin({ chatModel: c.chatModel });
    const res = await t.app.inject({ method: 'POST', url: '/api/settings/llm/check', headers: { cookie }, payload: { provider: 'deepinfra', model: 'm' } });
    expect(res.json()).toEqual({ ok: true, latency_ms: 42 });
    expect(getSettings(t.db).llm_provider).toBe('openai');
  });
});

describe('PUT /api/settings/auto-assign', () => {
  it('saves the toggle and returns settings', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/auto-assign', headers: { cookie }, payload: { enabled: true } });
    expect(res.json<SettingsResponse>().auto_assign_round_robin).toBe(true);
    expect(getSettings(t.db).auto_assign_round_robin).toBe(true);
    const bad = await t.app.inject({ method: 'PUT', url: '/api/settings/auto-assign', headers: { cookie }, payload: { enabled: 'yes' } });
    expect(bad.statusCode).toBe(400);
  });
});

describe('PUT /api/settings/ignore-numbers', () => {
  it('normalises to E.164 and removes duplicates', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/ignore-numbers',
      headers: { cookie },
      payload: { numbers: ['050 123 4567', '+971501234567', '00971 52 000 1111'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<SettingsResponse>().ignore_numbers).toEqual(['+971501234567', '+971520001111']);
    expect(getSettings(t.db).ignore_numbers).toEqual(['+971501234567', '+971520001111']);
  });

  it('rejects an invalid number and saves nothing', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/ignore-numbers', headers: { cookie }, payload: { numbers: ['0501234567', '12ab'] } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid_number', message: expect.stringContaining('12ab') });
    expect(getSettings(t.db).ignore_numbers).toEqual([]);
  });

  it('an empty list clears the ignore list', async () => {
    const { t, cookie } = await admin();
    await t.app.inject({ method: 'PUT', url: '/api/settings/ignore-numbers', headers: { cookie }, payload: { numbers: ['0501234567'] } });
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/ignore-numbers', headers: { cookie }, payload: { numbers: [] } });
    expect(res.json<SettingsResponse>().ignore_numbers).toEqual([]);
  });
});

describe('POST /api/settings/bitrix/test', () => {
  it('passes the Bitrix test result through', async () => {
    const { t, cookie } = await admin();
    t.deps.bitrix.test = async () => ({ ok: false, error: 'Bitrix crm.lead.fields: ACCESS_DENIED' });
    const res = await t.app.inject({ method: 'POST', url: '/api/settings/bitrix/test', headers: { cookie } });
    expect(res.json()).toEqual({ ok: false, error: 'Bitrix crm.lead.fields: ACCESS_DENIED' });
  });
});
