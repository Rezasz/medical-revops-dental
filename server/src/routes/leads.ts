import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { notImplemented } from '../http.js';

// Stub from LD-0; LD-7 replaces this file.
export async function leadRoutes(app: FastifyInstance, _deps: AppDeps): Promise<void> {
  notImplemented(app, [
    'GET /api/leads',
    'GET /api/leads/:id',
    'POST /api/leads/:id/pause-ai',
    'POST /api/leads/:id/resume-ai',
    'POST /api/leads/:id/assign',
    'POST /api/leads/:id/messages',
    'POST /api/leads/:id/personal',
    'POST /api/leads/:id/bitrix-retry',
    'POST /api/leads/:id/status',
  ]);
}
