import type { FastifyInstance } from 'fastify';
import { adminCredentialsMatch, endSession, startSession, verifyAgentPin } from '../auth/index.js';
import type { AdminLoginRequest, AgentLoginRequest, MeResponse, Ok } from '../contracts.js';
import { getAgent } from '../db/agents.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';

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

export async function authRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post<{ Body: AdminLoginRequest }>(
    '/api/auth/admin/login',
    { config: { rateLimit: LOGIN_RATE_LIMIT }, schema: { body: adminBody } },
    async (req, reply) => {
      if (!adminCredentialsMatch(deps.env, req.body.username, req.body.password)) {
        return sendError(reply, 401, 'invalid_credentials', 'Wrong username or password.');
      }
      startSession(deps.db, deps.env, req, reply, { role: 'admin' });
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
      if (!agent) return sendError(reply, 401, 'invalid_credentials', 'Wrong WhatsApp number or PIN.');
      startSession(deps.db, deps.env, req, reply, { role: 'agent', agent_id: agent.id });
      const res: MeResponse = { role: 'agent', agent };
      return res;
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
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
