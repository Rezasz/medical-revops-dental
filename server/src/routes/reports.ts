import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { notImplemented } from '../http.js';

// Stub from LD-0; LD-13 replaces this file.
export async function reportRoutes(app: FastifyInstance, _deps: AppDeps): Promise<void> {
  notImplemented(app, [
    'GET /api/reports/overview',
    'GET /api/reports/agents',
    'GET /api/reports/agents/:id',
    'GET /api/reports/me',
  ]);
}
