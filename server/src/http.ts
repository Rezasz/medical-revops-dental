import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isAdmin } from './auth/roles.js';
import type { ApiError, ApiRoute, SessionUser } from './contracts.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth plugin (LD-2) from the signed session cookie; null when signed out. */
    user: SessionUser | null;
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
