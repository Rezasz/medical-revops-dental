import type { FastifyInstance } from 'fastify';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { adminCredentialsMatch, endSession, startSession, verifyAgentPin, type PinCheck } from '../auth/index.js';
import type { AdminLoginRequest, AgentLoginRequest, MeResponse, Ok } from '../contracts.js';
import { getAgent } from '../db/agents.js';
import { tx, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';

// Per IP. Agent PINs are also capped per number by the lockout in auth/pins.ts.
const LOGIN_RATE_LIMIT = { max: 10, timeWindow: '1 minute' };

const adminBody = {
  type: 'object',
  required: ['username', 'password'],
  properties: { username: { type: 'string', maxLength: 256 }, password: { type: 'string', maxLength: 256 } },
} as const;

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
      // Every admin session is the env admin until FD-6, so it is recorded as break-glass.
      tx(db, () => {
        recordAudit(db, { actor: { kind: 'break_glass' }, action: 'session.sign_in', detail: { method: 'admin' } });
        startSession(db, deps.env, req, reply, { role: 'admin' });
      });
      const res: MeResponse = { role: 'admin' };
      return res;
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
      const agent = getAgent(deps.db, check.agent_id);
      if (!agent) {
        auditPinFailure(deps.db, req.body.whatsapp, check);
        return sendError(reply, 401, 'invalid_credentials', 'Wrong WhatsApp number or PIN.');
      }
      tx(deps.db, () => {
        recordAudit(deps.db, {
          actor: { kind: 'staff', id: agent.id },
          action: 'session.sign_in',
          target: { kind: 'staff', id: agent.id },
          detail: { method: 'pin' },
        });
        startSession(deps.db, deps.env, req, reply, { role: 'agent', agent_id: agent.id });
      });
      const res: MeResponse = { role: 'agent', agent };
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
          target: user.role === 'agent' ? { kind: 'staff', id: user.agent_id } : null,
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
    if (user.role === 'admin') {
      const res: MeResponse = { role: 'admin' };
      return res;
    }
    const agent = getAgent(deps.db, user.agent_id);
    if (!agent) return sendError(reply, 401, 'unauthorized');
    const res: MeResponse = { role: 'agent', agent };
    return res;
  });
}
