// A role's client (spec §6.2): calls only the tools the role contract names, with arguments parsed by the tool's input
// schema before anything is sent, and results parsed by its output schema before the app sees them. Connects lazily
// over Streamable HTTP through the safe fetch, and after a failed connect waits 1 s doubling to 60 s before the next try.
// Logs carry the role, the tool, the code or error class and the duration: never the URL, the auth header, arguments
// or results (results hold patient data).

import { AsyncLocalStorage } from 'node:async_hooks';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Logger } from '../deps.js';
import { realNowMs } from '../lib/clock.js';
import { roleTool, type ConnectorRole, type ToolInput, type ToolName, type ToolOutput } from './roles.js';
import { REQUEST_TIMEOUT_MS, UnsafeRequestError, type FetchLike } from './safeFetch.js';

export type ConnectorErrorCode = 'unavailable' | 'not_found' | 'invalid_args' | 'conflict' | 'bad_output' | 'not_allowed' | 'timeout' | 'blocked';
export type ConnectorResult<T> = { ok: true; value: T } | { ok: false; code: ConnectorErrorCode };

export interface RoleClient<R extends ConnectorRole> {
  call<N extends ToolName<R>>(tool: N, args: ToolInput<R, N>, signal?: AbortSignal): Promise<ConnectorResult<ToolOutput<R, N>>>;
  listServerTools(signal?: AbortSignal): Promise<{ name: string; inputSchema: unknown }[]>;
}

export interface ClosableRoleClient<R extends ConnectorRole> extends RoleClient<R> {
  close(): Promise<void>;
}

export interface RoleClientOptions<R extends ConnectorRole> {
  role: R;
  url: string;
  /** the whole Authorization header value, e.g. "Bearer …"; null sends none */
  authHeader: string | null;
  fetch: FetchLike;
  log: Logger;
  /** delay before the next connect after the given number of failures (0-based); default 1 s doubling up to 60 s */
  backoffMs?: (attempt: number) => number;
  /** default CLIENT_LIMITS */
  limits?: Partial<ClientLimits>;
  /** the contract tools the Integrations screen allows (integrations/tools.ts); null or absent: never synced, all allowed */
  allowed?: ReadonlySet<string> | null;
}

export interface ClientLimits {
  /** connect (initialize) */
  connectMs: number;
  /** one request after the connect: a tool call, a page of tools/list */
  callMs: number;
}

/** What listServerTools throws: the connector error code only. */
export class ConnectorCallError extends Error {
  override name = 'ConnectorCallError';
  constructor(readonly code: ConnectorErrorCode) {
    super(`connector call failed: ${code}`);
  }
}

export const CLIENT_LIMITS: ClientLimits = {
  // Under the integration Test's 15 s limit (TEST_TIMEOUT_MS), so a Test against a silent server reports timeout.
  connectMs: 10_000,
  // A little over the fetch limit, so a request whose response stream stalls still ends.
  callMs: REQUEST_TIMEOUT_MS + 5_000,
};
// A tools listing stops here and fails as unavailable: a server that pages forever would otherwise hold a Test to its
// deadline, and every page it answered would leave the SDK an abort listener on the Test's signal.
const MAX_LIST_PAGES = 50;
const MAX_LISTED_TOOLS = 1_000;
const defaultBackoff = (attempt: number): number => Math.min(1000 * 2 ** attempt, 60_000);
/** The codes a mock (and a well-behaved connector) puts on a tool error; any other failure is unavailable. */
const TOOL_ERROR_CODES: ReadonlySet<string> = new Set(['not_found', 'invalid_args', 'conflict', 'unavailable']);

/** The UnsafeRequestError behind an error, through its causes. */
function unsafeOf(err: unknown): UnsafeRequestError | null {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current instanceof UnsafeRequestError) return current;
    current = current instanceof Error ? current.cause : null;
  }
  return null;
}

function classOf(err: unknown): string {
  try {
    return err instanceof Error ? err.constructor.name : typeof err;
  } catch {
    return 'unknown';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function textOf(result: CallToolResult): string {
  const content = Array.isArray(result.content) ? result.content : [];
  return content.map((c) => (c.type === 'text' ? c.text : '')).join('');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** One call's (or one listing's) requests, and the refusal that hit a response to one of them. */
interface CallScope {
  refusal: UnsafeRequestError | null;
  /** aborted on that refusal, which ends the call at once */
  readonly stop: AbortController;
  /** the caller's signal joined with `stop`: what the SDK gets */
  readonly signal: AbortSignal;
}

/**
 * The fetch, with a response body watched when `listenerFor` names who hears its refusal: when the safe fetch cuts the
 * body off (too large, too slow), that listener hears it at once. The SDK reports a broken event stream as a plain
 * Error that drops the cause, so the refusal would otherwise go unseen and the request wait for its time limit.
 */
function watchRefusals(fetch: FetchLike, listenerFor: (init: RequestInit | undefined) => ((unsafe: UnsafeRequestError) => void) | null): FetchLike {
  return async (url, init) => {
    const onRefused = listenerFor(init);
    const res = await fetch(url, init);
    if (!onRefused || !res.body) return res;
    const reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (err) {
          const unsafe = unsafeOf(err);
          if (unsafe) onRefused(unsafe);
          controller.error(err);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

/**
 * The work, or the caller's abort, whichever comes first (PM consult 16). A caller that gives up stops waiting at once;
 * the work goes on for whoever else waits on it.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(signal.reason as unknown);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason as unknown);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** The tool's answer: its structuredContent, else its text parsed as JSON. */
function payloadOf(result: CallToolResult): unknown {
  return isRecord(result.structuredContent) ? result.structuredContent : parseJson(textOf(result));
}

function toolErrorCode(result: CallToolResult): ConnectorErrorCode {
  const body = isRecord(result.structuredContent) ? result.structuredContent : parseJson(textOf(result));
  const code = isRecord(body) ? body.code : undefined;
  return typeof code === 'string' && TOOL_ERROR_CODES.has(code) ? (code as ConnectorErrorCode) : 'unavailable';
}

export function createRoleClient<R extends ConnectorRole>(opts: RoleClientOptions<R>): ClosableRoleClient<R> {
  const { role, log } = opts;
  const backoffMs = opts.backoffMs ?? defaultBackoff;
  const CONNECT_TIMEOUT_MS = opts.limits?.connectMs ?? CLIENT_LIMITS.connectMs;
  const CALL_TIMEOUT_MS = opts.limits?.callMs ?? CLIENT_LIMITS.callMs;
  let client: Client | null = null;
  let connecting: Promise<Client> | null = null;
  let failures = 0;
  let retryAt = 0;
  let closed = false;
  // Each call and each listing sends its requests inside a scope of its own, so a refusal reaches only the work whose
  // request drew it. The connect runs outside any scope.
  const calls = new AsyncLocalStorage<CallScope>();

  function newScope(signal: AbortSignal | undefined): CallScope {
    const stop = new AbortController();
    return { refusal: null, stop, signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal };
  }

  /** `refusal` is the one that hit this work's own request, if any: never another call's. */
  function codeOf(err: unknown, signal?: AbortSignal, refusal: UnsafeRequestError | null = null): ConnectorErrorCode {
    const unsafe = unsafeOf(err) ?? refusal;
    if (unsafe) return unsafe.reason === 'timeout' ? 'timeout' : 'blocked';
    if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) return 'timeout';
    if (signal?.aborted) return 'timeout';
    return 'unavailable';
  }

  /** Forget a client whose connection is gone; the next call connects again. */
  function drop(c: Client): void {
    if (client !== c) return;
    client = null;
    void c.close().catch(() => {});
  }

  async function open(): Promise<Client> {
    const c = new Client({ name: 'medical-revops', version: '1.0.0' });
    // A refusal of a response ends the call that sent the request, and nothing else: the connection stays. The SDK's
    // own event stream (GET) belongs to no call; the SDK reopens it.
    const listenerFor = (init: RequestInit | undefined): ((unsafe: UnsafeRequestError) => void) | null => {
      if (init?.method !== 'POST') return null;
      const scope = calls.getStore();
      if (!scope) return null;
      return (unsafe) => {
        scope.refusal ??= unsafe;
        scope.stop.abort();
      };
    };
    const transport = new StreamableHTTPClientTransport(new URL(opts.url), {
      fetch: watchRefusals(opts.fetch, listenerFor),
      ...(opts.authHeader ? { requestInit: { headers: { authorization: opts.authHeader } } } : {}),
    });
    try {
      await c.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    } catch (err) {
      await c.close().catch(() => {});
      throw err;
    }
    c.onclose = () => {
      if (client === c) client = null;
    };
    return c;
  }

  /**
   * The connected client, or why there is none. One connect at a time, shared by every caller and bound by connectMs
   * only; none while backing off. Each caller waits for it until its own signal aborts (timeout).
   */
  async function live(signal: AbortSignal | undefined): Promise<Client | ConnectorErrorCode> {
    if (closed) return 'unavailable';
    if (client) return client;
    if (!connecting) {
      if (realNowMs() < retryAt) return 'unavailable';
      // A caller already gone would leave a connect nobody listens to, whose failure ends the process as an unhandled
      // rejection; it gets the same answer untilAborted would give it.
      if (signal?.aborted) return codeOf(signal.reason, signal);
      const started = realNowMs();
      connecting = open()
        .then(
          async (c) => {
            if (closed) {
              await c.close().catch(() => {});
              throw new Error('client closed');
            }
            failures = 0;
            retryAt = 0;
            client = c;
            log.debug({ role, ms: realNowMs() - started }, 'connector connected');
            return c;
          },
          (err: unknown) => {
            retryAt = realNowMs() + backoffMs(failures);
            failures += 1;
            log.warn({ role, err_class: classOf(err), code: codeOf(err), ms: realNowMs() - started }, 'connector connect failed');
            throw err;
          },
        )
        .finally(() => {
          connecting = null;
        });
    }
    try {
      return await untilAborted(connecting, signal);
    } catch (err) {
      return codeOf(err, signal);
    }
  }

  function done<T>(tool: string, started: number, result: ConnectorResult<T>): ConnectorResult<T> {
    const ms = realNowMs() - started;
    if (result.ok) log.debug({ role, tool, ok: true, ms }, 'connector call');
    else log.info({ role, tool, ok: false, code: result.code, ms }, 'connector call');
    return result;
  }

  return {
    async call(tool, args, signal) {
      const started = realNowMs();
      const spec = roleTool(role, tool);
      if (!spec) return done(tool, started, { ok: false, code: 'not_allowed' });
      // Blocked on the Integrations screen: refused before anything is sent, the connect included.
      if (opts.allowed && !opts.allowed.has(tool)) return done(tool, started, { ok: false, code: 'not_allowed' });
      const input = spec.input.safeParse(args);
      if (!input.success) return done(tool, started, { ok: false, code: 'invalid_args' });
      const c = await live(signal);
      if (typeof c === 'string') return done(tool, started, { ok: false, code: c });
      const scope = newScope(signal);
      let result: CallToolResult;
      try {
        result = (await calls.run(scope, () =>
          c.callTool({ name: tool, arguments: input.data as Record<string, unknown> }, undefined, {
            timeout: CALL_TIMEOUT_MS,
            signal: scope.signal,
          }),
        )) as CallToolResult;
      } catch (err) {
        // A protocol answer (bad request, timeout) or a refusal of this call's own request leaves the connection alone;
        // anything else means it is gone.
        const kept = (err instanceof McpError && err.code !== ErrorCode.ConnectionClosed) || unsafeOf(err) !== null;
        if (!kept && !signal?.aborted) drop(c);
        return done(tool, started, { ok: false, code: codeOf(err, signal, scope.refusal) });
      }
      if (result.isError) return done(tool, started, { ok: false, code: toolErrorCode(result) });
      // Never passed through: only what the contract's output schema accepts reaches the app.
      const output = spec.output.safeParse(payloadOf(result));
      if (!output.success) return done(tool, started, { ok: false, code: 'bad_output' });
      return done(tool, started, { ok: true, value: output.data as ToolOutput<R, typeof tool> });
    },

    async listServerTools(signal) {
      const started = realNowMs();
      const c = await live(signal);
      if (typeof c === 'string') throw new ConnectorCallError(c);
      const scope = newScope(signal);
      const tools: { name: string; inputSchema: unknown }[] = [];
      let code: ConnectorErrorCode | null = null;
      try {
        let cursor: string | undefined;
        let pages = 0;
        do {
          const page = await calls.run(scope, () => c.listTools(cursor ? { cursor } : undefined, { timeout: CALL_TIMEOUT_MS, signal: scope.signal }));
          pages += 1;
          for (const t of page.tools) tools.push({ name: t.name, inputSchema: t.inputSchema });
          cursor = page.nextCursor;
        } while (cursor && pages < MAX_LIST_PAGES && tools.length < MAX_LISTED_TOOLS);
        if (cursor || tools.length > MAX_LISTED_TOOLS) code = 'unavailable';
      } catch (err) {
        code = codeOf(err, signal, scope.refusal);
      }
      if (code) {
        log.info({ role, tool: 'tools/list', ok: false, code, ms: realNowMs() - started }, 'connector call');
        throw new ConnectorCallError(code);
      }
      log.debug({ role, tool: 'tools/list', ok: true, count: tools.length, ms: realNowMs() - started }, 'connector call');
      return tools;
    },

    async close() {
      closed = true;
      const c = client;
      client = null;
      await c?.close().catch(() => {});
    },
  };
}
