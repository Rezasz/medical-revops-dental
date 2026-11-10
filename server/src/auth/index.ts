import type { FastifyInstance } from 'fastify';
import type { SessionUser } from '../contracts.js';
import { realNowMs } from '../lib/clock.js';
import type { AppDeps } from '../deps.js';
import { sessionIdFrom } from './sessions.js';

export { adminCredentialsMatch } from './admin.js';
export { createAgentPins, generatePin, verifyAgentPin, type PinCheck } from './pins.js';
export { ADMIN_SESSION_MS, AGENT_SESSION_MS, endSession, sessionIdFrom, startSession } from './sessions.js';

/**
 * Sets req.user from the signed SESSION_COOKIE → unexpired sessions row (null when signed out).
 * An agent's session counts only while the agent is active, so deactivating signs them out everywhere.
 */
export async function registerAuth(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const find = deps.db.prepare(
    `SELECT s.role, s.agent_id FROM sessions s LEFT JOIN agents a ON a.id = s.agent_id
     WHERE s.id = ? AND s.expires_at > ? AND (s.role = 'admin' OR a.active = 1)`,
  );
  app.addHook('onRequest', async (req) => {
    req.user = null;
    const id = sessionIdFrom(req);
    if (!id) return;
    const row = find.get(id, new Date(realNowMs()).toISOString()) as { role: 'admin' | 'agent'; agent_id: number | null } | undefined;
    if (!row) return;
    const user: SessionUser | null =
      row.role === 'admin' ? { role: 'admin' } : row.agent_id !== null ? { role: 'agent', agent_id: row.agent_id } : null;
    req.user = user;
  });
}
