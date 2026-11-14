// URL safety for every outbound connector request (spec §6.2): the MCP transport's fetch. A connector URL is typed by
// an admin, so it must not become a way to reach the server's own network: only http(s) without credentials, only
// public addresses unless the host:port is allowlisted, the connection pinned to the address that was checked, no
// redirects, a size cap and a time limit. node:http and node:https only, no new dependency.

import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, isIPv4, type LookupFunction } from 'node:net';

export type { FetchLike };

export type BlockReason = 'scheme' | 'credentials' | 'address' | 'redirect' | 'too_large' | 'timeout';

/** A connector request this module refused or cut off. The message names the reason only, never the URL. */
export class UnsafeRequestError extends Error {
  override name = 'UnsafeRequestError';
  constructor(readonly reason: BlockReason) {
    super(`connector request blocked: ${reason}`);
  }
}

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const REQUEST_TIMEOUT_MS = 20_000;
/** A name's resolved addresses tried in turn, at most. */
const MAX_ADDRESS_TRIES = 4;
/** The connect failures after which the next address is tried: the socket never opened, so nothing reached the host. */
const CONNECT_FAILURES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL']);

// ------------------------------------------------------------------------------------------------ addresses

function ipv4Number(ip: string): number | null {
  if (!isIPv4(ip)) return null;
  return ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
}

/** IPv4 ranges no connector may reach: [first address, prefix length]. */
const BLOCKED_V4: readonly [string, number][] = [
  ['0.0.0.0', 8], // "this network", 0.0.0.0 included
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, 255.255.255.255 broadcast included
];
const BLOCKED_V4_RANGES = BLOCKED_V4.map(([base, bits]) => ({ base: ipv4Number(base) ?? 0, size: 2 ** (32 - bits) }));

function blockedV4(n: number): boolean {
  return BLOCKED_V4_RANGES.some((r) => n >= r.base && n < r.base + r.size);
}

/** The eight 16-bit groups of an IPv6 address (a zone id dropped, a trailing dotted IPv4 read), or null. */
function ipv6Groups(raw: string): number[] | null {
  const ip = raw.split('%')[0] ?? '';
  if (isIP(ip) !== 6) return null;
  // A trailing dotted IPv4 ("::ffff:127.0.0.1") becomes its two hex groups ("::ffff:7f00:1").
  const text = ip.replace(/(\d+\.\d+\.\d+\.\d+)$/, (dotted) => {
    const v4 = ipv4Number(dotted) ?? 0;
    return `${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
  });
  const [head = '', rest] = text.split('::') as [string, string | undefined];
  const parse = (s: string): number[] => (s === '' ? [] : s.split(':').map((g) => parseInt(g, 16)));
  const front = parse(head);
  const back = rest === undefined ? [] : parse(rest);
  const fill = 8 - front.length - back.length;
  if (rest === undefined && fill !== 0) return null;
  const groups = [...front, ...Array<number>(Math.max(fill, 0)).fill(0), ...back];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

const v4Of = (hi: number, lo: number): number => hi * 65536 + lo;

/**
 * True for any address a connector must not reach: loopback, private, link-local, CGNAT, unique-local, multicast,
 * broadcast, unspecified, 0.0.0.0/8, benchmarking and IETF protocol assignments, and every IPv6 form that carries one of
 * those IPv4 addresses (mapped, compatible, NAT64, 6to4); SIIT and local-use NAT64 whatever they carry. Anything that is
 * not an IP address is blocked too.
 */
export function isBlockedAddress(ip: string): boolean {
  const v4 = ipv4Number(ip);
  if (v4 !== null) return blockedV4(v4);
  const g = ipv6Groups(ip);
  if (!g) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const zeroTo = (n: number): boolean => g.slice(0, n).every((x) => x === 0);
  if (zeroTo(8)) return true; // ::
  if (zeroTo(7) && g7 === 1) return true; // ::1
  if (zeroTo(5) && g5 === 0xffff) return blockedV4(v4Of(g6, g7)); // ::ffff:a.b.c.d, mapped
  if (zeroTo(6)) return blockedV4(v4Of(g6, g7)); // ::a.b.c.d, compatible
  if (zeroTo(4) && g4 === 0xffff && g5 === 0) return true; // ::ffff:0:0/96, SIIT (IPv4-translated)
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return blockedV4(v4Of(g6, g7)); // NAT64
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return true; // 64:ff9b:1::/48, local-use NAT64
  if (g0 === 0x2002) return blockedV4(v4Of(g1, g2)); // 6to4
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true; // site-local fec0::/10, deprecated
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
  if ((g0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
  return false;
}

// ------------------------------------------------------------------------------------------------ URLs

/** An http(s) URL with no user or password in it, else UnsafeRequestError. Anything unparseable is a scheme refusal. */
export function checkConnectorUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeRequestError('scheme');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UnsafeRequestError('scheme');
  if (url.username !== '' || url.password !== '') throw new UnsafeRequestError('credentials');
  return url;
}

/** host:port as the allowlist writes it: the host lower-cased (IPv6 in brackets), the port defaulted by scheme. */
export function hostPortOf(url: URL): string {
  return `${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
}

// ------------------------------------------------------------------------------------------------ fetch

export interface SafeFetchPolicy {
  /** host:port entries that may be internal (compared case-insensitively) */
  allowHosts: readonly string[];
  maxResponseBytes: number;
  timeoutMs: number;
  /** resolver seam for tests; default: node:dns lookup, all addresses */
  lookup?: (host: string) => Promise<string[]>;
}

async function systemLookup(host: string): Promise<string[]> {
  return (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);
}

async function bodyBytes(body: RequestInit['body']): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  return Buffer.from(await new Response(body).arrayBuffer());
}

function responseHeaders(res: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  }
  return headers;
}

/**
 * http.request's `lookup`, pinned: whatever the name resolves to now, the socket goes to the address that was checked.
 * It answers on a later tick, as a real lookup does. Answered synchronously, a connect that fails at once (EHOSTUNREACH,
 * ENETUNREACH) emits its error before http.request listens for it, and the uncaught error ends the process.
 */
export function pinnedLookup(address: string): LookupFunction {
  const family = isIP(address);
  return (_hostname, options, callback) => {
    process.nextTick(() => {
      if (options.all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    });
  };
}

/** Statuses a Response may not carry a body with. */
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

/** One address's try: whether its socket opened, after which the request may have reached the host. */
interface Attempt {
  connected: boolean;
}

/** The next address may be tried only after a connect that failed before the socket opened: no request byte was sent. */
function mayTryNext(err: unknown, attempt: Attempt): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return !attempt.connected && typeof code === 'string' && CONNECT_FAILURES.has(code);
}

/**
 * The MCP SDK's fetch for connector requests. Unless the URL's host:port is allowlisted, every address its host
 * resolves to must pass isBlockedAddress before any connect, and each socket connects to the address that was checked
 * (the `lookup` option of http.request), so a DNS answer that changes between check and connect cannot reach a blocked
 * address. Up to the first MAX_ADDRESS_TRIES addresses are tried in resolver order, the next only after a connect
 * failure (mayTryNext), all inside the one timeoutMs; the error after the last try is that try's.
 */
export function createSafeFetch(policy: SafeFetchPolicy): FetchLike {
  const allowed = new Set(policy.allowHosts.map((h) => h.trim().toLowerCase()));
  const resolve = policy.lookup ?? systemLookup;

  return async (input, init = {}) => {
    const startedMs = performance.now();
    const url = checkConnectorUrl(typeof input === 'string' ? input : input.href);
    const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
    const internalOk = allowed.has(hostPortOf(url));
    let tries: string[];
    if (isIP(host) !== 0) {
      if (!internalOk && isBlockedAddress(host)) throw new UnsafeRequestError('address');
      tries = [host];
    } else {
      const addresses = await resolve(host);
      if (addresses.length === 0) throw new UnsafeRequestError('address');
      if (!internalOk && addresses.some((a) => isBlockedAddress(a))) throw new UnsafeRequestError('address');
      tries = addresses.slice(0, MAX_ADDRESS_TRIES);
    }
    const body = await bodyBytes(init.body);
    for (let i = 0; ; i++) {
      const attempt: Attempt = { connected: false };
      const leftMs = policy.timeoutMs - (performance.now() - startedMs);
      if (leftMs <= 0) throw new UnsafeRequestError('timeout');
      try {
        return await send(url, host, tries[i] ?? '', init, body, { ...policy, timeoutMs: leftMs }, attempt);
      } catch (err) {
        if (i + 1 >= tries.length || !mayTryNext(err, attempt)) throw err;
      }
    }
  };
}

function send(
  url: URL,
  host: string,
  address: string,
  init: RequestInit,
  body: Buffer | undefined,
  policy: SafeFetchPolicy,
  attempt: Attempt,
): Promise<Response> {
  return new Promise<Response>((resolvePromise, rejectPromise) => {
    const signal = init.signal ?? undefined;
    if (signal?.aborted) {
      rejectPromise(signal.reason);
      return;
    }
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    headers.host = url.host;
    if (body && headers['content-length'] === undefined) headers['content-length'] = String(body.length);

    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request({
      protocol: url.protocol,
      hostname: host,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method: (init.method ?? 'GET').toUpperCase(),
      headers,
      lookup: pinnedLookup(address),
      agent: false,
      ...(url.protocol === 'https:' && isIP(host) === 0 ? { servername: host } : {}),
    });

    let responded = false;
    let finished = false;
    let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
    const timer = setTimeout(() => fail(new UnsafeRequestError('timeout')), policy.timeoutMs);
    const onAbort = (): void => fail(signal?.reason ?? new Error('aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });

    function settle(): void {
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    function fail(err: unknown): void {
      if (finished) return;
      settle();
      req.destroy();
      if (!responded) rejectPromise(err);
      else {
        try {
          stream?.error(err);
        } catch {
          // already closed or errored
        }
      }
    }

    // Once the socket opens, the request is written to it: from then on this address is never left for the next.
    req.on('socket', (socket) => {
      if (!socket.connecting) attempt.connected = !socket.destroyed;
      else socket.once('connect', () => (attempt.connected = true));
    });
    req.on('error', (err) => fail(err));
    req.on('response', (res) => {
      const status = res.statusCode ?? 0;
      // Never followed: the next hop would skip every check above.
      if (status >= 300 && status < 400) return fail(new UnsafeRequestError('redirect'));
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > policy.maxResponseBytes) return fail(new UnsafeRequestError('too_large'));
      let total = 0;
      const readable = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          res.on('data', (chunk: Buffer) => {
            if (finished) return;
            total += chunk.length;
            if (total > policy.maxResponseBytes) return fail(new UnsafeRequestError('too_large'));
            controller.enqueue(new Uint8Array(chunk));
          });
          res.on('end', () => {
            if (finished) return;
            settle();
            controller.close();
          });
          res.on('error', (err) => fail(err));
        },
        cancel() {
          if (finished) return;
          settle();
          req.destroy();
        },
      });
      let response: Response;
      try {
        response = new Response(NULL_BODY.has(status) ? null : readable, { status, statusText: res.statusMessage ?? '', headers: responseHeaders(res) });
      } catch (err) {
        return fail(err);
      }
      responded = true;
      resolvePromise(response);
    });
    req.end(body);
  });
}
