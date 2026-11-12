import type { ExceptionActionResult, ExceptionSummary, ExceptionView } from '@contracts';
import { api, errorMessage, ApiError } from '../../lib/api';

// The exception calls (FD-54): the card reads one item and runs its actions; the diagram's drawer lists the open ones.
// `ExceptionCalls` is the one place a test stands in for the server: every component and driver takes it as a parameter
// and defaults to the real calls.

export type ActionBody = { input?: Record<string, unknown>; dry_run?: boolean };
export type ListQuery = { check?: string; state?: 'open' | 'resolved'; before?: string };
export type Listing = { items: ExceptionSummary[]; total: number; next: string | null };

export interface ExceptionCalls {
  get(id: number): Promise<ExceptionView>;
  list(query: ListQuery): Promise<Listing>;
  run(id: number, name: string, body: ActionBody): Promise<ExceptionActionResult>;
}

export const exceptionCalls: ExceptionCalls = {
  get: async (id) => (await api('GET /api/exceptions/:id', { params: { id: String(id) } })).exception,
  list: (query) => api('GET /api/exceptions', { query }),
  run: (id, name, body) => api('POST /api/exceptions/:id/actions/:name', { params: { id: String(id), name }, body }),
};

export type Done = Extract<ExceptionActionResult, { ok: true }>;
export type Answer = { ok: true; result: Done } | { ok: false; code: string; message: string };

/**
 * Runs an action and always answers: a refusal comes back as HTTP 4xx/5xx (an ApiError) and is turned into
 * `{ ok: false, code, message }`. The console gets the code and nothing else: no message, no input, no id.
 */
export async function act(calls: ExceptionCalls, id: number, name: string, body: ActionBody): Promise<Answer> {
  let refusal: { code: string; message: string };
  try {
    const result = await calls.run(id, name, body);
    if (result.ok) return { ok: true, result };
    refusal = { code: result.error, message: result.message };
  } catch (err) {
    refusal = { code: err instanceof ApiError ? err.code : 'network', message: errorMessage(err) };
  }
  console.warn('exception action refused', refusal.code);
  return { ok: false, ...refusal };
}
