import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { nowIso, nowMs, setClockForTests } from '../lib/clock.js';
import { buildMocksApp, type MockContext, type MockModule } from './app.js';
import { parseMocksEnv } from './env.js';
import { startMocks } from './harness.js';
import { MockToolError, mountMcpServer, type MockTool } from './mcp.js';
import { openMocksStore } from './store.js';

const tools: MockTool[] = [
  {
    name: 'echo',
    description: 'Echoes the text back',
    input: z.object({ text: z.string() }),
    handler: (args) => ({ text: (args as { text: string }).text }),
  },
  {
    name: 'missing',
    description: 'Always not found',
    input: z.object({}),
    handler: () => {
      throw new MockToolError('not_found', 'no such thing');
    },
  },
  {
    name: 'crash',
    description: 'Throws something that is not a MockToolError',
    input: z.object({}),
    handler: () => {
      throw new TypeError('secret detail that must not leak');
    },
  },
  {
    name: 'count',
    description: 'Reads the store through the context',
    input: z.object({ kind: z.string() }),
    handler: (args, ctx) => ({ n: ctx.store.list((args as { kind: string }).kind).length, today: ctx.today() }),
  },
];

const echoModule: MockModule = {
  name: 'echo',
  register(app, ctx) {
    mountMcpServer(app, ctx, { path: '/mcp/echo', name: 'echo', token: ctx.token('echo'), tools });
  },
  seed(ctx) {
    ctx.store.put('note', 'seeded', { id: 'seeded' });
  },
};

const running: { close(): Promise<void> }[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const r of running.splice(0)) await r.close();
});

async function mocks(modules: readonly MockModule[] = [echoModule]) {
  const m = await startMocks({ modules });
  running.push(m);
  return m;
}

async function connect(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

/** The error a promise rejects with; a promise that resolves fails the test. */
async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected the promise to reject');
}

/** One raw JSON-RPC POST (the SDK client's types will not send malformed calls); the reply is JSON or one SSE event. */
async function rpc(url: string, token: string, message: unknown): Promise<{ status: number; text: string; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  const data = text.split('\n').find((l) => l.startsWith('data: '));
  const json = JSON.parse(data ? data.slice(6) : text) as Record<string, unknown>;
  return { status: res.status, text, json };
}

describe('the mocks app', () => {
  it('an MCP tool answers over Streamable HTTP with the right token', async () => {
    const m = await mocks();
    const client = await connect(`${m.url}/mcp/echo`, m.token('echo'));
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((t) => t.name)).toContain('echo');
      const echo = listed.tools.find((t) => t.name === 'echo');
      expect(echo?.description).toBe('Echoes the text back');
      expect(echo?.inputSchema).toMatchObject({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] });

      const result = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({ text: 'hi' });
      expect(result.content).toEqual([{ type: 'text', text: '{"text":"hi"}' }]);
    } finally {
      await client.close();
    }
  });

  it('a tool reads the store and the practice day through its context', async () => {
    const m = await mocks();
    m.store.put('note', 'a', {});
    m.store.put('note', 'b', {});
    setClockForTests(() => Date.UTC(2026, 10, 11, 3, 0, 0)); // 20:00 on 10 November in Phoenix
    const client = await connect(`${m.url}/mcp/echo`, m.token('echo'));
    try {
      const result = await client.callTool({ name: 'count', arguments: { kind: 'note' } });
      expect(result.structuredContent).toEqual({ n: 2, today: '2026-11-10' });
    } finally {
      await client.close();
    }
  });

  it('a wrong or missing token gets 401', async () => {
    const m = await mocks();
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    for (const auth of [undefined, 'Bearer nope', `Bearer ${m.token('echo')}x`, `Basic ${m.token('echo')}`, m.token('echo')]) {
      const res = await fetch(`${m.url}/mcp/echo`, {
        method: 'POST',
        headers: auth === undefined ? headers : { ...headers, authorization: auth },
        body,
      });
      expect(res.status, String(auth)).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      expect(await res.text()).not.toContain(m.token('echo'));
    }
    // The other verbs are refused too, and only after the token check.
    expect((await fetch(`${m.url}/mcp/echo`, { method: 'GET' })).status).toBe(401);
    const get = await fetch(`${m.url}/mcp/echo`, { method: 'GET', headers: { authorization: `Bearer ${m.token('echo')}` } });
    expect(get.status).toBe(405);
  });

  it('the token is checked before the body is parsed', async () => {
    const m = await mocks();
    const post = (auth: string | undefined, contentType: string, body: string) =>
      fetch(`${m.url}/mcp/echo`, {
        method: 'POST',
        headers: { 'content-type': contentType, ...(auth ? { authorization: auth } : {}) },
        body,
      });
    for (const auth of [undefined, 'Bearer nope', `Basic ${m.token('echo')}`]) {
      const malformed = await post(auth, 'application/json', '{bad');
      expect(malformed.status, `${auth} malformed`).toBe(401);
      expect(await malformed.json()).toEqual({ error: 'unauthorized' });
      // Nor does an unknown content type reach the parser (Fastify answers 415 for those).
      expect((await post(auth, 'application/x-weird', 'zzz')).status, `${auth} weird`).toBe(401);
    }
    // With the right token the same body is the caller's mistake.
    expect((await post(`Bearer ${m.token('echo')}`, 'application/json', '{bad')).status).toBe(400);
    // The admin routes already check first; they stay that way.
    const admin = await fetch(`${m.url}/admin/clock`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
    expect(admin.status).toBe(401);
  });

  it('the bearer scheme is matched case-insensitively', async () => {
    const m = await mocks();
    const message = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    for (const scheme of ['bearer', 'BEARER', 'BeArEr']) {
      const res = await fetch(`${m.url}/mcp/echo`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `${scheme} ${m.token('echo')}`,
        },
        body: JSON.stringify(message),
      });
      expect(res.status, scheme).toBe(200);
      const admin = await fetch(`${m.url}/admin/reset`, { method: 'POST', headers: { authorization: `${scheme} ${m.adminToken}` } });
      expect(admin.status, `admin ${scheme}`).toBe(200);
    }
    // The token itself is still exact, and a scheme with no space or token is refused.
    for (const auth of [`bearer ${m.token('echo')}x`, `bearer${m.token('echo')}`, 'bearer ']) {
      const res = await fetch(`${m.url}/mcp/echo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: auth },
        body: '{}',
      });
      expect(res.status, auth).toBe(401);
    }
  });

  it('invalid arguments come back as an invalid_args tool error', async () => {
    const m = await mocks();
    const client = await connect(`${m.url}/mcp/echo`, m.token('echo'));
    try {
      for (const args of [{ text: 5 }, {}, undefined]) {
        const result = await client.callTool({ name: 'echo', arguments: args });
        expect(result.isError, JSON.stringify(args)).toBe(true);
        expect(result.structuredContent).toMatchObject({ code: 'invalid_args' });
        expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toMatchObject({ code: 'invalid_args' });
      }
      // An unknown tool is a tool error too, not a thrown request.
      const unknown = await client.callTool({ name: 'nope', arguments: {} });
      expect(unknown.isError).toBe(true);
      expect(unknown.structuredContent).toMatchObject({ code: 'not_found' });
    } finally {
      await client.close();
    }

    // Arguments that are not an object never reach the SDK's own check, which would throw a JSON-RPC error.
    // The SDK client's types will not send these, so they go over raw fetch.
    for (const args of [null, 'Maria', ['Maria'], 5, true]) {
      const reply = await rpc(`${m.url}/mcp/echo`, m.token('echo'), {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'echo', arguments: args },
      });
      const label = JSON.stringify(args);
      expect(reply.status, label).toBe(200);
      expect(reply.json.error, label).toBeUndefined();
      expect(reply.json.id, label).toBe(7);
      expect(reply.json.result, label).toMatchObject({ isError: true, structuredContent: { code: 'invalid_args' } });
      expect(reply.text, label).not.toContain('Maria');
    }
  });

  it('a MockToolError keeps its code, and any other throw becomes unavailable without its message', async () => {
    const m = await mocks();
    const client = await connect(`${m.url}/mcp/echo`, m.token('echo'));
    try {
      const missing = await client.callTool({ name: 'missing', arguments: {} });
      expect(missing.isError).toBe(true);
      expect(missing.structuredContent).toEqual({ code: 'not_found', message: 'no such thing' });
      expect(JSON.stringify(missing)).not.toContain('stack');
      expect(JSON.stringify(missing)).not.toMatch(/\bat \S+ \(/);

      const crash = await client.callTool({ name: 'crash', arguments: {} });
      expect(crash.isError).toBe(true);
      expect(crash.structuredContent).toMatchObject({ code: 'unavailable' });
      expect(JSON.stringify(crash)).not.toContain('secret detail');
    } finally {
      await client.close();
    }
  });

  it('admin endpoints need the admin token, and the clock moves', async () => {
    setClockForTests(() => 1_000_000);
    const m = await mocks();
    const post = (path: string, token: string | undefined, body: unknown) =>
      fetch(`${m.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });

    expect((await post('/admin/clock', undefined, { offset_ms: 3_600_000 })).status).toBe(401);
    expect((await post('/admin/clock', 'wrong-token', { offset_ms: 3_600_000 })).status).toBe(401);
    expect((await post('/admin/reset', undefined, {})).status).toBe(401);
    expect(nowMs()).toBe(1_000_000);

    const moved = await post('/admin/clock', m.adminToken, { offset_ms: 3_600_000 });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ offset_ms: 3_600_000 });
    expect(nowMs()).toBe(4_600_000);

    // A bad offset is refused and the clock stays where it was.
    expect((await post('/admin/clock', m.adminToken, { offset_ms: 'soon' })).status).toBe(400);
    expect(nowMs()).toBe(4_600_000);

    // An offset beyond about ten years would push now() past the largest Date; it is refused and nothing moves.
    const year = 365 * 86_400_000;
    for (const offset_ms of [9e15, -9e15, 11 * year, -11 * year]) {
      const refused = await post('/admin/clock', m.adminToken, { offset_ms });
      expect(refused.status, String(offset_ms)).toBe(400);
      expect(await refused.json()).toEqual({ error: 'invalid_offset' });
    }
    expect(nowMs()).toBe(4_600_000);
    expect((await post('/admin/clock', m.adminToken, { offset_ms: -9 * year })).status).toBe(200);
    expect((await post('/admin/clock', m.adminToken, { offset_ms: 9 * year })).status).toBe(200);
    expect(nowMs()).toBe(1_000_000 + 9 * year);
    expect(() => nowIso()).not.toThrow();
    expect((await post('/admin/clock', m.adminToken, { offset_ms: 3_600_000 })).status).toBe(200);

    // /health needs no token and lists the modules.
    const health = await fetch(`${m.url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, modules: ['echo'] });
  });

  it('closing the harness puts the demo clock back', async () => {
    const m = await startMocks({ modules: [echoModule] });
    await fetch(`${m.url}/admin/clock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${m.adminToken}` },
      body: JSON.stringify({ offset_ms: 86_400_000 }),
    });
    await m.close();
    setClockForTests(() => 0);
    expect(nowMs()).toBe(0);
  });

  it('reset empties the store and reseeds', async () => {
    const other: MockModule = {
      name: 'other',
      register() {},
      seed(ctx) {
        ctx.store.put('thing', 'other-seeded', { id: 'other-seeded' });
      },
    };
    const m = await mocks([echoModule, other]);
    // The harness does not seed; a module seeds itself on register.
    expect(m.store.get('note', 'seeded')).toBeNull();
    expect(m.store.get('thing', 'other-seeded')).toBeNull();
    m.store.put('note', 'extra', { id: 'extra' });

    const res = await fetch(`${m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${m.adminToken}` } });
    expect(res.status).toBe(200);
    expect(m.store.get('note', 'extra')).toBeNull();
    // Both modules reseeded, not only the first.
    expect(m.store.get('note', 'seeded')).toEqual({ id: 'seeded' });
    expect(m.store.get('thing', 'other-seeded')).toEqual({ id: 'other-seeded' });
    expect(m.store.changesSince(0).map((c) => `${c.kind}/${c.id}/${c.op}`)).toEqual(['note/seeded/create', 'thing/other-seeded/create']);
  });

  it('unknown routes answer not_found without echoing the url or the query', async () => {
    const m = await mocks();
    for (const [method, path] of [
      ['GET', '/nope?patient=Maria'],
      ['POST', '/mcp/echo/extra?patient=Maria'],
      ['GET', '/admin/nothing?patient=Maria'],
    ] as const) {
      const res = await fetch(`${m.url}${path}`, { method, ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}) });
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).toBe('{"error":"not_found"}');
    }
  });

  it('a hook a module adds touches only that module\'s routes', async () => {
    const seen: string[] = [];
    const hooked: MockModule = {
      name: 'hooked',
      register(app) {
        app.addHook('onRequest', async (req) => {
          seen.push(req.url);
        });
        app.get('/hooked/ping', async () => ({ ok: true }));
      },
    };
    const m = await mocks([hooked, echoModule]);
    await fetch(`${m.url}/health`);
    await fetch(`${m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${m.adminToken}` } });
    await fetch(`${m.url}/admin/reset`, { method: 'POST' });
    await rpc(`${m.url}/mcp/echo`, m.token('echo'), { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    await fetch(`${m.url}/nowhere`);
    expect(seen).toEqual([]);

    expect((await fetch(`${m.url}/hooked/ping`)).status).toBe(200);
    expect(seen).toEqual(['/hooked/ping']);
  });

  it('refuses two modules with the same name', async () => {
    await expect(startMocks({ modules: [echoModule, echoModule] })).rejects.toThrow(/echo/);
  });

  it('a module token that is missing or short stops the boot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mocks-app-'));
    const store = openMocksStore(':memory:');
    try {
      const parsed = parseMocksEnv({ MOCKS_DATA_DIR: dir, MOCKS_ADMIN_TOKEN: 'a'.repeat(32) });
      if (!parsed.ok) throw new Error('env');
      for (const tokens of [{}, { echo: 'short' }] as Record<string, string>[]) {
        await expect(buildMocksApp({ env: parsed.env, store, modules: [echoModule], tokens })).rejects.toThrow(/MOCK_ECHO_TOKEN/);
      }
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('logs carry ids and error classes only: no arguments, results or tokens', async () => {
    const lines: string[] = [];
    const log = pino({ level: 'debug' }, { write: (s: string) => void lines.push(s) });
    const store = openMocksStore(':memory:');
    const parsed = parseMocksEnv({ MOCKS_DATA_DIR: '/unused', MOCKS_ADMIN_TOKEN: 'a'.repeat(32), MOCKS_PORT: '0' });
    if (!parsed.ok) throw new Error('env');
    const token = 't'.repeat(40);
    const app = await buildMocksApp({ env: parsed.env, store, modules: [echoModule], tokens: { echo: token }, log });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/mcp/echo`;
    const client = await connect(url, token);
    try {
      await client.callTool({ name: 'echo', arguments: { text: 'Maria Lopez 602-555-0101' } });
      await client.callTool({ name: 'crash', arguments: {} });
      await client.callTool({ name: 'echo', arguments: { text: 7 } });
      await fetch(`${url}?patient=Maria`, { method: 'POST', headers: { authorization: 'Bearer wrong-wrong-wrong' } });
    } finally {
      await client.close();
      await app.close();
      store.close();
    }
    const all = lines.join('');
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toContain('Maria');
    expect(all).not.toContain('602-555');
    expect(all).not.toContain(token);
    expect(all).not.toContain('wrong-wrong');
    expect(all).not.toContain('secret detail');
    expect(all).toContain('TypeError'); // the class of the crash, nothing more
  });
});

describe('the harness and module secrets', () => {
  const SMS_KEY = 'MOCK_SMS_API_KEY';
  const SIM_TOKEN = 'MOCKS_SIMULATOR_TOKEN';
  const seen: Record<string, MockContext> = {};
  const smsModule: MockModule = {
    name: 'sms',
    secrets: [SMS_KEY, SIM_TOKEN],
    register(_app, ctx) {
      seen.sms = ctx;
    },
  };
  const otherModule: MockModule = {
    name: 'other',
    secrets: ['MOCK_OTHER_KEY'],
    register(_app, ctx) {
      seen.other = ctx;
    },
  };

  it('startMocks merges env overrides into the parse input and returns the parsed env', async () => {
    const m = await mocks([]);
    expect(m.env.MOCKS_TIME_ZONE).toBe('America/Phoenix');
    expect(m.env.MOCKS_ADMIN_TOKEN).toBe(m.adminToken);
    expect(m.env.MOCKS_DATA_DIR.length).toBeGreaterThan(0);
    expect(m.env.MOCKS_PUBLIC_URL).toBe(m.url);
    expect(`http://127.0.0.1:${m.env.MOCKS_PORT}`).toBe(m.url);

    const custom = await startMocks({ modules: [], seed: 5, env: { MOCKS_TIME_ZONE: 'America/New_York', MOCKS_SEED: '77' } });
    running.push(custom);
    expect(custom.env.MOCKS_TIME_ZONE).toBe('America/New_York');
    expect(custom.env.MOCKS_SEED).toBe(77); // an override beats the seed option
    // 05:30 UTC on 11 November is still the 10th in Phoenix and already the 11th in New York.
    setClockForTests(() => Date.UTC(2026, 10, 11, 5, 30, 0));
    expect(custom.ctx.today()).toBe('2026-11-11');
    expect(m.ctx.today()).toBe('2026-11-10');

    const withUrl = await startMocks({ modules: [], env: { MOCKS_PUBLIC_URL: 'http://app.example.test/mocks' } });
    running.push(withUrl);
    expect(withUrl.env.MOCKS_PUBLIC_URL).toBe('http://app.example.test/mocks');
    expect(withUrl.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('an invalid override stops the harness and names the variable, not its value', async () => {
    const err = await rejection(startMocks({ modules: [], env: { MOCKS_TIME_ZONE: 'Nowhere/Atlantis' } }));
    expect(err.message).toMatch(/MOCKS_TIME_ZONE/);
    expect(err.message).not.toContain('Atlantis');
  });

  it('the result carries the running context', async () => {
    const m = await mocks([echoModule]);
    expect(m.ctx.env).toBe(m.env);
    expect(m.ctx.store).toBe(m.store);
    expect(m.ctx.token('echo')).toBe(m.token('echo'));
    const client = await connect(`${m.url}/mcp/echo`, m.ctx.token('echo'));
    try {
      m.ctx.store.put('note', 'from-ctx', {});
      const result = await client.callTool({ name: 'count', arguments: { kind: 'note' } });
      expect(result.structuredContent).toMatchObject({ n: 1 });
    } finally {
      await client.close();
    }
  });

  it('the harness generates each declared secret, and an override wins', async () => {
    const m = await mocks([smsModule]);
    const key = m.ctx.secret(SMS_KEY);
    const token = m.ctx.secret(SIM_TOKEN);
    expect(key.length).toBeGreaterThanOrEqual(32);
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(key).not.toBe(token);
    // The module sees the same values as the test.
    expect(seen.sms?.secret(SMS_KEY)).toBe(key);
    expect(seen.sms?.secret(SIM_TOKEN)).toBe(token);

    const second = await mocks([smsModule]);
    expect(second.ctx.secret(SMS_KEY)).not.toBe(key);

    const fixed = 'k'.repeat(40);
    const third = await startMocks({ modules: [smsModule], env: { [SMS_KEY]: fixed } });
    running.push(third);
    expect(third.ctx.secret(SMS_KEY)).toBe(fixed);
    expect(seen.sms?.secret(SMS_KEY)).toBe(fixed);
    expect(third.ctx.secret(SIM_TOKEN).length).toBeGreaterThanOrEqual(32);
  });

  it('ctx.secret throws on a name the module did not declare', async () => {
    const m = await mocks([smsModule, otherModule]);
    expect(() => seen.sms?.secret('MOCK_OTHER_KEY')).toThrow(/MOCK_OTHER_KEY/);
    expect(() => seen.other?.secret(SMS_KEY)).toThrow(/MOCK_SMS_API_KEY/);
    expect(() => seen.sms?.secret('PATH')).toThrow(/PATH/);
    expect(() => m.ctx.secret('PATH')).toThrow(/PATH/);
    // The harness context reads whatever any registered module declared.
    expect(m.ctx.secret('MOCK_OTHER_KEY').length).toBeGreaterThanOrEqual(32);
    expect(m.ctx.secret(SMS_KEY).length).toBeGreaterThanOrEqual(32);
  });

  it('a declared secret that is missing or short stops the boot, naming the variable and never the value', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mocks-app-'));
    const store = openMocksStore(':memory:');
    try {
      const parsed = parseMocksEnv({ MOCKS_DATA_DIR: dir, MOCKS_ADMIN_TOKEN: 'a'.repeat(32) });
      if (!parsed.ok) throw new Error('env');
      // Invented names: a shell that holds the real MOCK_SMS_API_KEY or MOCKS_SIMULATOR_TOKEN cannot make the boot succeed.
      const KEY = 'MOCK_TEST_ONLY_KEY';
      const TOKEN = 'MOCK_TEST_ONLY_TOKEN';
      const onlyModule: MockModule = { ...smsModule, secrets: [KEY, TOKEN] };
      const secrets: Record<string, string>[] = [{}, { [KEY]: 'tiny-secret-value', [TOKEN]: 's'.repeat(40) }, { [KEY]: 'k'.repeat(40) }];
      for (const given of secrets) {
        const err = await rejection(buildMocksApp({ env: parsed.env, store, modules: [onlyModule], secrets: given }));
        expect(err.message).toMatch(/MOCK_TEST_ONLY_KEY|MOCK_TEST_ONLY_TOKEN/);
        expect(err.message).not.toContain('tiny-secret-value');
      }
      // Exactly 32 characters is enough.
      const ok = await buildMocksApp({
        env: parsed.env,
        store,
        modules: [smsModule],
        secrets: { [SMS_KEY]: 'k'.repeat(32), [SIM_TOKEN]: 's'.repeat(32) },
        log: pino({ level: 'silent' }),
      });
      await ok.close();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
    // Through the harness an override that is too short is refused the same way.
    const err = await rejection(startMocks({ modules: [smsModule], env: { [SMS_KEY]: 'tiny-secret-value' } }));
    expect(err.message).toContain(SMS_KEY);
    expect(err.message).not.toContain('tiny-secret-value');
  });
});
