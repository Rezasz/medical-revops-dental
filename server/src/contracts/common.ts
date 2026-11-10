// Shared primitives, the session cookie and the health route.

/** All timestamps are UTC ISO-8601 strings as produced by Date.prototype.toISOString(). */
export type IsoTime = string;

export type Actor = 'system' | 'ai' | 'admin' | 'agent';

/** A staff member's role, read from agents.role on every request (spec §6.12). */
export type StaffRole = 'admin' | 'staff';

/**
 * Who a request is from. The owner is the env admin: break-glass, with no staff row. A staff session stores only the
 * member's id; their role comes from the database each request, so a role change applies at once.
 */
export type SessionUser = { kind: 'owner' } | { kind: 'staff'; staff_id: number; role: StaffRole };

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
