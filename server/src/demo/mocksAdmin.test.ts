import { randomBytes } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { testEnv } from '../../test/helpers.js';
import { createMocksAdmin, MocksAdminError, MOCKS_ADMIN_TIMEOUT_MS } from './mocksAdmin.js';

// A node:http server stands in for the mocks process: it records each request and answers as scripted.
interface Hit {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}
interface Stub {
  url: string;
  hits: Hit[];
  close(): Promise<void>;
}

const servers: Stub[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

async function stub(answer: (hit: Hit, res: import('node:http').ServerResponse) => void): Promise<Stub> {
  const hits: Hit[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const hit = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      hits.push(hit);
      answer(hit, res);
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const s: Stub = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        for (const sock of sockets) sock.destroy();
        server.close(() => resolve());
      }),
  };
  servers.push(s);
  return s;
}

const json = (res: import('node:http').ServerResponse, status: number, body: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
// A stand-in made at run time, 48 characters.
const token = (): string => randomBytes(24).toString('hex');

describe('createMocksAdmin', () => {
  it('is null without MOCKS_URL or MOCKS_ADMIN_TOKEN', () => {
    expect(createMocksAdmin(testEnv({ MOCKS_URL: 'http://127.0.0.1:4100', MOCKS_ADMIN_TOKEN: undefined }))).toBeNull();
    expect(createMocksAdmin(testEnv({ MOCKS_URL: undefined, MOCKS_ADMIN_TOKEN: token() }))).toBeNull();
    expect(createMocksAdmin(testEnv({ MOCKS_URL: 'http://127.0.0.1:4100', MOCKS_ADMIN_TOKEN: token() }))).not.toBeNull();
    expect(MOCKS_ADMIN_TIMEOUT_MS).toBe(10_000);
  });

  it('sends the bearer token; a non-2xx is an error class; times out after 10 s', async () => {
    const secret = token();
    const s = await stub((hit, res) => {
      // The real mocks refuse any other token with 401; this body quotes what it was given, as a careless server might.
      if (hit.headers.authorization !== `Bearer ${secret}`) return json(res, 401, { error: `unauthorized ${hit.headers.authorization ?? ''}` });
      if (hit.path === '/admin/clock') return json(res, 200, { offset_ms: 5 });
      if (hit.path === '/admin/night/start') return json(res, 200, { ok: true });
      if (hit.path === '/admin/night/step') return json(res, 200, { fired: [{ id: 'sms_abc', rule: 'recall_yes_1' }] });
      return json(res, 200, { ok: true });
    });
    const admin = createMocksAdmin(testEnv({ MOCKS_URL: s.url, MOCKS_ADMIN_TOKEN: secret })) as NonNullable<ReturnType<typeof createMocksAdmin>>;

    await admin.setClock(-123_456);
    await admin.nightStart();
    expect(await admin.nightStep({ recall_refs: ['send_4', 'send_9'] })).toEqual({ fired: [{ id: 'sms_abc', rule: 'recall_yes_1' }] });
    await admin.reset();
    expect(s.hits.map((h) => [h.method, h.path])).toEqual([
      ['POST', '/admin/clock'],
      ['POST', '/admin/night/start'],
      ['POST', '/admin/night/step'],
      ['POST', '/admin/reset'],
    ]);
    // Every request carries the bearer token, and the clock's body is the offset.
    for (const h of s.hits) expect(h.headers.authorization, h.path).toBe(`Bearer ${secret}`);
    expect(JSON.parse(s.hits[0]?.body ?? '')).toEqual({ offset_ms: -123_456 });
    expect(s.hits[0]?.headers['content-type']).toContain('application/json');
    // The step's body is the recall refs, in the order they were given.
    expect(s.hits[2]?.body).toBe(JSON.stringify({ recall_refs: ['send_4', 'send_9'] }));
    expect(s.hits[2]?.headers['content-type']).toContain('application/json');

    // A wrong token makes the mocks answer 401: an error whose class names it, carrying neither the token nor the body.
    const other = token();
    const wrong = createMocksAdmin(testEnv({ MOCKS_URL: s.url, MOCKS_ADMIN_TOKEN: other })) as NonNullable<ReturnType<typeof createMocksAdmin>>;
    const err = await wrong.nightStart().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MocksAdminError);
    expect((err as MocksAdminError).constructor.name).toBe('MocksAdminError');
    expect((err as MocksAdminError).status).toBe(401);
    expect(JSON.stringify([(err as Error).message, (err as Error).name, String(err)])).not.toContain(other);
    expect(JSON.stringify([(err as Error).message, String(err)])).not.toContain('unauthorized');
  });

  it('nightStep posts its recall refs', async () => {
    const s = await stub((hit, res) => json(res, 200, hit.path === '/admin/night/step' ? { fired: [] } : { ok: true }));
    const admin = createMocksAdmin(testEnv({ MOCKS_URL: s.url, MOCKS_ADMIN_TOKEN: token() })) as NonNullable<ReturnType<typeof createMocksAdmin>>;
    await admin.nightStep({ recall_refs: ['send_12', 'send_7', 'send_300'] });
    await admin.nightStep({ recall_refs: [] });
    expect(s.hits.map((h) => [h.method, h.path, h.body])).toEqual([
      ['POST', '/admin/night/step', JSON.stringify({ recall_refs: ['send_12', 'send_7', 'send_300'] })],
      ['POST', '/admin/night/step', JSON.stringify({ recall_refs: [] })],
    ]);
    for (const h of s.hits) expect(h.headers['content-type']).toContain('application/json');
  });

  it('a 5xx, an answer it cannot read and a mocks process that is down are each a MocksAdminError', async () => {
    const secret = token();
    const s = await stub((hit, res) => {
      if (hit.path === '/admin/night/step') return json(res, 200, { fired: [{ id: 3 }] });
      if (hit.path === '/admin/night/start') return json(res, 409, { error: 'not_started' });
      return json(res, 500, { error: 'internal' });
    });
    const admin = createMocksAdmin(testEnv({ MOCKS_URL: s.url, MOCKS_ADMIN_TOKEN: secret })) as NonNullable<ReturnType<typeof createMocksAdmin>>;
    for (const call of [() => admin.setClock(0), () => admin.reset(), () => admin.nightStart(), () => admin.nightStep({ recall_refs: [] })]) {
      await expect(call()).rejects.toBeInstanceOf(MocksAdminError);
    }
    const status = await admin.setClock(0).catch((e: MocksAdminError) => e.status);
    expect(status).toBe(500);
    await s.close();
    const down = await admin.nightStart().catch((e: unknown) => e);
    expect(down).toBeInstanceOf(MocksAdminError);
    expect(String(down)).not.toContain(secret);
  });

  it('times out when the mocks do not answer', async () => {
    const secret = token();
    // Never answers: the request has to be cut off by the client's own limit.
    const s = await stub(() => undefined);
    const admin = createMocksAdmin(testEnv({ MOCKS_URL: s.url, MOCKS_ADMIN_TOKEN: secret }), { timeoutMs: 300 }) as NonNullable<ReturnType<typeof createMocksAdmin>>;
    const started = Date.now();
    const err = await admin.nightStep({ recall_refs: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MocksAdminError);
    expect((err as MocksAdminError).code).toBe('timeout');
    expect(Date.now() - started).toBeGreaterThanOrEqual(250); // a lower bound: it did wait for its limit
    expect(String(err)).not.toContain(secret);
  });
});
