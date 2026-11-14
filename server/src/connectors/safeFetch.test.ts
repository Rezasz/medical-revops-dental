import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Socket, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkConnectorUrl, createSafeFetch, isBlockedAddress, pinnedLookup, UnsafeRequestError, type SafeFetchPolicy } from './safeFetch.js';

interface TestServer {
  port: number;
  hostPort: string;
  url: string;
  /** requests this server has received */
  received: number;
}

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

/** A server on 127.0.0.1 and a free port, or on the given loopback address and port. */
async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void, at: { host?: string; port?: number } = {}): Promise<TestServer> {
  const state = { received: 0 };
  const server = createServer((req, res) => {
    state.received += 1;
    handler(req, res);
  });
  servers.push(server);
  const host = at.host ?? '127.0.0.1';
  await new Promise<void>((resolve) => server.listen(at.port ?? 0, host, () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    hostPort: `${host}:${port}`,
    url: `http://${host}:${port}`,
    get received() {
      return state.received;
    },
  };
}

const policy = (over: Partial<SafeFetchPolicy> = {}): SafeFetchPolicy => ({
  allowHosts: [],
  maxResponseBytes: 2 * 1024 * 1024,
  timeoutMs: 5_000,
  // No test reaches real DNS: a name that is not mapped here resolves to nothing.
  lookup: async () => [],
  ...over,
});

/**
 * The block reason a promise rejects with; 'none' when it resolves, the class of any other error, or 'hung' when it
 * has not settled after 3 s (so a missing limit fails an assertion here instead of timing the test out).
 */
async function reasonOf(work: () => Promise<unknown>): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve('hung'), 3_000);
  });
  const settled = work().then(
    () => 'none',
    (err: unknown) => (err instanceof UnsafeRequestError ? err.reason : `other:${err instanceof Error ? err.constructor.name : typeof err}`),
  );
  try {
    return await Promise.race([settled, hung]);
  } finally {
    clearTimeout(timer);
  }
}

/** The error code (ECONNREFUSED, …) a promise rejects with, else what reasonOf says. */
async function errorCodeOf(work: () => Promise<unknown>): Promise<string> {
  let code: string | null = null;
  const reason = await reasonOf(() =>
    work().catch((err: unknown) => {
      const c = (err as { code?: unknown } | null)?.code;
      if (typeof c === 'string') code = c;
      throw err;
    }),
  );
  return code ?? reason;
}

/** The status and body of a response that should come through, or why it did not. */
async function answer(work: () => Promise<Response>): Promise<{ status: number; body: string } | string> {
  let out: { status: number; body: string } | null = null;
  const reason = await reasonOf(async () => {
    const res = await work();
    out = { status: res.status, body: await res.text() };
  });
  return out ?? reason;
}

const urlReason = (raw: string): Promise<string> => reasonOf(async () => checkConnectorUrl(raw));

describe('connector URL safety', () => {
  it('only http and https, and no credentials in the URL', async () => {
    for (const raw of ['file:///etc/passwd', 'ftp://files.example.com/x', 'data:text/plain,hello', 'gopher://gopher.example.com/', 'javascript:alert(1)', 'not a url']) {
      expect(await urlReason(raw), raw).toBe('scheme');
    }
    for (const raw of ['http://u:p@connector.example.com/', 'https://user@connector.example.com/mcp', 'http://:secret@connector.example.com/']) {
      expect(await urlReason(raw), raw).toBe('credentials');
    }
    expect(checkConnectorUrl('https://connector.example.com/mcp').href).toBe('https://connector.example.com/mcp');
    expect(checkConnectorUrl('http://connector.example.com:8080/mcp').port).toBe('8080');
    // The fetch refuses them too, before any lookup.
    let looked = 0;
    const f = createSafeFetch(policy({ lookup: async () => (looked++, ['8.8.8.8']) }));
    expect(await reasonOf(() => f('file:///etc/passwd'))).toBe('scheme');
    expect(await reasonOf(() => f('http://u:p@connector.example.com/'))).toBe('credentials');
    expect(looked).toBe(0);
  });

  it('blocked addresses are refused in every form', async () => {
    const blocked = [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '100.127.255.255',
      '0.0.0.0',
      '0.1.2.3',
      '255.255.255.255',
      '224.0.0.1',
      '239.255.255.250',
      '::1',
      '::',
      'fe80::1',
      'febf::1',
      'fc00::1',
      'fdff::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      '::ffff:a9fe:a9fe',
      '::127.0.0.1',
      '0:0:0:0:0:ffff:192.168.1.1',
      '64:ff9b::127.0.0.1',
      '64:ff9b::a9fe:a9fe',
      '2002:7f00:1::1',
      'fec0::1',
      'fe80::1%eth0',
      'not an address',
      // SIIT (IPv4-translated, ::ffff:0:0/96), whatever IPv4 address it carries
      '::ffff:0:7f00:1',
      '::ffff:0:127.0.0.1',
      '::ffff:0:808:808',
      // local-use NAT64 (64:ff9b:1::/48), whatever it carries
      '64:ff9b:1::1',
      '64:ff9b:1:ffff:ffff:ffff:808:808',
      // benchmarking (198.18.0.0/15) and IETF protocol assignments (192.0.0.0/24)
      '198.18.0.1',
      '198.19.255.255',
      '192.0.0.1',
      '192.0.0.255',
      '::ffff:198.18.0.1',
    ];
    for (const ip of blocked) expect.soft(isBlockedAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '2606:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::1', '198.17.255.255', '198.20.0.1', '192.0.1.1', '191.255.255.255', '64:ff9b:2::1']) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }

    // A literal address in any spelling the URL parser understands is checked as the address it means, with no lookup.
    let looked = 0;
    const f = createSafeFetch(policy({ lookup: async () => (looked++, ['8.8.8.8']) }));
    for (const raw of [
      'http://127.0.0.1/',
      'http://2130706433/',
      'http://0x7f.0.0.1/',
      'http://017700000001/',
      'http://127.1/',
      'http://[::1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[::ffff:7f00:1]:4100/mcp',
      'http://169.254.169.254/latest/meta-data/',
    ]) {
      expect(await reasonOf(() => f(raw)), raw).toBe('address');
    }
    expect(looked).toBe(0);
  });

  it('the pinned lookup answers after it returns, in both call forms', async () => {
    // net emits a synchronous connect failure (EHOSTUNREACH) on the next tick, before http.request listens for errors:
    // a lookup that answers synchronously turns it into an uncaught error that ends the process.
    for (const all of [false, true]) {
      const answers: unknown[][] = [];
      pinnedLookup('2001:db8::1')('v6only.example', { all }, (...args: unknown[]) => answers.push(args));
      expect(answers, `all: ${all}, answered synchronously`).toEqual([]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(answers, `all: ${all}`).toEqual([all ? [null, [{ address: '2001:db8::1', family: 6 }]] : [null, '2001:db8::1', 6]]);
    }
  });

  it('a name that resolves to a blocked address is refused at connect time', async () => {
    const target = await serve((_req, res) => res.end('reached'));
    const answers: Record<string, string[]> = {
      'connector.example': ['127.0.0.1'],
      'mixed.example': ['127.0.0.1', '10.0.0.1'],
      'empty.example': [],
    };
    const f = createSafeFetch(policy({ lookup: async (host) => answers[host] ?? [] }));
    expect(await reasonOf(() => f(`http://connector.example:${target.port}/mcp`))).toBe('address');
    expect(await reasonOf(() => f(`http://mixed.example:${target.port}/mcp`))).toBe('address');
    expect(await reasonOf(() => f(`http://empty.example:${target.port}/mcp`))).toBe('address');
    expect(target.received).toBe(0);
  });

  it('an allowlisted host may be internal', async () => {
    const target = await serve((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ method: req.method, path: req.url, auth: req.headers.authorization ?? null }));
    });
    const lookup = async (host: string) => (host === 'connector.example' ? ['127.0.0.1'] : []);
    // host:port compared case-insensitively, the port defaulted by scheme.
    const f = createSafeFetch(policy({ allowHosts: [target.hostPort, `connector.example:${target.port}`], lookup }));
    const res = await answer(() => f(`${target.url}/mcp?x=1`, { method: 'POST', headers: { authorization: 'Bearer stand-in' }, body: '{}' }));
    expect(res).toEqual({ status: 200, body: JSON.stringify({ method: 'POST', path: '/mcp?x=1', auth: 'Bearer stand-in' }) });
    const named = await answer(() => f(`http://Connector.Example:${target.port}/mcp`));
    expect(named).toMatchObject({ status: 200 });
    // Another port on the same host is not on the list.
    const other = createSafeFetch(policy({ allowHosts: [`127.0.0.1:${target.port + 1}`] }));
    expect(await reasonOf(() => other(`${target.url}/mcp`))).toBe('address');
    expect(target.received).toBe(2);
  });

  it('redirects are not followed', async () => {
    const elsewhere = await serve((_req, res) => res.end('elsewhere'));
    const redirecting = await serve((_req, res) => {
      res.statusCode = 302;
      res.setHeader('location', `${elsewhere.url}/mcp`);
      res.end();
    });
    // Both are allowlisted, so only the redirect rule can stop it.
    const f = createSafeFetch(policy({ allowHosts: [redirecting.hostPort, elsewhere.hostPort] }));
    expect(await reasonOf(() => f(`${redirecting.url}/mcp`, { method: 'POST', body: '{}' }))).toBe('redirect');
    expect(await reasonOf(() => f(`${redirecting.url}/mcp`, { redirect: 'follow' }))).toBe('redirect');
    expect(redirecting.received).toBe(2);
    expect(elsewhere.received).toBe(0);
  });

  it('a response over 2 MB is cut off', async () => {
    const MB2 = 2 * 1024 * 1024;
    const sizes: Record<string, number> = { '/exact': MB2, '/over': MB2 + 1 };
    const target = await serve((req, res) => {
      const size = sizes[req.url ?? ''] ?? 0;
      if (req.headers['x-declare'] === 'yes') res.setHeader('content-length', String(size));
      // Chunked, so only counting the bytes can stop it.
      const chunk = Buffer.alloc(64 * 1024, 0x61);
      let sent = 0;
      const pump = (): void => {
        while (sent < size) {
          const piece = chunk.subarray(0, Math.min(chunk.length, size - sent));
          sent += piece.length;
          if (!res.write(piece)) {
            res.once('drain', pump);
            return;
          }
        }
        res.end();
      };
      pump();
    });
    const f = createSafeFetch(policy({ allowHosts: [target.hostPort] }));
    const exact = await answer(() => f(`${target.url}/exact`));
    expect(typeof exact === 'string' ? exact : exact.body.length).toBe(MB2);
    expect(await reasonOf(async () => (await f(`${target.url}/over`)).arrayBuffer())).toBe('too_large');
    // A declared length over the cap is refused before the body is read.
    expect(await reasonOf(() => f(`${target.url}/over`, { headers: { 'x-declare': 'yes' } }))).toBe('too_large');
  });

  it('a slow response times out', async () => {
    const target = await serve((req, res) => {
      if (req.url === '/stall-body') res.writeHead(200, { 'content-type': 'text/plain' }).write('partial');
      // Otherwise it never answers.
    });
    const f = createSafeFetch(policy({ allowHosts: [target.hostPort], timeoutMs: 50 }));
    const started = Date.now();
    expect(await reasonOf(() => f(`${target.url}/never`))).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await reasonOf(async () => (await f(`${target.url}/stall-body`)).text())).toBe('timeout');
  });
});

// FD-83: up to the first four resolved addresses are tried in turn, the next only after a connect that failed before
// any request byte was written. Every resolved address is checked first, whichever are tried.
describe('safeFetch addresses', () => {
  const NAME = 'connector.example';
  const resolving = (addresses: string[]) => async (host: string) => (host === NAME ? addresses : []);

  it('tries the next checked address when the first refuses', async () => {
    const target = await serve((_req, res) => res.end('second'));
    // 127.0.0.2 has nothing listening on the port: its connect is refused.
    const f = createSafeFetch(policy({ allowHosts: [`${NAME}:${target.port}`], lookup: resolving(['127.0.0.2', '127.0.0.1']) }));
    expect(await answer(() => f(`http://${NAME}:${target.port}/mcp`, { method: 'POST', body: '{}' }))).toEqual({ status: 200, body: 'second' });
    expect(target.received).toBe(1);
  });

  it('never tries past a written request', async () => {
    // The first address takes the request and drops the connection; the second would answer.
    const first = await serve((req) => req.socket.destroy());
    const second = await serve((_req, res) => res.end('second'), { host: '127.0.0.2', port: first.port });
    const f = createSafeFetch(policy({ allowHosts: [`${NAME}:${first.port}`], lookup: resolving(['127.0.0.1', '127.0.0.2']) }));
    expect(await errorCodeOf(() => f(`http://${NAME}:${first.port}/mcp`, { method: 'POST', body: '{}' }))).toBe('ECONNRESET');
    expect(first.received).toBe(1);
    expect(second.received).toBe(0);
  });

  it('one blocked address in the answer refuses before any connect', async () => {
    // Every connect is refused here, on this machine: no packet leaves it whatever the fetch tries.
    let connects = 0;
    const spy = vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (this: Socket) {
      connects += 1;
      process.nextTick(() => this.destroy(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
      return this;
    } as unknown as Socket['connect']);
    try {
      // Documentation addresses (RFC 5737), which isBlockedAddress lets through.
      const pub = ['203.0.113.10', '203.0.113.11', '203.0.113.12', '203.0.113.13'];
      for (const answerOf of [
        [pub[0]!, '10.0.0.1'],
        ['169.254.169.254', pub[0]!],
        [...pub, '127.0.0.1'], // the fifth, which is never tried, is checked too
      ]) {
        const f = createSafeFetch(policy({ lookup: resolving(answerOf) }));
        expect(await reasonOf(() => f(`http://${NAME}/mcp`)), answerOf.join(' ')).toBe('address');
      }
      expect(connects).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('gives up after four', async () => {
    const target = await serve((_req, res) => res.end('reached'));
    const refused = ['127.0.0.2', '127.0.0.3', '127.0.0.4', '127.0.0.5'];
    const allowHosts = [`${NAME}:${target.port}`];
    const url = `http://${NAME}:${target.port}/mcp`;
    // Fourth in the answer: reached.
    const fourth = createSafeFetch(policy({ allowHosts, lookup: resolving([...refused.slice(0, 3), '127.0.0.1']) }));
    expect(await answer(() => fourth(url))).toEqual({ status: 200, body: 'reached' });
    // Fifth: never tried, and the error is the fourth's.
    const fifth = createSafeFetch(policy({ allowHosts, lookup: resolving([...refused, '127.0.0.1']) }));
    expect(await errorCodeOf(() => fifth(url))).toBe('ECONNREFUSED');
    expect(target.received).toBe(1);
  });
});
