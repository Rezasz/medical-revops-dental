import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { notImplemented } from '../http.js';

// Stub from LD-0; LD-1 replaces this file.
export async function whatsappRoutes(app: FastifyInstance, _deps: AppDeps): Promise<void> {
  notImplemented(app, [
    'GET /api/whatsapp/me',
    'POST /api/whatsapp/me/link',
    'POST /api/whatsapp/me/unlink',
  ]);
}
