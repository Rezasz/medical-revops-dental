import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { notImplemented } from '../http.js';

// Stub from LD-0; LD-2 replaces this file.
export async function authRoutes(app: FastifyInstance, _deps: AppDeps): Promise<void> {
  notImplemented(app, [
    'POST /api/auth/admin/login',
    'POST /api/auth/agent/login',
    'POST /api/auth/logout',
    'GET /api/auth/me',
  ]);
}
