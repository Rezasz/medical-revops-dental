import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, testEnv, type TestApp } from '../test/helpers.js';
import { setClockForTests } from './lib/clock.js';
import { saveDemoOffset } from './practice/demoTime.js';
import { API_ROUTES } from './contracts.js';

let t: TestApp;
afterEach(async () => t.cleanup());

describe('app shell', () => {
  beforeEach(async () => {
    t = await buildTestApp();
  });

  it('registers every API route (none fall through to 404)', async () => {
    const admin = authCookie(t.app, t.db, { role: 'admin' });
    for (const route of API_ROUTES) {
      const [method, url] = route.split(' ') as [string, string];
      // The website's public API answers on the site's host only (FD-67).
      const host = url.startsWith('/api/public/') ? { host: 'site.prima.example.test' } : {};
      const res = await t.app.inject({
        method: method as 'GET',
        url: url.replace(':id', '1').replace(':category', 'offplan'),
        headers: { cookie: admin, 'content-type': 'application/json', ...host },
        payload: method === 'GET' ? undefined : '{}',
      });
      expect(res.statusCode, route).not.toBe(404);
    }
  });

  it('removed routes answer 404', async () => {
    const admin = authCookie(t.app, t.db, { role: 'admin' });
    const removed: Array<[method: 'GET' | 'POST', url: string]> = [
      ['GET', '/api/inventory'],
      ['GET', '/api/demo-leads'],
      ['POST', '/api/settings/bitrix/test'],
      ['POST', '/api/leads/1/bitrix-retry'],
      ['GET', '/api/leads'],
      ['GET', '/api/playbooks'],
      ['GET', '/api/reports/overview'],
      ['GET', '/api/reports/me'],
      ['GET', '/api/playground/tools'],
      ['POST', '/api/playground/transcribe'],
      ['POST', '/webhooks/bayut'],
      ['POST', '/webhooks/propertyfinder'],
    ];
    for (const [method, url] of removed) {
      const res = await t.app.inject({
        method,
        url,
        headers: { cookie: admin, 'content-type': 'application/json' },
        payload: method === 'GET' ? undefined : '{}',
      });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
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

describe('server time', () => {
  it('every /api response carries x-server-time with the demo offset, errors included; nothing else does', async () => {
    t = await buildTestApp();
    freezeClock('2026-11-11T14:05:00.000Z');
    try {
      // The practice clock is real time plus the demo offset: 90 minutes on.
      saveDemoOffset(t.db, 90 * 60_000);
      const SERVER_TIME = '2026-11-11T15:35:00.000Z';
      const staff = authCookie(t.app, t.db, { kind: 'owner' });
      const calls: [string, InjectOptions][] = [
        ['200 health', { url: '/api/health' }],
        ['200 signed in', { url: '/api/today', headers: { cookie: staff } }],
        ['401 signed out', { url: '/api/today' }],
        ['404 unknown api path', { url: '/api/nope' }],
        ['415 text body', { method: 'POST', url: '/api/auth/logout', headers: { 'content-type': 'text/plain' }, payload: 'x' }],
        ['403 other origin', { method: 'POST', url: '/api/auth/logout', headers: { origin: 'https://evil.example.test', host: 'prima.example.test' } }],
      ];
      const expected = [200, 200, 401, 404, 415, 403];
      for (const [i, [label, req]] of calls.entries()) {
        const res = await t.app.inject(req);
        expect(res.statusCode, label).toBe(expected[i]);
        expect(res.headers['x-server-time'], label).toBe(SERVER_TIME);
      }
      // The header is the practice clock: it moves with the next jump and not with anything else.
      saveDemoOffset(t.db, 24 * 3_600_000);
      expect((await t.app.inject({ url: '/api/health' })).headers['x-server-time']).toBe('2026-11-12T14:05:00.000Z');
      // Not an API response: no header.
      const page = await t.app.inject({ url: '/inbox' });
      expect(page.headers['x-server-time']).toBeUndefined();
      expect((await t.app.inject({ method: 'POST', url: '/webhooks/nowhere' })).headers['x-server-time']).toBeUndefined();
    } finally {
      setClockForTests(null);
    }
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

describe('cross-site requests', () => {
  beforeEach(async () => {
    t = await buildTestApp();
  });
  const post = (headers: Record<string, string>) =>
    t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { host: 'prima.example.test', ...headers } });

  it('refuses a state-changing API call from another origin, even a sibling subdomain', async () => {
    for (const origin of ['https://evil.example.test', 'https://other.qualibot.pro', 'null']) {
      const res = await post({ origin });
      expect(res.statusCode, origin).toBe(403);
      expect(res.json()).toEqual({ error: 'bad_origin' });
    }
    expect((await post({ 'sec-fetch-site': 'same-site' })).statusCode).toBe(403);
  });

  it('accepts same-origin calls and clients that send no Origin', async () => {
    expect((await post({ origin: 'https://prima.example.test' })).statusCode).toBe(200);
    expect((await post({ 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
    expect((await post({})).statusCode).toBe(200);
  });

  it('leaves GETs to their own checks', async () => {
    expect((await t.app.inject({ url: '/api/health', headers: { origin: 'https://evil.example.test' } })).statusCode).toBe(200);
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
    expect(await who(good)).toEqual({ kind: 'staff', staff_id: agent.id, role: 'staff' });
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
    await t.app.inject({ method: 'POST', url: '/api/auth/logout?token=SUPERSECRET', headers: { 'x-webhook-secret': 'HDRSECRET', 'content-type': 'application/json' }, payload: '{}' });
    const text = cap.text();
    expect(text).toContain('/api/auth/logout');
    expect(text).not.toContain('SUPERSECRET');
    expect(text).not.toContain('HDRSECRET');
  });
});
