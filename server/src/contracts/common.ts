// Shared primitives, the session cookie and the health route.

/** All timestamps are UTC ISO-8601 strings as produced by Date.prototype.toISOString(). */
export type IsoTime = string;

export type Actor = 'system' | 'ai' | 'admin' | 'agent';

export type SessionUser = { role: 'admin' } | { role: 'agent'; agent_id: number };

/** Name of the signed session cookie; its value is app.signCookie(sessions.id). */
export const SESSION_COOKIE = 'ld_session';

export interface ApiError {
  error: string;
  message?: string;
}

export interface Ok {
  ok: true;
}

export interface HealthResponse {
  ok: true;
  version: string;
}

export interface CommonApi {
  'GET /api/health': { res: HealthResponse };
}

export const COMMON_ROUTES = [
  'GET /api/health',
] as const satisfies readonly (keyof CommonApi)[];
