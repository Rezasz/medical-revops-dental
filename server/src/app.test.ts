import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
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

  it('request lines carry the route pattern, never the raw path', async () => {
    const cap = captureLogger();
    t = await buildTestApp({ log: cap.log });
    // Signed out: the request line is written before the auth check.
    await t.app.inject({ method: 'GET', url: '/api/patients/4821' });
    const matched = cap.lines().filter((l) => l.req !== undefined);
    expect(matched.length).toBeGreaterThan(0);
    for (const line of matched) expect((line.req as { url?: string }).url).toBe('/api/patients/:id');

    const unmatched = captureLogger();
    await t.cleanup();
    t = await buildTestApp({ log: unmatched.log });
    await t.app.inject({ method: 'GET', url: '/api/no-such-page/Zephyrine' });
    expect(unmatched.text()).not.toContain('Zephyrine');
    const reqLines = unmatched.lines().filter((l) => l.req !== undefined);
    expect(reqLines.length).toBeGreaterThan(0);
    for (const line of reqLines) expect(line.req).not.toHaveProperty('url');
  });
});

// The hard rule: logs carry error-class names only. A whole error carries its message, which can hold a patient's words.
const ERROR_NAMES = /^(?:err|error|e|ex|exception)(?:\s+as\s+[\w.]+)?$/;

/** Splits on commas at depth 0, skipping strings, so `{ a: f(x, y), b }` is two parts. */
function topLevelParts(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** The text between a bracket at `open` and its match; null when it never closes. */
function balanced(src: string, open: number): string | null {
  const closer = src[open] === '{' ? '}' : ')';
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '(' || c === '{') depth++;
    else if (c === ')' || c === '}') {
      depth--;
      if (depth === 0) return c === closer ? src.slice(open + 1, i) : null;
    }
  }
  return null;
}

/** 1-based lines of log calls (`log.<level>(` on any receiver) that pass an error whole. */
export function wholeErrorLogCalls(source: string): number[] {
  const hits: number[] = [];
  for (const m of source.matchAll(/\blog\??\.(?:trace|debug|info|warn|error|fatal)\(/g)) {
    const open = m.index! + m[0].length - 1;
    const args = balanced(source, open);
    if (args === null) continue;
    const first = topLevelParts(args)[0];
    if (first === undefined) continue;
    let bad = ERROR_NAMES.test(first);
    if (first.startsWith('{')) {
      const props = topLevelParts(balanced(first, 0) ?? '');
      bad = props.some((p) => {
        const value = p.startsWith('...') ? p.slice(3).trim() : /^[\w$]+\s*:/.test(p) ? p.slice(p.indexOf(':') + 1).trim() : p;
        return ERROR_NAMES.test(value);
      });
    }
    if (bad) hits.push(source.slice(0, m.index).split('\n').length);
  }
  return hits;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(path);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('error logging', () => {
  // The file's afterEach closes an app, so this pure scan has one to close.
  beforeEach(async () => {
    t = await buildTestApp();
  });

  it('no log call passes a whole error', () => {
    // The checker itself: each way of passing an error whole is caught, each class-name form is not.
    for (const bad of ['log.error({ err }, "x")', 'log.error({ err: err }, "x")', 'req.log.warn({ error: err }, "x")', 'deps.log.warn({ a: 1, err: e }, "x")', 'log?.error(err, "x")', 'log.error({\n a: f(1, 2),\n err,\n}, "x")', 'log.error({ ...err }, "x")']) {
      expect(wholeErrorLogCalls(bad), bad).toHaveLength(1);
    }
    for (const fine of ['log.error({ err: err instanceof Error ? err.name : typeof err }, "x")', 'log.error({ err_class: classOf(err) }, "x")', 'log.info({ error: e.code }, "x")', 'log.info({ signal }, "x")', 'log.info("x")', 'console.error(err)']) {
      expect(wholeErrorLogCalls(fine), fine).toEqual([]);
    }

    const src = join(fileURLToPath(new URL('.', import.meta.url)));
    const files = sourceFiles(src);
    // A broken walk must not pass on nothing: the tree holds 530 such files.
    expect(files.length).toBeGreaterThan(400);
    const offenders = files.flatMap((f) => wholeErrorLogCalls(readFileSync(f, 'utf8')).map((line) => `${relative(src, f)}:${line}`));
    expect(offenders).toEqual([]);
  });
});
