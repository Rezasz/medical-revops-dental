// The KPI report's route (FD-80, spec §6.11): admins and the owner only, since it shows AR and ad spend. Logs carry the
// route, the status, milliseconds and the counts of figures and of unavailable ones: never a name or an amount.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { PRACTICE_TIME_ZONE, type KpiReport, type ReportsApi } from '../../contracts.js';
import type { AppDeps } from '../../deps.js';
import { requireAdmin, sendError } from '../../http.js';
import { now as clockNow } from '../../lib/clock.js';
import { localParts } from '../../lib/time.js';
import { parseReportRange } from '../range.js';
import { kpiReport } from './compute.js';

type Query = ReportsApi['GET /api/reports/kpis']['query'];

/** The only ranges a KPI card is worth reading over: a custom range or today would give a figure of one day. */
const PRESETS: readonly string[] = ['7d', '30d', '90d'];

export async function kpiRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const answered = (req: FastifyRequest, reply: FastifyReply, started: number, counts: { ok: number; unavailable: number } | null): void => {
    deps.log.info(
      { route: `${req.method} ${req.routeOptions.url}`, status: reply.statusCode, ms: Math.round(performance.now() - started), ok: counts?.ok ?? 0, unavailable: counts?.unavailable ?? 0 },
      'report',
    );
  };

  app.get('/api/reports/kpis', { preHandler: requireAdmin }, async (req, reply): Promise<KpiReport | FastifyReply> => {
    const started = performance.now();
    const now = clockNow();
    const q = req.query as Query & Record<string, unknown>;
    const keys = Object.keys(q);
    const valid = keys.every((k) => k === 'range') && (q.range === undefined || (typeof q.range === 'string' && PRESETS.includes(q.range)));
    const range = valid ? parseReportRange({ range: q.range ?? '7d' }, localParts(now, PRACTICE_TIME_ZONE).date) : null;
    if (range === null) {
      sendError(reply, 400, 'invalid_range');
      answered(req, reply, started, null);
      return reply;
    }
    // A caller that goes away ends the connector calls: nobody is left to read the answer.
    const gone = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) gone.abort();
    };
    reply.raw.once('close', onClose);
    try {
      const res = await kpiReport(deps, range, now, gone.signal);
      const unavailable = res.kpis.filter((k) => k.value.state === 'unavailable').length;
      answered(req, reply, started, { ok: res.kpis.length - unavailable, unavailable });
      return res;
    } finally {
      reply.raw.off('close', onClose);
    }
  });
}
