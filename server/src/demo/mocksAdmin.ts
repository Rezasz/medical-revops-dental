import { z } from 'zod';
import { createSafeFetch, hostPortOf, MAX_RESPONSE_BYTES, UnsafeRequestError, type FetchLike } from '../connectors/safeFetch.js';
import type { Env } from '../env.js';

// The app's way into the mocks process's admin routes (clock, Play the night's script, reset). It goes through FD-12's
// createSafeFetch with MOCKS_URL's host:port allowlisted, as the connector registry does for the seeded mocks: the
// mocks listen on an internal address. The token is sent as a bearer and goes nowhere else: never into an error's
// message, and the mocks' answer body never into one either.

export const MOCKS_ADMIN_TIMEOUT_MS = 10_000;

export class MocksAdminError extends Error {
  readonly code: 'http' | 'timeout' | 'unreachable' | 'bad_response';
  /** The HTTP status when the mocks answered, else null. */
  readonly status: number | null;
  constructor(code: MocksAdminError['code'], status: number | null = null) {
    super(`mocks admin ${code}${status === null ? '' : ` ${status}`}`);
    this.name = 'MocksAdminError';
    this.code = code;
    this.status = status;
  }
}

export interface MocksAdmin {
  /** Moves the mocks' demo clock to the app's offset. */
  setClock(offsetMs: number): Promise<void>;
  /** The mocks forget the last night's fired rules. */
  nightStart(): Promise<void>;
  /** `recall_refs`: the provider refs (`send_<id>`) of the texts the night's Recall sent; the recall rules answer those only. */
  nightStep(input: { recall_refs: readonly string[] }): Promise<{ fired: { id: string; rule: string }[] }>;
  /** FD-87. */
  reset(): Promise<void>;
}

const StepAnswer = z.object({ fired: z.array(z.object({ id: z.string(), rule: z.string() })) });

/** null without MOCKS_URL or MOCKS_ADMIN_TOKEN. `timeoutMs` is for tests; production keeps the 10 s. */
export function createMocksAdmin(env: Env, opts: { timeoutMs?: number } = {}): MocksAdmin | null {
  const { MOCKS_URL, MOCKS_ADMIN_TOKEN } = env;
  if (!MOCKS_URL || !MOCKS_ADMIN_TOKEN) return null;
  const base = new URL(MOCKS_URL);
  const fetch: FetchLike = createSafeFetch({
    allowHosts: [hostPortOf(base)],
    maxResponseBytes: MAX_RESPONSE_BYTES,
    timeoutMs: opts.timeoutMs ?? MOCKS_ADMIN_TIMEOUT_MS,
  });

  async function post(path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(new URL(path, base).href, {
        method: 'POST',
        headers: { authorization: `Bearer ${MOCKS_ADMIN_TOKEN}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (err) {
      // Neither the cause's message nor its stack travels on: it can carry the URL.
      throw new MocksAdminError(err instanceof UnsafeRequestError && err.reason === 'timeout' ? 'timeout' : 'unreachable');
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new MocksAdminError('http', res.status);
    }
    try {
      return await res.json();
    } catch {
      throw new MocksAdminError('bad_response', res.status);
    }
  }

  return {
    async setClock(offsetMs) {
      await post('/admin/clock', { offset_ms: offsetMs });
    },
    async nightStart() {
      await post('/admin/night/start');
    },
    async nightStep(input) {
      const parsed = StepAnswer.safeParse(await post('/admin/night/step', { recall_refs: input.recall_refs }));
      if (!parsed.success) throw new MocksAdminError('bad_response');
      return parsed.data;
    },
    async reset() {
      await post('/admin/reset');
    },
  };
}
