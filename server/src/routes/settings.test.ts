import { afterEach, describe, expect, it } from 'vitest';
import type { SettingsResponse } from '../contracts.js';
import { getSettings } from '../db/index.js';
import { authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';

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
  { method: 'PUT', url: '/api/settings/ignore-numbers', payload: { numbers: [] } },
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
  it('returns settings and connector status by role, and nothing of the models', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json<SettingsResponse>();
    // FD-54's roles get rows of their own; this test is about the pms row.
    expect({ ...body, connectors: body.connectors.filter((c) => c.role === 'pms') }).toEqual({
      ignore_numbers: [],
      connectors: [
        { role: 'pms', label: 'Practice management', integration_id: null, name: null, state: 'missing', last_tested_at: null, last_error_class: null, last_test_summary: null },
      ],
    });
  });

  it('the old model routes are gone (FD-83: the Integrations screen has the keys and the models)', async () => {
    const { t, cookie } = await admin();
    for (const [method, url] of [['PUT', '/api/settings/llm'], ['POST', '/api/settings/llm/check']] as const) {
      const res = await t.app.inject({ method, url, headers: { cookie }, payload: { provider: 'openai', model: 'gpt-x' } });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    expect(t.deps.chatModel.requests).toEqual([]);
  });
});

describe('PUT /api/settings/ignore-numbers', () => {
  it('normalises to E.164 and removes duplicates', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/ignore-numbers',
      headers: { cookie },
      payload: { numbers: ['(602) 555-0142', '+16025550142', '001 480 555 0111'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<SettingsResponse>().ignore_numbers).toEqual(['+16025550142', '+14805550111']);
    expect(getSettings(t.db).ignore_numbers).toEqual(['+16025550142', '+14805550111']);
  });

  it('rejects an invalid number and saves nothing', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/ignore-numbers', headers: { cookie }, payload: { numbers: ['(602) 555-0142', '12ab'] } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'invalid_number', message: expect.stringContaining('12ab') });
    expect(getSettings(t.db).ignore_numbers).toEqual([]);
  });

  it('a bad body names its fields only', async () => {
    const { t, cookie } = await admin();
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/ignore-numbers', headers: { cookie }, payload: { numbers: '+16025550142' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message: 'invalid: numbers' });
  });

  it('an empty list clears the ignore list', async () => {
    const { t, cookie } = await admin();
    const seeded = await t.app.inject({ method: 'PUT', url: '/api/settings/ignore-numbers', headers: { cookie }, payload: { numbers: ['(602) 555-0142'] } });
    expect(seeded.json<SettingsResponse>().ignore_numbers).toEqual(['+16025550142']);
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/ignore-numbers', headers: { cookie }, payload: { numbers: [] } });
    expect(res.json<SettingsResponse>().ignore_numbers).toEqual([]);
  });
});
