// The setup checklist's route (plan FD-81): admins only, a read of configuration. Nothing is audited and nothing is
// written. The log line carries the route, the status and the time it took; a failed item logs its id and error class
// (checklist.ts), never a setting's value or a detail.

import type { FastifyInstance } from 'fastify';
import type { ChecklistApi } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { setupChecklist } from './checklist.js';

export async function setupChecklistRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/setup/checklist', { preHandler: requireAdmin }, async (req): Promise<ChecklistApi['GET /api/setup/checklist']['res']> => {
    const started = realNowMs();
    const checklist = setupChecklist(deps);
    req.log.info({ route: 'GET /api/setup/checklist', status: 200, ms: realNowMs() - started }, 'setup checklist');
    return checklist;
  });
}
