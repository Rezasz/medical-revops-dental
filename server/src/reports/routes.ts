// The Reports API, live operations (FD-79, spec §6.11, §6.14): any signed-in user, aggregate counts and staff names only.
// Logs carry the route, the status, milliseconds and an episode count: never a name or a word of a message.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { PRACTICE_TIME_ZONE, type LiveNow, type LiveReport, type ReportsApi } from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import { demoNotice } from '../demo/history/notice.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { now as clockNow, realNowMs } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { episodesBetween, ReportsError, type Episode } from './episodes.js';
import { afterHoursShare, handledBy, liveTiles, peakOf, trafficByHour } from './live.js';
import { presenceRows } from './presence.js';
import { parseReportRange } from './range.js';
import { satisfactionBy } from '../survey/stats.js';

type Query = ReportsApi['GET /api/reports/live']['query'];

export async function reportsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const answered = (req: FastifyRequest, reply: FastifyReply, started: number, extra: { episodes?: number } = {}): void => {
    deps.log.info({ route: `${req.method} ${req.routeOptions.url}`, status: reply.statusCode, ms: Math.round(performance.now() - started), ...extra }, 'report');
  };

  app.get('/api/reports/live/now', { preHandler: requireUser }, async (req, reply): Promise<LiveNow> => {
    const started = performance.now();
    const now = clockNow();
    const res: LiveNow = {
      now: now.toISOString(),
      tiles: liveTiles(db, now, getPracticeProfile(db)),
      // presence is real time, whatever the demo clock says
      online: presenceRows(db, realNowMs()),
    };
    answered(req, reply, started);
    return res;
  });

  app.get('/api/reports/live', { preHandler: requireUser }, async (req, reply): Promise<LiveReport | FastifyReply> => {
    const started = performance.now();
    const now = clockNow();
    const q = req.query as Query & Record<string, unknown>;
    // Only these three are read: anything else is bad input, like a bad value.
    const extra = Object.keys(q).some((k) => k !== 'range' && k !== 'from' && k !== 'to');
    const strings = (['range', 'from', 'to'] as const).every((k) => q[k] === undefined || typeof q[k] === 'string');
    const range = extra || !strings ? null : parseReportRange(q, localParts(now, PRACTICE_TIME_ZONE).date);
    if (range === null) {
      sendError(reply, 400, 'invalid_range');
      answered(req, reply, started);
      return reply;
    }
    const profile = getPracticeProfile(db);
    let eps: Episode[];
    try {
      eps = episodesBetween(db, new Date(range.start), new Date(range.end), now, profile);
    } catch (err) {
      if (!(err instanceof ReportsError)) throw err;
      sendError(reply, 400, err.code);
      answered(req, reply, started);
      return reply;
    }
    const traffic = trafficByHour(eps, profile);
    const res: LiveReport = {
      range: { from: range.from, to: range.to, days: range.days.length },
      traffic,
      peak: peakOf(eps),
      after_hours_share: afterHoursShare(traffic),
      handled: handledBy(eps, listTeams(db), satisfactionBy(db, new Date(range.start), new Date(range.end))),
      demo: demoNotice(db, new Date(range.start), new Date(range.end)),
    };
    answered(req, reply, started, { episodes: eps.length });
    return res;
  });
}
