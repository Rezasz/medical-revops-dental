import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, testEnv, type TestApp } from '../test/helpers.js';
import { API_ROUTES, WEBHOOK_ROUTES } from './contracts.js';

let t: TestApp;
afterEach(async () => t.cleanup());

describe('app shell', () => {
  beforeEach(async () => {
    t = await buildTestApp();
  });

  it('registers every API route and webhook (none fall through to 404)', async () => {
    const admin = authCookie(t.app, t.db, { role: 'admin' });
    for (const route of [...API_ROUTES, ...WEBHOOK_ROUTES]) {
      const [method, url] = route.split(' ') as [string, string];
      const res = await t.app.inject({
        method: method as 'GET',
        url: url.replace(':id', '1').replace(':category', 'offplan'),
        headers: { cookie: admin, 'content-type': 'application/json' },
        payload: method === 'GET' ? undefined : '{}',
      });
      expect(res.statusCode, route).not.toBe(404);
    }
  });

  it('answers health and unknown API paths with JSON 404', async () => {
    expect((await t.app.inject({ url: '/api/health' })).json()).toEqual({ ok: true, version: '0.1.0' });
    const res = await t.app.inject({ url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('accepts JSON bodies only', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { 'content-type': 'text/plain' }, payload: 'x' });
    expect(res.statusCode).toBe(415);
  });
});

describe('web dist', () => {
  it('serves the SPA when WEB_DIST is a relative path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ld-web-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>LD</title>');
    t = await buildTestApp({ env: testEnv({ WEB_DIST: relative(process.cwd(), dir) }) });
    const res = await t.app.inject({ url: '/leads/5' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<title>LD</title>');
  });
});

describe('session loading', () => {
  it('sets req.user only for a valid signed, unexpired session', async () => {
    t = await buildTestApp();
    const { buildApp } = await import('./app.js');
    const app = await buildApp(t.deps);
    app.get('/__whoami', async (req) => ({ user: req.user }));
    await app.ready();
    const agent = seedAgent(t.db);
    const good = authCookie(app, t.db, { role: 'agent', agent_id: agent.id });
    const expired = authCookie(app, t.db, { role: 'admin' }, -1000);
    const who = async (cookie?: string) => (await app.inject({ url: '/__whoami', headers: cookie ? { cookie } : {} })).json().user;
    expect(await who(good)).toEqual({ role: 'agent', agent_id: agent.id });
    expect(await who(expired)).toBeNull();
    expect(await who(good.replace(/\.[^.]+$/, '.forged'))).toBeNull();
    expect(await who('ld_session=unsigned-id')).toBeNull();
    expect(await who()).toBeNull();
    await app.close();
  });
});

describe('request logging', () => {
  it('never logs query strings or headers', async () => {
    const cap = captureLogger();
    t = await buildTestApp({ log: cap.log });
    await t.app.inject({ method: 'POST', url: '/webhooks/bayut?token=SUPERSECRET', headers: { 'x-webhook-secret': 'HDRSECRET', 'content-type': 'application/json' }, payload: '{}' });
    const text = cap.text();
    expect(text).toContain('/webhooks/bayut');
    expect(text).not.toContain('SUPERSECRET');
    expect(text).not.toContain('HDRSECRET');
  });
});
