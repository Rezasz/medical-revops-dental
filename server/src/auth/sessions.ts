import { randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SESSION_COOKIE, type SessionUser } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { Env } from '../env.js';
import { realNowMs } from '../lib/clock.js';
import { isAdmin, staffIdOf } from './roles.js';

const DAY_MS = 86_400_000;
export const ADMIN_SESSION_MS = 7 * DAY_MS;
export const AGENT_SESSION_MS = 30 * DAY_MS;

/** The session id from the signed cookie, or null when absent or its signature is wrong. */
export function sessionIdFrom(req: FastifyRequest): string | null {
  const raw = req.cookies[SESSION_COOKIE];
  if (!raw) return null;
  const unsigned = req.unsignCookie(raw);
  return unsigned.valid && unsigned.value ? unsigned.value : null;
}

function cookieOptions(env: Pick<Env, 'NODE_ENV'>) {
  return { signed: true, httpOnly: true, sameSite: 'lax', secure: env.NODE_ENV === 'production', path: '/' } as const;
}

/**
 * Creates a sessions row and sets the signed cookie. Replaces the session the browser already had. The lifetime is
 * fixed now from the role at sign-in (admins 7 days, staff 30); a later role change ends the session instead.
 */
export function startSession(db: Db, env: Pick<Env, 'NODE_ENV'>, req: FastifyRequest, reply: FastifyReply, user: SessionUser): void {
  const ttlMs = isAdmin(user) ? ADMIN_SESSION_MS : AGENT_SESSION_MS;
  const staffId = staffIdOf(user);
  // Real time: a demo-time jump must never expire a session.
  const now = realNowMs();
  const id = randomBytes(32).toString('base64url');
  const previous = sessionIdFrom(req);
  if (previous) db.prepare('DELETE FROM sessions WHERE id = ?').run(previous);
  // Sign-ins are rare, so they are a cheap moment to drop expired rows.
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date(now).toISOString());
  db.prepare('INSERT INTO sessions (id, role, agent_id, expires_at) VALUES (?, ?, ?, ?)').run(
    id,
    staffId === null ? 'admin' : 'agent',
    staffId,
    new Date(now + ttlMs).toISOString(),
  );
  reply.setCookie(SESSION_COOKIE, id, { ...cookieOptions(env), maxAge: ttlMs / 1000 });
}

/** Deletes the request's session row (if any) and clears the cookie. */
export function endSession(db: Db, env: Pick<Env, 'NODE_ENV'>, req: FastifyRequest, reply: FastifyReply): void {
  const id = sessionIdFrom(req);
  if (id) db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  const { signed: _signed, ...opts } = cookieOptions(env);
  reply.clearCookie(SESSION_COOKIE, opts);
}
