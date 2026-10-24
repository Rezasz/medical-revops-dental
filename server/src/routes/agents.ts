import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { notImplemented } from '../http.js';

// Stub from LD-0; LD-7 replaces this file.
export async function agentRoutes(app: FastifyInstance, _deps: AppDeps): Promise<void> {
  notImplemented(app, [
    'GET /api/agents',
    'POST /api/agents',
    'PATCH /api/agents/:id',
    'POST /api/agents/:id/pin',
    'POST /api/agents/:id/whatsapp/unlink',
  ]);
}
