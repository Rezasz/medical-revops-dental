import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, testEnv, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { Logger } from '../deps.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, getIntegration, readSecret, setEnabled, setSecret } from '../integrations/store.js';
import { runIntegrationTester, TEST_TIMEOUT_MS } from '../integrations/testing.js';
import { setToolAllowed, syncTools } from '../integrations/tools.js';
import type { MockModule } from '../mocks/app.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { READ_TOOLS } from '../mocks/dentrix/read.js';
import { WRITE_TOOLS } from '../mocks/dentrix/write.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { mountMcpServer, type MockTool } from '../mocks/mcp.js';
import { ConnectorCallError, createRoleClient } from './client.js';
import { CONNECTOR_LIMITS, createConnectorRegistry, mcpContractTester, type ConnectorRegistry } from './registry.js';
import { createSafeFetch, MAX_RESPONSE_BYTES, REQUEST_TIMEOUT_MS, type FetchLike } from './safeFetch.js';
import { seedConnectorsFromEnv } from './seed.js';

const key = parseSettingsKey(testEnv().SETTINGS_KEY);

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

/** A Dentrix stand-in serving the given tools at the real path behind the real token. */
function dentrixServing(tools: readonly MockTool[]): MockModule {
  return {
    name: 'dentrix',
    register(app, ctx) {
      mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools });
    },
  };
}

interface RpcRequest {
  id?: number | string;
  method: string;
  params?: { protocolVersion?: string; name?: string };
}

/** The answer to initialize: a server with tools and nothing else. */
function initialized(msg: RpcRequest, res: ServerResponse): void {
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: msg.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' } },
    }),
  );
}

/**
 * A bare MCP server on 127.0.0.1, port 0. Notifications are accepted and the event stream (GET) is 405; every request,
 * initialize included, goes to `answer`, and one it leaves alone is held forever.
 */
async function mcpStub(answer: (msg: RpcRequest, res: ServerResponse) => void): Promise<{ url: string; hostPort: string; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    if (req.method !== 'POST') return void res.writeHead(405).end();
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')));
    req.on('end', () => {
      const msg = JSON.parse(raw) as RpcRequest;
      if (msg.id === undefined) return void res.writeHead(202).end();
      answer(msg, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> =>
    (closing ??= new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }));
  cleanups.push(close);
  const hostPort = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: `http://${hostPort}/mcp`, hostPort, close };
}

/** A tool error carrying a mock code: the answer a healthy server gives to an unknown id. */
function toolError(msg: RpcRequest, res: ServerResponse, code: string): void {
  if (res.destroyed) return;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ code }) }] } }));
}

/** An event stream of comments, 4 MB in all: past 2 MB the safe fetch cuts it off. */
function flood(res: ServerResponse): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const pad = `: ${'x'.repeat(64 * 1024)}\n\n`;
  let writes = 0;
  const timer = setInterval(() => {
    if (res.destroyed || writes++ >= 64) clearInterval(timer);
    else res.write(pad);
  }, 2);
}

function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** What the work settles to, or 'still waiting' after `ms`: a missing limit fails an assertion, not the test's timeout. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | 'still waiting'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'still waiting'>((resolve) => {
    timer = setTimeout(() => resolve('still waiting'), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The pms client, asserted present so a missing one fails here rather than with a TypeError later. */
function pmsOf(registry: ConnectorRegistry) {
  const client = registry.forRole('pms');
  expect(client, 'a pms client').not.toBeNull();
  return client!;
}

interface Setup {
  mocks: RunningMocks;
  db: TmpDb;
  registry: ConnectorRegistry;
  /** requests the registry's clients have sent */
  sent(): number;
}

/** The mocks in-process, a real store with the pms connector seeded from env, and a registry over both. */
async function setup(opts: { modules?: readonly MockModule[]; log?: Logger } = {}): Promise<Setup> {
  const mocks = await startMocks({ modules: opts.modules ?? [dentrixModule] });
  cleanups.push(() => mocks.close());
  const db = tmpDb();
  cleanups.push(() => db.cleanup());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  expect(seedConnectorsFromEnv(db.db, env, key).created).toEqual(['pms']);
  let sent = 0;
  const safe = createSafeFetch({ allowHosts: [new URL(mocks.url).host], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: REQUEST_TIMEOUT_MS });
  const counting: FetchLike = (url, init) => {
    sent += 1;
    return safe(url, init);
  };
  const registry = createConnectorRegistry({ db: db.db, env, settingsKey: key, log: opts.log ?? captureLogger().log }, { fetch: counting });
  cleanups.push(() => registry.close());
  return { mocks, db, registry, sent: () => sent };
}

describe('a role client over the mock Dentrix', () => {
  it('a pms connector seeded from env reaches the mock Dentrix', async () => {
    const { registry } = await setup();
    const pms = pmsOf(registry);
    const practice = await pms.call('get_practice', {});
    expect(practice.ok && practice.value.practice.name).toBe('Atlantic Dental');
    const providers = await pms.call('list_providers', {});
    expect(providers.ok && providers.value.providers.length).toBeGreaterThan(0);
    const listed = await pms.listServerTools();
    expect(listed.map((t) => t.name)).toContain('get_practice');
  });

  it('results are parsed by the contract; a wrong shape is bad_output', async () => {
    const tools = [...READ_TOOLS.map((t) => (t.name === 'get_practice' ? { ...t, handler: () => ({ practice: 1 }) } : t)), ...WRITE_TOOLS];
    const { registry } = await setup({ modules: [dentrixServing(tools)] });
    expect(await pmsOf(registry).call('get_practice', {})).toEqual({ ok: false, code: 'bad_output' });
  });

  it('tools outside the contract are not_allowed and never sent', async () => {
    const { registry, sent } = await setup();
    const pms = pmsOf(registry);
    expect((await pms.call('get_practice', {})).ok).toBe(true);
    const before = sent();
    type Name = Parameters<typeof pms.call>[0];
    for (const name of ['start_crawl', 'drop_tables', '__proto__', 'constructor', 'toString']) {
      expect(await pms.call(name as Name, {} as never), name).toEqual({ ok: false, code: 'not_allowed' });
    }
    expect(sent()).toBe(before);
  });

  it('bad arguments are invalid_args and never sent', async () => {
    const { registry, sent } = await setup();
    const pms = pmsOf(registry);
    type Args = Parameters<typeof pms.call>[1];
    const bad: [Parameters<typeof pms.call>[0], unknown][] = [
      ['get_patient', {}],
      ['get_patient', { patient_id: 5 }],
      ['get_patient', { patient_id: 'p1', extra: true }],
      ['find_patient', {}],
      ['list_appointments', { from: '2026-01-01', to: '2026-12-31' }],
      ['get_practice', null],
      ['get_practice', 'all'],
    ];
    for (const [tool, args] of bad) {
      expect(await pms.call(tool, args as Args), `${tool} ${JSON.stringify(args)}`).toEqual({ ok: false, code: 'invalid_args' });
    }
    expect(sent()).toBe(0);
  });

  it('a tool error keeps its code', async () => {
    const { registry } = await setup();
    const pms = pmsOf(registry);
    expect(await pms.call('get_patient', { patient_id: 'pat_does_not_exist' })).toEqual({ ok: false, code: 'not_found' });
    // A failed call leaves the client usable.
    expect((await pms.call('get_practice', {})).ok).toBe(true);
  });

  it('a blocked tool answers not_allowed and makes no request', async () => {
    const { db, registry, sent } = await setup();
    const id = db.db.prepare("SELECT id FROM integrations WHERE role = 'pms'").pluck().get() as number;
    syncTools(db.db, id, await pmsOf(registry).listServerTools(), new Date('2026-11-14T09:00:00.000Z'));
    setToolAllowed(db.db, id, 'get_practice', false);
    // What the screen's toggle does after the store: the next forRole builds a client that reads the new choice.
    registry.reload();
    const pms = pmsOf(registry);
    const before = sent();
    expect(await pms.call('get_practice', {})).toEqual({ ok: false, code: 'not_allowed' });
    expect(sent(), 'no connect and no call').toBe(before);
    // The other contract tools still answer.
    const providers = await pms.call('list_providers', {});
    expect(providers.ok).toBe(true);
    expect(sent()).toBeGreaterThan(before);
  });

  it('a Test counts a blocked contract tool as unavailable, and names it', async () => {
    const { db, registry } = await setup();
    const id = db.db.prepare("SELECT id FROM integrations WHERE role = 'pms'").pluck().get() as number;
    syncTools(db.db, id, await pmsOf(registry).listServerTools(), new Date('2026-11-14T09:00:00.000Z'));
    const view = getIntegration(db.db, id)!;
    const secret = (name: string) => readSecret(db.db, key, id, name);
    expect(await runIntegrationTester(mcpContractTester, view, secret)).toEqual({ ok: true, summary: '32 of 32 actions available' });
    setToolAllowed(db.db, id, 'get_practice', false);
    expect(await runIntegrationTester(mcpContractTester, view, secret)).toEqual({
      ok: false,
      errorClass: 'contract_incomplete',
      summary: '31 of 32 actions available; blocked: get_practice',
    });
  });

  it('after a failed connect, the next one waits for the backoff', async () => {
    let sent = 0;
    const down: FetchLike = async () => {
      sent += 1;
      throw new TypeError('connect ECONNREFUSED');
    };
    const waits: number[] = [];
    const client = createRoleClient({
      role: 'pms',
      url: 'https://dentrix.example.com/mcp',
      authHeader: null,
      fetch: down,
      log: captureLogger().log,
      backoffMs: (attempt) => (waits.push(attempt), 60_000),
    });
    cleanups.push(() => client.close());
    expect(await client.call('get_practice', {})).toEqual({ ok: false, code: 'unavailable' });
    const first = sent;
    expect(first).toBeGreaterThan(0);
    // Inside the backoff: no request at all.
    expect(await client.call('get_practice', {})).toEqual({ ok: false, code: 'unavailable' });
    expect(sent).toBe(first);
    expect(waits).toEqual([0]);
  });

  it('a connector on an internal host that is not allowlisted is blocked', async () => {
    const mocks = await startMocks({ modules: [dentrixModule] });
    cleanups.push(() => mocks.close());
    const db = tmpDb();
    cleanups.push(() => db.cleanup());
    const view = createIntegration(db.db, { kind: 'connector', provider: 'mcp', role: 'pms', name: 'Dentrix', config: { url: `${mocks.url}/mcp/dentrix` } });
    setSecret(db.db, key, view.id, 'auth_header', `Bearer ${mocks.token('dentrix')}`);
    setEnabled(db.db, view.id, true);
    // The real default fetch, with an empty allowlist: 127.0.0.1 is loopback.
    const registry = createConnectorRegistry({ db: db.db, env: testEnv(), settingsKey: key, log: captureLogger().log });
    cleanups.push(() => registry.close());
    expect(await pmsOf(registry).call('get_practice', {})).toEqual({ ok: false, code: 'blocked' });
  });
});

describe('limits', () => {
  it('a call honours its signal and its time limit', async () => {
    // A server that never answers a tool call.
    const held = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') initialized(msg, res);
    });
    const fetch = createSafeFetch({ allowHosts: [held.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 10_000 });
    const clientWith = (callMs: number) => {
      const client = createRoleClient({ role: 'pms', url: held.url, authHeader: null, fetch, log: captureLogger().log, limits: { callMs } });
      cleanups.push(() => client.close());
      return client;
    };

    // The caller's signal: the call's own limit is long, so only the signal can end it.
    let started = performance.now();
    expect(await within(3_000, clientWith(10_000).call('get_practice', {}, AbortSignal.timeout(100))), 'signal').toEqual({ ok: false, code: 'timeout' });
    expect(performance.now() - started, 'signal').toBeLessThan(2_000);

    // The call's own limit, with no signal.
    started = performance.now();
    expect(await within(3_000, clientWith(150).call('get_practice', {})), 'limit').toEqual({ ok: false, code: 'timeout' });
    expect(performance.now() - started, 'limit').toBeLessThan(2_000);
  }, 15_000);

  it("a caller's abort ends its own wait for the shared connect, and the other callers still connect", async () => {
    // A server that takes the connect (initialize) and answers it only when released: a Dentrix that accepts and
    // never answers holds every caller on the one shared connect.
    let initializes = 0;
    const initSeen = deferred();
    const release = deferred();
    const stub = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') {
        initializes += 1;
        initSeen.resolve();
        return void release.promise.then(() => initialized(msg, res));
      }
      if (msg.method === 'tools/list') {
        res.setHeader('content-type', 'application/json');
        return void res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } }));
      }
      toolError(msg, res, 'not_found');
    });
    const fetch = createSafeFetch({ allowHosts: [stub.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 10_000 });
    // The connect's own limit is long, so only the caller's signal can end its wait.
    const client = createRoleClient({ role: 'pms', url: stub.url, authHeader: null, fetch, log: captureLogger().log, limits: { connectMs: 10_000 } });
    cleanups.push(() => client.close());

    const giving = new AbortController();
    const quitter = client.call('get_practice', {}, giving.signal);
    const patient = client.call('list_providers', {});
    const lister = client.listServerTools(new AbortController().signal);
    expect(await within(2_000, initSeen.promise), 'the connect reached the server').toBeUndefined();

    const started = performance.now();
    giving.abort();
    expect(await within(2_000, quitter), 'the caller that aborted').toEqual({ ok: false, code: 'timeout' });
    expect(performance.now() - started, 'the caller that aborted').toBeLessThan(1_000);

    // The connect goes on for the others.
    release.resolve();
    expect(await within(4_000, patient), 'a caller still waiting').toEqual({ ok: false, code: 'not_found' });
    expect(await within(4_000, lister.catch((err: unknown) => err)), 'a listing still waiting').toEqual([]);
    expect(initializes, 'one shared connect').toBe(1);
  }, 15_000);

  it('a caller already aborted starts no connect, and a connect that fails after its caller left leaves no unhandled rejection', async () => {
    // A server that takes the connect (initialize) and holds it until cut: the reset a stopping mock leaves behind.
    // With no unhandledRejection handler in the server, one such rejection would end the process.
    let initializes = 0;
    let initSeen = deferred();
    const held: ServerResponse[] = [];
    const stub = await mcpStub((msg, res) => {
      if (msg.method !== 'initialize') return;
      initializes += 1;
      held.push(res);
      initSeen.resolve();
    });
    const cut = (): void => {
      for (const res of held.splice(0)) res.destroy();
    };
    const rejections: string[] = [];
    const onRejection = (reason: unknown): void => void rejections.push(reason instanceof Error ? reason.name : typeof reason);
    process.on('unhandledRejection', onRejection);
    cleanups.push(() => void process.off('unhandledRejection', onRejection));
    const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    const fetch = createSafeFetch({ allowHosts: [stub.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 10_000 });
    const logs = captureLogger();
    const clientFor = () => {
      const client = createRoleClient({ role: 'pms', url: stub.url, authHeader: null, fetch, log: logs.log, limits: { connectMs: 10_000 } });
      cleanups.push(() => client.close());
      return client;
    };

    // A caller already aborted: answered at once, and nothing reaches the server.
    expect(await within(2_000, clientFor().call('get_practice', {}, AbortSignal.abort())), 'a caller already aborted').toEqual({ ok: false, code: 'timeout' });
    await pause(500);
    cut();
    await pause(200);
    expect({ initializes, rejections }, 'a caller already aborted').toEqual({ initializes: 0, rejections: [] });

    // A caller that gives up while the connect is held; the connect then fails with nobody waiting on it.
    initSeen = deferred();
    const giving = new AbortController();
    const quitter = clientFor().call('get_practice', {}, giving.signal);
    expect(await within(2_000, initSeen.promise), 'the connect reached the server').toBeUndefined();
    giving.abort();
    expect(await within(2_000, quitter), 'the caller that left').toEqual({ ok: false, code: 'timeout' });
    cut();
    const failedConnects = (): number => logs.lines().filter((l) => l.msg === 'connector connect failed').length;
    for (let i = 0; i < 40 && failedConnects() === 0; i++) await pause(50);
    await pause(200);
    expect({ failedConnects: failedConnects(), initializes, rejections }, 'a connect that failed after its caller left').toEqual({
      failedConnects: 1,
      initializes: 1,
      rejections: [],
    });
  }, 15_000);

  it('a tool answer streamed past 2 MB ends promptly as blocked', async () => {
    const flood = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') return initialized(msg, res);
      // An event stream of comments, 4 MB in all: past 2 MB the safe fetch cuts it off.
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const pad = `: ${'x'.repeat(64 * 1024)}\n\n`;
      let writes = 0;
      const timer = setInterval(() => {
        if (res.destroyed || writes++ >= 64) clearInterval(timer);
        else res.write(pad);
      }, 2);
    });
    const fetch = createSafeFetch({ allowHosts: [flood.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: REQUEST_TIMEOUT_MS });
    const client = createRoleClient({ role: 'pms', url: flood.url, authHeader: null, fetch, log: captureLogger().log });
    cleanups.push(() => client.close());
    const started = performance.now();
    expect(await within(4_000, client.call('get_practice', {}))).toEqual({ ok: false, code: 'blocked' });
    expect(performance.now() - started).toBeLessThan(2_000);
  }, 10_000);

  it("a Test against a server that never answers reports timeout, before the runner's own limit", async () => {
    // One holds initialize; the other answers it and holds tools/list.
    const silent = await mcpStub(() => {});
    const listless = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') initialized(msg, res);
    });
    const db = tmpDb();
    cleanups.push(() => db.cleanup());
    const fetch = createSafeFetch({ allowHosts: [silent.hostPort, listless.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 10_000 });
    // Short limits keep the test quick. The call limit is long, so only the Test's own deadline can end the listing.
    const registry = createConnectorRegistry(
      { db: db.db, env: testEnv(), settingsKey: key, log: captureLogger().log },
      { fetch, limits: { connectMs: 200, callMs: 10_000, testMs: 400 } },
    );
    cleanups.push(() => registry.close());
    for (const [label, stub] of [['silent', silent], ['listless', listless]] as const) {
      const view = createIntegration(db.db, { kind: 'connector', provider: 'mcp', role: 'pms', name: `Stub ${label}`, config: { url: stub.url } });
      const started = performance.now();
      expect(await runIntegrationTester(mcpContractTester, view, () => null, 3_000), label).toEqual({ ok: false, errorClass: 'timeout' });
      expect(performance.now() - started, label).toBeLessThan(2_000);
    }
    // The real limits sit under the runner's, so a real Test reports timeout too.
    expect(CONNECTOR_LIMITS.connectMs).toBeLessThan(TEST_TIMEOUT_MS);
    expect(CONNECTOR_LIMITS.testMs).toBeLessThan(TEST_TIMEOUT_MS);
  }, 15_000);
});

describe('a refusal belongs to the request that drew it', () => {
  it('two calls in flight: the one whose answer floods past 2 MB is blocked, the other gets its real answer', async () => {
    const heldSeen = deferred();
    const release = deferred();
    const stub = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') return initialized(msg, res);
      if (msg.params?.name === 'list_providers') {
        heldSeen.resolve();
        void release.promise.then(() => toolError(msg, res, 'not_found'));
        return;
      }
      flood(res);
    });
    const fetch = createSafeFetch({ allowHosts: [stub.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: REQUEST_TIMEOUT_MS });
    const client = createRoleClient({ role: 'pms', url: stub.url, authHeader: null, fetch, log: captureLogger().log });
    cleanups.push(() => client.close());

    // The healthy call is held by the server until the other call has been refused.
    const healthy = client.call('list_providers', {});
    expect(await within(2_000, heldSeen.promise), 'the healthy call reached the server').toBeUndefined();
    const started = performance.now();
    const flooded = await within(4_000, client.call('get_practice', {}));
    const ms = performance.now() - started;
    release.resolve();
    expect(flooded, 'the flooding call').toEqual({ ok: false, code: 'blocked' });
    expect(ms, 'the flooding call').toBeLessThan(2_000);
    expect(await within(4_000, healthy), 'the healthy call').toEqual({ ok: false, code: 'not_found' });
  }, 15_000);

  it('two calls in flight: the one whose answer never starts times out, the other gets its real answer', async () => {
    const heldSeen = deferred();
    const release = deferred();
    const stub = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') return initialized(msg, res);
      if (msg.params?.name === 'list_providers') {
        heldSeen.resolve();
        void release.promise.then(() => toolError(msg, res, 'not_found'));
      }
      // Any other call is never answered.
    });
    // The silent call's requests get a short request limit; every other request a long one, so only it runs out.
    const short = createSafeFetch({ allowHosts: [stub.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 300 });
    const long = createSafeFetch({ allowHosts: [stub.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 10_000 });
    const fetch: FetchLike = (url, init) => (typeof init?.body === 'string' && init.body.includes('"get_practice"') ? short : long)(url, init);
    const client = createRoleClient({ role: 'pms', url: stub.url, authHeader: null, fetch, log: captureLogger().log });
    cleanups.push(() => client.close());

    const healthy = client.call('list_providers', {});
    expect(await within(2_000, heldSeen.promise), 'the healthy call reached the server').toBeUndefined();
    const started = performance.now();
    const silent = await within(4_000, client.call('get_practice', {}));
    const ms = performance.now() - started;
    release.resolve();
    expect(silent, 'the silent call').toEqual({ ok: false, code: 'timeout' });
    expect(ms, 'the silent call').toBeLessThan(2_000);
    expect(await within(4_000, healthy), 'the healthy call').toEqual({ ok: false, code: 'not_found' });
  }, 15_000);

  it("a cut of the SDK's event stream (GET) leaves the call in flight and the session alone", async () => {
    // The SDK's own stateful server, which serves the event stream; its tool answers once that stream has been cut.
    let initializes = 0;
    let gets = 0;
    const getCut = deferred();
    const sessions = new Map<string, StreamableHTTPServerTransport>();
    const http = createServer((req, res) => {
      void (async () => {
        if (req.method === 'GET') {
          gets += 1;
          res.on('close', () => getCut.resolve());
        }
        const sid = req.headers['mcp-session-id'];
        let transport = typeof sid === 'string' ? sessions.get(sid) : undefined;
        if (!transport) {
          // Only initialize comes without a session.
          initializes += 1;
          const server = new Server({ name: 'stateful', version: '1' }, { capabilities: { tools: {} } });
          server.setRequestHandler(CallToolRequestSchema, async () => {
            await getCut.promise;
            return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ code: 'not_found' }) }] };
          });
          const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id) => void sessions.set(id, created),
          });
          await server.connect(created);
          cleanups.push(() => server.close());
          transport = created;
        }
        await transport.handleRequest(req, res);
      })();
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          http.closeAllConnections();
          http.close(() => resolve());
        }),
    );
    const hostPort = `127.0.0.1:${(http.address() as AddressInfo).port}`;
    // The event stream reaches a short request limit; the calls' own requests have a long one.
    const short = createSafeFetch({ allowHosts: [hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 500 });
    const long = createSafeFetch({ allowHosts: [hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: 10_000 });
    const fetch: FetchLike = (url, init) => (init?.method === 'GET' ? short : long)(url, init);
    const client = createRoleClient({ role: 'pms', url: `http://${hostPort}/mcp`, authHeader: null, fetch, log: captureLogger().log });
    cleanups.push(() => client.close());

    expect(await within(4_000, client.call('get_practice', {})), 'the call in flight when the stream is cut').toEqual({ ok: false, code: 'not_found' });
    expect(gets, 'the event stream was opened').toBeGreaterThan(0);
    expect(await within(4_000, client.call('get_practice', {})), 'the next call').toEqual({ ok: false, code: 'not_found' });
    expect(initializes, 'sessions initialized').toBe(1);
  }, 15_000);

  it('after a refusal, an unrelated failure reports its own code', async () => {
    const heldSeen = deferred();
    const stub = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') return initialized(msg, res);
      // list_providers is held for good; any other call floods.
      if (msg.params?.name === 'list_providers') heldSeen.resolve();
      else flood(res);
    });
    const fetch = createSafeFetch({ allowHosts: [stub.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: REQUEST_TIMEOUT_MS });
    const client = createRoleClient({ role: 'pms', url: stub.url, authHeader: null, fetch, log: captureLogger().log });
    cleanups.push(() => client.close());

    // A call in flight during the refusal, ended later by its own caller.
    const caller = new AbortController();
    const aborted = client.call('list_providers', {}, caller.signal);
    expect(await within(2_000, heldSeen.promise), 'the held call reached the server').toBeUndefined();
    expect(await within(4_000, client.call('get_practice', {})), 'the refused call').toEqual({ ok: false, code: 'blocked' });
    caller.abort();
    expect(await within(2_000, aborted), 'an aborted call').toEqual({ ok: false, code: 'timeout' });

    // The server goes away: a call that cannot reach it, then a reconnect that fails.
    await stub.close();
    expect(await within(4_000, client.call('get_practice', {})), 'a call to a server that is gone').toEqual({ ok: false, code: 'unavailable' });
    expect(await within(4_000, client.call('get_practice', {})), 'a failed reconnect').toEqual({ ok: false, code: 'unavailable' });
  }, 15_000);
});

describe('a tools listing is bounded', () => {
  it('a Test against a server that pages forever ends inside its deadline as unavailable, after at most 51 requests', async () => {
    let lists = 0;
    const endless = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') return initialized(msg, res);
      lists += 1;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [], nextCursor: `page-${lists}` } }));
    });
    const db = tmpDb();
    cleanups.push(() => db.cleanup());
    const fetch = createSafeFetch({ allowHosts: [endless.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: REQUEST_TIMEOUT_MS });
    const registry = createConnectorRegistry({ db: db.db, env: testEnv(), settingsKey: key, log: captureLogger().log }, { fetch, limits: { testMs: 2_000 } });
    cleanups.push(() => registry.close());
    const view = createIntegration(db.db, { kind: 'connector', provider: 'mcp', role: 'pms', name: 'Stub endless', config: { url: endless.url } });
    expect(await within(3_000, runIntegrationTester(mcpContractTester, view, () => null, 10_000))).toEqual({ ok: false, errorClass: 'unavailable' });
    expect(lists, 'tools/list requests').toBeLessThanOrEqual(51);
  }, 15_000);

  it("a role client's listing past 1,000 tools fails as unavailable", async () => {
    // 600 tools a page, five pages: 3,000 tools in all.
    let lists = 0;
    const crowded = await mcpStub((msg, res) => {
      if (msg.method === 'initialize') return initialized(msg, res);
      lists += 1;
      const tools = Array.from({ length: 600 }, (_, i) => ({ name: `tool_${lists}_${i}`, inputSchema: { type: 'object' } }));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools, ...(lists < 5 ? { nextCursor: `page-${lists}` } : {}) } }));
    });
    const fetch = createSafeFetch({ allowHosts: [crowded.hostPort], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: REQUEST_TIMEOUT_MS });
    const client = createRoleClient({ role: 'pms', url: crowded.url, authHeader: null, fetch, log: captureLogger().log });
    cleanups.push(() => client.close());
    const listed = await within(4_000, client.listServerTools().then((tools) => ({ listed: tools.length }), (err: unknown) => err));
    expect(listed).toBeInstanceOf(ConnectorCallError);
    expect(listed).toMatchObject({ code: 'unavailable' });
    expect(lists, 'tools/list requests').toBeLessThanOrEqual(2);
  }, 15_000);
});
