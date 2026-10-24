import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { SessionUser, WaMeResponse, WaOwner, WaSessionView } from '../contracts.js';
import { getAgent } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { SessionLimitError } from '../wa/sessions.js';

/** The session owner is a function of who is signed in and nothing else: no param, query or body is read. */
function ownerOf(user: SessionUser): WaOwner {
  return user.role === 'admin' ? 'business' : `agent:${user.agent_id}`;
}

export async function whatsappRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  function expectedNumber(user: SessionUser): string | null {
    return user.role === 'admin' ? deps.env.WA_BUSINESS_NUMBER : (getAgent(deps.db, user.agent_id)?.whatsapp ?? null);
  }

  function respond(reply: FastifyReply, user: SessionUser, view: WaSessionView): FastifyReply {
    const expected = expectedNumber(user);
    if (expected === null) return sendError(reply, 404, 'not_found');
    const body: WaMeResponse = {
      ...view,
      expected_number: expected,
      mismatch: view.linked_number !== null && view.linked_number !== expected,
    };
    return reply.send(body);
  }

  // A page that keeps hitting link/unlink would otherwise spawn sockets without bound.
  const writeLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.get('/api/whatsapp/me', { preHandler: requireUser }, async (req: FastifyRequest, reply) => {
    const user = req.user!;
    return respond(reply, user, deps.waSessions.status(ownerOf(user)));
  });

  app.post('/api/whatsapp/me/link', { preHandler: requireUser, ...writeLimit }, async (req, reply) => {
    const user = req.user!;
    try {
      return respond(reply, user, await deps.waSessions.link(ownerOf(user)));
    } catch (err) {
      if (err instanceof SessionLimitError) return sendError(reply, 409, 'session_limit', 'At most 25 WhatsApp sessions can be linked.');
      throw err;
    }
  });

  app.post('/api/whatsapp/me/unlink', { preHandler: requireUser, ...writeLimit }, async (req, reply) => {
    const user = req.user!;
    return respond(reply, user, await deps.waSessions.unlink(ownerOf(user)));
  });
}
