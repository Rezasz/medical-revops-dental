import type { FastifyInstance } from 'fastify';
import type { SessionUser } from '../contracts.js';
import { realNowMs } from '../lib/clock.js';
import type { AppDeps } from '../deps.js';
import { holdForPasswordChange } from '../http.js';
import { touchPresence } from '../reports/presence.js';
import { ADMIN_SESSION_MS, sessionIdFrom } from './sessions.js';

/** A sessions row as a user: `admin` rows are the owner; `agent` rows are a staff member with their current role. */
function sessionUserOf(row: { role: 'admin' | 'agent'; agent_id: number | null; staff_role: string | null }): SessionUser | null {
  if (row.role === 'admin') return { kind: 'owner' };
  if (row.agent_id === null) return null;
  // The column's CHECK allows only these two; anything else would be a broken row, so it signs nobody in.
  if (row.staff_role !== 'admin' && row.staff_role !== 'staff') return null;
  return { kind: 'staff', staff_id: row.agent_id, role: row.staff_role };
}

export { adminCredentialsMatch } from './admin.js';
export { isAdmin, staffIdOf } from './roles.js';
export {
  checkNewPassword,
  generateTemporaryPassword,
  hashPassword,
  staffIdByEmail,
  verifyStaffPassword,
  type PasswordCheck,
} from './passwords.js';
export { createAgentPins, generatePin, verifyAgentPin, type PinCheck } from './pins.js';
export { ADMIN_SESSION_MS, AGENT_SESSION_MS, endSession, sessionIdFrom, startSession } from './sessions.js';

/**
 * Sets req.user from the signed SESSION_COOKIE → unexpired sessions row (null when signed out).
 * A staff session counts only while the member is active, so deactivating signs them out everywhere. The member's
 * role is read from agents.role here, on every request, and never from the session. An admin's session that runs
 * longer than an admin sign-in gives is a staff session from before a promotion the API did not see (one made in the
 * database): it is ended, as the API ends it, so a 30-day session never carries admin rights. A member who holds a
 * temporary password is held to the change-password routes (http.ts holdForPasswordChange) until they replace it.
 */
export async function registerAuth(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const find = deps.db.prepare(
    `SELECT s.role, s.agent_id, s.expires_at, a.role AS staff_role, a.password_must_change AS must_change
     FROM sessions s LEFT JOIN agents a ON a.id = s.agent_id
     WHERE s.id = ? AND s.expires_at > ? AND (s.role = 'admin' OR a.active = 1)`,
  );
  const end = deps.db.prepare('DELETE FROM sessions WHERE id = ?');
  app.decorateRequest('passwordMustChange', false);
  app.addHook('onRequest', async (req) => {
    req.user = null;
    req.passwordMustChange = false;
    const id = sessionIdFrom(req);
    if (!id) return;
    const now = realNowMs();
    const row = find.get(id, new Date(now).toISOString()) as
      | { role: 'admin' | 'agent'; agent_id: number | null; expires_at: string; staff_role: string | null; must_change: number | null }
      | undefined;
    if (!row) return;
    if (row.role === 'agent' && row.staff_role === 'admin' && Date.parse(row.expires_at) - now > ADMIN_SESSION_MS) {
      end.run(id);
      return;
    }
    req.user = sessionUserOf(row);
    req.passwordMustChange = req.user?.kind === 'staff' && row.must_change === 1;
    // Who is online (FD-79): a staff member's request, in real time. Never the owner, who has no staff row.
    if (req.user?.kind === 'staff') touchPresence(req.user.staff_id, now);
  });
  app.addHook('onRequest', holdForPasswordChange);
}
