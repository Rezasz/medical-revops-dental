// The daily reports API (FD-51, spec §6.5 pattern 4): any signed-in user reads a team report, an admins report is the
// admins' (403 to staff, whatever the query), and "Prepare now" is an admin's. Logs, error bodies and audit details carry
// ids and error-class names only: a failed build answers with its class, never its message.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { isAdmin } from '../auth/roles.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { REPORT_KINDS } from '../dailyReports/kinds.js';
import { prepareReport, ReportError } from '../dailyReports/engine.js';
import { nextRunAt } from '../dailyReports/live.js';
import { latestReport, listDays, reportForDay } from '../dailyReports/store.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { now as clockNow } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { getWorkflow } from '../workflows/store.js';

const PREPARE_TIMEOUT_MS = 30_000;
const dayQuery = z.strictObject({ day: z.iso.date() });

export async function dailyReportRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const reader = { preHandler: requireUser };

  /** The report workflow behind a key, or null: no such key, not a report, archived, or an admins report asked for by staff. */
  const found = (key: string, user: Parameters<typeof isAdmin>[0] | undefined): { wf: NonNullable<ReturnType<typeof getWorkflow>>; denied: boolean } | null => {
    const kind = REPORT_KINDS.find((k) => k.key === key);
    const wf = getWorkflow(db, key);
    if (!kind || !wf || wf.pattern !== 'report' || wf.status === 'archived') return null;
    return { wf, denied: kind.audience === 'admins' && !(user && isAdmin(user)) };
  };

  app.get<{ Params: { key: string } }>('/api/daily-reports/:key/latest', reader, async (req, reply) => {
    const f = found(req.params.key, req.user);
    if (!f) return sendError(reply, 404, 'not_found');
    if (f.denied) return sendError(reply, 403, 'forbidden');
    const now = clockNow();
    return { report: latestReport(db, f.wf.key, localParts(now, PRACTICE_TIME_ZONE).date), next_at: nextRunAt(db, f.wf, now) };
  });

  app.get<{ Params: { key: string } }>('/api/daily-reports/:key', reader, async (req, reply) => {
    const f = found(req.params.key, req.user);
    if (!f) return sendError(reply, 404, 'not_found');
    if (f.denied) return sendError(reply, 403, 'forbidden');
    const q = dayQuery.safeParse(req.query);
    if (!q.success) return sendError(reply, 400, 'invalid_request', 'invalid: day');
    return { report: reportForDay(db, f.wf.key, q.data.day) };
  });

  app.get<{ Params: { key: string } }>('/api/daily-reports/:key/days', reader, async (req, reply) => {
    const f = found(req.params.key, req.user);
    if (!f) return sendError(reply, 404, 'not_found');
    if (f.denied) return sendError(reply, 403, 'forbidden');
    return { days: listDays(db, f.wf.key) };
  });

  app.post<{ Params: { key: string } }>('/api/daily-reports/:key/run', { preHandler: requireAdmin }, async (req, reply) => {
    const f = found(req.params.key, req.user);
    if (!f) return sendError(reply, 404, 'not_found');
    // An off workflow does nothing, even on demand.
    if (f.wf.status !== 'on') return sendError(reply, 409, 'state');
    try {
      const report = await prepareReport(deps, f.wf.key, clockNow(), AbortSignal.timeout(PREPARE_TIMEOUT_MS));
      recordAudit(db, { actor: auditActorOf(req.user), action: 'workflow.run_now', target: { kind: 'workflow', id: f.wf.key }, detail: { key: f.wf.key } });
      req.log.info({ workflow: f.wf.key, action: 'run_now' }, 'daily report');
      return { report };
    } catch (err) {
      if (err instanceof ReportError) return sendError(reply, 404, 'not_found');
      return sendError(reply, 502, 'report_failed', err instanceof Error ? err.name : 'Error');
    }
  });
}
