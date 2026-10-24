import type { FastifyInstance } from 'fastify';
import { SESSION_COOKIE, type SessionUser } from '../contracts.js';
import { nowIso } from '../db/core.js';
import type { AppDeps } from '../deps.js';

/**
 * Minimal session loader from LD-0 so every task can test routes as a signed-in user
 * (server/test/helpers.ts authCookie). LD-2 owns this file and hardens it.
 * Sets req.user from the signed SESSION_COOKIE → unexpired sessions row.
 */
export async function registerAuth(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const find = deps.db.prepare('SELECT role, agent_id FROM sessions WHERE id = ? AND expires_at > ?');
  app.addHook('onRequest', async (req) => {
    req.user = null;
    const raw = req.cookies[SESSION_COOKIE];
    if (!raw) return;
    const unsigned = req.unsignCookie(raw);
    if (!unsigned.valid || !unsigned.value) return;
    const row = find.get(unsigned.value, nowIso()) as { role: 'admin' | 'agent'; agent_id: number | null } | undefined;
    if (!row) return;
    const user: SessionUser | null =
      row.role === 'admin' ? { role: 'admin' } : row.agent_id !== null ? { role: 'agent', agent_id: row.agent_id } : null;
    req.user = user;
  });
}
