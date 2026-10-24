import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { notImplemented } from '../http.js';

// Stub from LD-0; LD-6 replaces this file.
export async function playbookRoutes(app: FastifyInstance, _deps: AppDeps): Promise<void> {
  notImplemented(app, [
    'GET /api/playbooks',
    'PUT /api/playbooks/:category',
    'POST /api/playbooks/:category/test',
  ]);
}
