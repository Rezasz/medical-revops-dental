import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { sendError } from '../http.js';

// Stub from LD-0; LD-8 replaces this file.
export async function webhookRoutes(app: FastifyInstance, _deps: AppDeps): Promise<void> {
  for (const url of ['/webhooks/bayut', '/webhooks/propertyfinder']) {
    app.post(url, async (_req, reply) => sendError(reply, 501, 'not_implemented'));
  }
}
