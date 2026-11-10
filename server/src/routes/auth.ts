import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import {
  adminCredentialsMatch,
  checkNewPassword,
  endSession,
  hashPassword,
  sessionIdFrom,
  staffIdByEmail,
  staffIdOf,
  startSession,
  verifyAgentPin,
  verifyStaffPassword,
  type PasswordCheck,
  type PinCheck,
} from '../auth/index.js';
import { verifyCurrentPassword } from '../auth/passwords.js';
import type { AdminLoginRequest, AgentLoginRequest, MeResponse, Ok, SessionUser, StaffLoginRequest } from '../contracts.js';
import { getAgentRow, getStaffMember } from '../db/agents.js';
import { tx, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { requireStaffMember, requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';

// Per IP. Agent PINs are also capped per number by the lockout in auth/pins.ts.
const LOGIN_RATE_LIMIT = { max: 10, timeWindow: '1 minute' };

const adminBody = {
  type: 'object',
  required: ['username', 'password'],
  properties: { username: { type: 'string', maxLength: 256 }, password: { type: 'string', maxLength: 256 } },
} as const;

const staffBody = {
  type: 'object',
  required: ['email', 'password'],
  properties: { email: { type: 'string', maxLength: 256 }, password: { type: 'string', maxLength: 256 } },
} as const;

// Checked in the handler, after the guard, so the signed-out get 401 and the owner 403 whatever they send.
const passwordChangeBody = z.object({
  current_password: z.string().max(256),
  new_password: z.string().max(256),
});

const agentBody = {
  type: 'object',
  required: ['whatsapp', 'pin'],
  properties: { whatsapp: { type: 'string', maxLength: 64 }, pin: { type: 'string', maxLength: 32 } },
} as const;

/**
 * Audits a refused PIN sign-in against the agent the number belongs to, if any. The typed number and PIN are
 * never recorded; a number that is no agent's leaves no target.
 */
function auditPinFailure(db: Db, whatsapp: string, check: PinCheck): void {
  const phone = normalisePhone(whatsapp);
  const agent = check.ok
    ? { id: check.agent_id, active: 1 }
    : phone
      ? (db.prepare('SELECT id, active FROM agents WHERE whatsapp = ?').get(phone) as { id: number; active: number } | undefined)
      : undefined;
  const reason = !check.ok && check.reason !== 'invalid' ? 'locked' : agent && agent.active !== 1 ? 'inactive' : 'bad_credentials';
  recordAudit(db, {
    actor: { kind: 'anonymous' },
    action: 'session.sign_in_failed',
    target: agent ? { kind: 'staff', id: agent.id } : null,
    detail: { method: 'pin', reason },
  });
}

/**
 * Audits a refused password sign-in against the member the email belongs to, if any. The typed email and password are
 * never recorded; an email that is no member's leaves no target.
 */
function auditPasswordFailure(db: Db, email: string, check: Extract<PasswordCheck, { ok: false }>): void {
  const id = staffIdByEmail(db, email);
  recordAudit(db, {
    actor: { kind: 'anonymous' },
    action: 'session.sign_in_failed',
    target: id === null ? null : { kind: 'staff', id },
    detail: { method: 'password', reason: check.reason },
  });
}

const OWNER: MeResponse = { user: { kind: 'owner' }, name: null, must_change: false };

export async function authRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post<{ Body: AdminLoginRequest }>(
    '/api/auth/admin/login',
    { config: { rateLimit: LOGIN_RATE_LIMIT }, schema: { body: adminBody } },
    async (req, reply) => {
      const { db } = deps;
      if (!adminCredentialsMatch(deps.env, req.body.username, req.body.password)) {
        // What was typed is never recorded: a wrong username is often the password typed in the wrong box.
        recordAudit(db, { actor: { kind: 'anonymous' }, action: 'session.sign_in_failed', detail: { method: 'admin', reason: 'bad_credentials' } });
        return sendError(reply, 401, 'invalid_credentials', 'Wrong username or password.');
      }
      // The env admin is the break-glass owner (spec §11.1): no staff row, recorded as break-glass.
      tx(db, () => {
        recordAudit(db, { actor: { kind: 'break_glass' }, action: 'session.sign_in', detail: { method: 'admin' } });
        startSession(db, deps.env, req, reply, { kind: 'owner' });
      });
      return OWNER;
    },
  );

  app.post<{ Body: AgentLoginRequest }>(
    '/api/auth/agent/login',
    { config: { rateLimit: LOGIN_RATE_LIMIT }, schema: { body: agentBody } },
    async (req, reply) => {
      const check = await verifyAgentPin(deps.db, req.body.whatsapp, req.body.pin);
      if (!check.ok) {
        auditPinFailure(deps.db, req.body.whatsapp, check);
        // Unknown number, wrong PIN, voided PIN and inactive agent share one answer. Lock and void
        // messages need five wrong PINs on a real number first; see the LD-2 report for why that is acceptable.
        if (check.reason === 'locked') {
          const minutes = Math.max(1, Math.ceil((Date.parse(check.until) - realNowMs()) / 60_000));
          return sendError(reply, 423, 'locked', `Too many wrong PINs. Try again in ${minutes} minutes.`);
        }
        if (check.reason === 'voided') {
          return sendError(reply, 423, 'pin_void', 'Too many wrong PINs. Your PIN is disabled until the admin sends you a new one.');
        }
        return sendError(reply, 401, 'invalid_credentials', 'Wrong WhatsApp number or PIN.');
      }
      const agent = getStaffMember(deps.db, check.agent_id);
      if (!agent) {
        auditPinFailure(deps.db, req.body.whatsapp, check);
        return sendError(reply, 401, 'invalid_credentials', 'Wrong WhatsApp number or PIN.');
      }
      // The role at this moment sets the session's lifetime; later requests read it again from the database.
      const user: SessionUser = { kind: 'staff', staff_id: agent.id, role: agent.role };
      tx(deps.db, () => {
        recordAudit(deps.db, {
          actor: { kind: 'staff', id: agent.id },
          action: 'session.sign_in',
          target: { kind: 'staff', id: agent.id },
          detail: { method: 'pin' },
        });
        startSession(deps.db, deps.env, req, reply, user);
      });
      const res: MeResponse = { user, name: `${agent.first_name} ${agent.last_name}`.trim(), must_change: mustChange(deps.db, agent.id) };
      return res;
    },
  );

  app.post<{ Body: StaffLoginRequest }>(
    '/api/auth/staff/login',
    { config: { rateLimit: LOGIN_RATE_LIMIT }, schema: { body: staffBody } },
    async (req, reply) => {
      const check = await verifyStaffPassword(deps.db, req.body.email, req.body.password);
      if (!check.ok) {
        auditPasswordFailure(deps.db, req.body.email, check);
        // An unknown email, a wrong password, a member with no password and an inactive member share one answer. Lock
        // and void messages need five wrong passwords on a real email first, as for PINs.
        if (check.reason === 'locked' && check.until) {
          const minutes = Math.max(1, Math.ceil((Date.parse(check.until) - realNowMs()) / 60_000));
          return sendError(reply, 423, 'locked', `Too many wrong passwords. Try again in ${minutes} minutes.`);
        }
        if (check.reason === 'void') {
          return sendError(reply, 423, 'password_void', 'Too many wrong passwords. Ask an admin to issue you a new one.');
        }
        return sendError(reply, 401, 'invalid_credentials', 'Wrong email or password.');
      }
      const member = getStaffMember(deps.db, check.staffId);
      if (!member) {
        auditPasswordFailure(deps.db, req.body.email, { ok: false, reason: 'bad_credentials' });
        return sendError(reply, 401, 'invalid_credentials', 'Wrong email or password.');
      }
      // The role at this moment sets the session's lifetime; later requests read it again from the database.
      const user: SessionUser = { kind: 'staff', staff_id: member.id, role: member.role };
      tx(deps.db, () => {
        recordAudit(deps.db, {
          actor: { kind: 'staff', id: member.id },
          action: 'session.sign_in',
          target: { kind: 'staff', id: member.id },
          detail: { method: 'password' },
        });
        startSession(deps.db, deps.env, req, reply, user);
      });
      const res: MeResponse = { user, name: `${member.first_name} ${member.last_name}`.trim(), must_change: check.mustChange };
      return res;
    },
  );

  // Rate-limited like sign-in: the current password is checked here too.
  app.post(
    '/api/auth/password',
    { config: { rateLimit: LOGIN_RATE_LIMIT }, preHandler: requireStaffMember },
    async (req, reply) => {
      const staffId = staffIdOf(req.user)!;
      const body = passwordChangeBody.safeParse(req.body);
      if (!body.success) return sendError(reply, 400, 'invalid_request', 'current_password and new_password are required');
      const { current_password: current, new_password: next } = body.data;
      const row = getAgentRow(deps.db, staffId);
      if (!row) return sendError(reply, 401, 'unauthorized');
      // Read before the check: a password issued after this point makes the change answer 409 below.
      const before = row.password_hash;
      // Counted like a sign-in: wrong current passwords lock the member and then void the password.
      const check = await verifyCurrentPassword(deps.db, staffId, current);
      if (!check.ok) {
        // A member never issued a password has nothing to guess at, and nothing is counted.
        if (check.reason === 'bad_credentials' && before === null) {
          return sendError(reply, 409, 'no_password', 'You have no password yet. Ask an admin to issue you one.');
        }
        recordAudit(deps.db, {
          actor: auditActorOf(req.user),
          action: 'session.password_change_failed',
          target: { kind: 'staff', id: staffId },
          detail: { reason: check.reason },
        });
        switch (check.reason) {
          case 'locked': {
            const minutes = Math.max(1, Math.ceil((Date.parse(check.until ?? '') - realNowMs()) / 60_000));
            return sendError(reply, 423, 'locked', `Too many wrong passwords. Try again in ${minutes} minutes.`);
          }
          case 'void':
            return sendError(reply, 423, 'password_void', 'Too many wrong passwords. Ask an admin to issue you a new one.');
          case 'inactive':
            return sendError(reply, 401, 'unauthorized');
          default:
            // 400, not 401: a 401 would sign the app out.
            return sendError(reply, 400, 'wrong_password', 'Your current password is not right.');
        }
      }
      // While a temporary password is held, the current one is it, and the new one must differ.
      const verdict = checkNewPassword(next, { email: row.email ?? '', temporary: row.password_must_change === 1 ? current : null });
      if (verdict === 'too_short') return sendError(reply, 400, 'too_short', 'Use at least 12 characters.');
      if (verdict === 'too_long') {
        return sendError(reply, 400, 'too_long', 'Too long: use at most 72 bytes, about 72 plain letters and fewer with accents or emoji.');
      }
      if (verdict === 'same_as_temporary') return sendError(reply, 400, 'same_as_temporary', 'Choose a password other than the temporary one.');
      if (verdict === 'contains_email') return sendError(reply, 400, 'contains_email', 'Leave your email address out of your password.');
      const hash = await hashPassword(next);
      const sessionId = sessionIdFrom(req);
      const changed = tx(deps.db, (db) => {
        // Re-checked after the slow hashing: an admin may have issued a new password meanwhile, which wins.
        const now = db.prepare('SELECT password_hash FROM agents WHERE id = ?').pluck().get(staffId) as string | null | undefined;
        if (now !== before) return false;
        db.prepare(
          `UPDATE agents SET password_hash = ?, password_must_change = 0, password_failed_count = 0, password_locked_until = NULL
           WHERE id = ?`,
        ).run(hash, staffId);
        // Every other session of the member ends; this one stays.
        db.prepare('DELETE FROM sessions WHERE agent_id = ? AND id IS NOT ?').run(staffId, sessionId);
        recordAudit(db, { actor: auditActorOf(req.user), action: 'session.password_change', target: { kind: 'staff', id: staffId } });
        return true;
      });
      if (!changed) return sendError(reply, 409, 'password_changed', 'Your password was just reset by an admin. Sign in again.');
      const res: Ok = { ok: true };
      return res;
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    // Signing out while signed out changes nothing, so it is not recorded (and cannot be used to fill the log).
    const user = req.user;
    if (user) {
      // A session the user believes has ended does more harm than a missing sign-out entry, so a refused
      // entry is logged (error class only) and the session ends regardless.
      try {
        recordAudit(deps.db, {
          actor: auditActorOf(user),
          action: 'session.sign_out',
          target: user.kind === 'staff' ? { kind: 'staff', id: user.staff_id } : null,
        });
      } catch (err) {
        deps.log.error({ err: err instanceof Error ? err.name : 'error' }, 'sign-out not audited');
      }
    }
    endSession(deps.db, deps.env, req, reply);
    const res: Ok = { ok: true };
    return res;
  });

  app.get('/api/auth/me', { preHandler: requireUser }, async (req, reply) => {
    const user = req.user!;
    const staffId = staffIdOf(user);
    if (staffId === null) return OWNER;
    const member = getStaffMember(deps.db, staffId);
    if (!member) return sendError(reply, 401, 'unauthorized');
    const res: MeResponse = { user, name: `${member.first_name} ${member.last_name}`.trim(), must_change: req.passwordMustChange };
    return res;
  });
}

/** Whether the member holds a temporary password they must change before anything else. */
function mustChange(db: Db, staffId: number): boolean {
  return db.prepare('SELECT password_must_change FROM agents WHERE id = ?').pluck().get(staffId) === 1;
}
