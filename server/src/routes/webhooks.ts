import type { FastifyInstance } from 'fastify';
import type { PortalSource } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { sendError } from '../http.js';
import { givenSecret, secretMatches } from '../portals/secret.js';

const ROUTES: { url: string; source: PortalSource; secret: (deps: AppDeps) => string }[] = [
  { url: '/webhooks/bayut', source: 'bayut', secret: (d) => d.env.BAYUT_WEBHOOK_SECRET },
  { url: '/webhooks/propertyfinder', source: 'propertyfinder', secret: (d) => d.env.PF_WEBHOOK_SECRET },
];

export async function webhookRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  for (const { url, source, secret } of ROUTES) {
    app.post(url, async (req, reply) => {
      const query = req.query as Record<string, unknown> | undefined;
      const given = givenSecret(req.headers['x-webhook-secret'], query?.token);
      if (!secretMatches(secret(deps), given)) return sendError(reply, 401, 'unauthorized');

      const { status, lead_id } = await deps.portals.receive(source, req.body);
      return reply.code(status).send({ ok: true as const, lead_id });
    });
  }
}
