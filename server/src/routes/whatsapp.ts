import type { FastifyInstance, FastifyReply } from 'fastify';
import type { WaMeResponse, WaSessionView } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin } from '../http.js';

export async function whatsappRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  // The only session is the business number's, so no param, query or body names an owner.
  function respond(reply: FastifyReply, view: WaSessionView): FastifyReply {
    const expected = deps.env.WA_BUSINESS_NUMBER;
    const body: WaMeResponse = {
      ...view,
      expected_number: expected,
      mismatch: view.linked_number !== null && view.linked_number !== expected,
    };
    return reply.send(body);
  }

  // A page that keeps hitting link/unlink would otherwise spawn sockets without bound.
  const writeLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.get('/api/whatsapp/me', { preHandler: requireAdmin }, async (_req, reply) => respond(reply, deps.waSessions.status('business')));

  app.post('/api/whatsapp/me/link', { preHandler: requireAdmin, ...writeLimit }, async (_req, reply) =>
    respond(reply, await deps.waSessions.link('business')),
  );

  app.post('/api/whatsapp/me/unlink', { preHandler: requireAdmin, ...writeLimit }, async (_req, reply) =>
    respond(reply, await deps.waSessions.unlink('business')),
  );
}
