import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isAdmin } from './auth/roles.js';
import type { ApiError, ApiRoute, SessionUser } from './contracts.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth plugin (LD-2) from the signed session cookie; null when signed out. */
    user: SessionUser | null;
    /** Set by the auth plugin: the signed-in member holds a temporary password that must be changed first (FD-90). */
    passwordMustChange: boolean;
  }
}

export function sendError(reply: FastifyReply, status: number, error: string, message?: string): FastifyReply {
  const body: ApiError = message ? { error, message } : { error };
  return reply.code(status).send(body);
}

/** preHandler: any signed-in user. */
export async function requireUser(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) await sendError(reply, 401, 'unauthorized');
}

/** preHandler: an admin — the owner or a staff admin (auth/roles.ts isAdmin). */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) await sendError(reply, 401, 'unauthorized');
  else if (!isAdmin(req.user)) await sendError(reply, 403, 'forbidden');
}

/** preHandler: a staff member of either role — routes that need a staff row. The owner has none. */
export async function requireStaffMember(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) await sendError(reply, 401, 'unauthorized');
  else if (req.user.kind !== 'staff') await sendError(reply, 403, 'forbidden');
}

/**
 * Whether the request reached an API route. Decided on the route the router matched, never on the raw URL: the router
 * decodes percent-escapes and drops an absolute-form origin before it matches, so `/%61pi/staff` and
 * `http://host/api/staff` both reach `/api/staff` while their raw URL does not start with `/api/`.
 */
export function isApiRoute(req: FastifyRequest): boolean {
  return req.routeOptions.url?.startsWith('/api/') ?? false;
}

/** All a member holding a temporary password may call until it is changed. */
export const PASSWORD_CHANGE_ROUTES: readonly ApiRoute[] = ['GET /api/auth/me', 'POST /api/auth/password', 'POST /api/auth/logout'];

/**
 * onRequest, after the session is read: while the member must change their password, every API call but those three
 * answers 403 password_change_required, whichever way they signed in. The rule follows the member's row, read on every
 * request, so a PIN session is held as a password one is. Plain page loads (a GET or HEAD that matched no API route)
 * still answer, so the app can show the change-password screen.
 */
export async function holdForPasswordChange(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.passwordMustChange) return;
  if (!isApiRoute(req) && (req.method === 'GET' || req.method === 'HEAD')) return;
  // A provider's webhook authenticates by its signature alone; a session cookie sent along with it means nothing.
  if (req.routeOptions.url?.startsWith('/webhooks/')) return;
  const route = `${req.method} ${req.routeOptions.url ?? ''}`;
  if ((PASSWORD_CHANGE_ROUTES as readonly string[]).includes(route)) return;
  await sendError(reply, 403, 'password_change_required', 'Choose a new password first.');
}

/** Splits an API_ROUTES key into Fastify's method and url. */
export function routeParts(route: ApiRoute): { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string } {
  const [method, url] = route.split(' ') as ['GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', string];
  return { method, url };
}

/** Registers routes that answer 501 until their task replaces them. */
export function notImplemented(app: FastifyInstance, routes: readonly ApiRoute[]): void {
  for (const route of routes) {
    const { method, url } = routeParts(route);
    app.route({ method, url, handler: async (_req, reply) => sendError(reply, 501, 'not_implemented', route) });
  }
}

/** Parses a positive integer route param; null when invalid. */
export function intParam(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
