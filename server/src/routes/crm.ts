import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { SyncStatusResponse } from '../contracts.js';
import { getSyncStatus } from '../crm/read.js';
import { crmLock } from '../crm/store.js';
import { runFullSync, runIncrementalSync } from '../crm/sync.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';

const syncBody = z.strictObject({ kind: z.enum(['full', 'incremental']) });

/** The CRM sync's state and "sync now" (spec §6.8), for admins. The patients API is FD-19's. */
export async function crmRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  // A run started here goes on after its answer. On close it is aborted, and the app (and its database) close only
  // once every run has let go of the lock.
  const shutdown = new AbortController();
  app.addHook('onClose', async () => {
    shutdown.abort();
    await crmLock(db).idle();
  });

  // pms_connected is read live: a connector removed after a good sync shows here, though no run has said so yet.
  app.get('/api/crm/sync', { preHandler: requireAdmin }, async (): Promise<SyncStatusResponse> => ({
    ...getSyncStatus(db),
    pms_connected: deps.connectors.forRole('pms') !== null,
  }));

  // onRequest, not preHandler: a body from anyone but an admin is refused before it is parsed.
  app.post('/api/crm/sync', { onRequest: requireAdmin }, async (req, reply): Promise<FastifyReply> => {
    const body = syncBody.safeParse(req.body);
    if (!body.success) return sendError(reply, 400, 'invalid_request', 'kind must be full or incremental');
    const { kind } = body.data;
    if (crmLock(db).held()) return sendError(reply, 409, 'sync_running', 'A sync is already running.');
    recordAudit(db, { actor: auditActorOf(req.user), action: 'crm.sync_request', detail: { kind } });
    // Started now, before the answer: the run takes the lock at once, so a second request sees it held.
    const run = kind === 'full' ? runFullSync(deps, shutdown.signal) : runIncrementalSync(deps, shutdown.signal);
    void run.catch((err: unknown) => deps.log.error({ kind, err_class: err instanceof Error ? err.name : 'error' }, 'crm sync run failed'));
    return reply.code(202).send({ started: true, kind });
  });
}
