import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { notImplemented } from '../http.js';

// Stub from LD-0; LD-3 replaces this file.
export async function settingsRoutes(app: FastifyInstance, _deps: AppDeps): Promise<void> {
  notImplemented(app, [
    'GET /api/settings',
    'PUT /api/settings/llm',
    'POST /api/settings/llm/check',
    'PUT /api/settings/auto-assign',
    'PUT /api/settings/ignore-numbers',
    'POST /api/settings/bitrix/test',
  ]);
}
