// The Today API (plan FD-35): one read for the page every staff member lands on. Any signed-in user; the answer
// carries patient details, so its log line carries only the route, the status and the time it took.

import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { todayFor } from './queries.js';

const ROUTE = 'GET /api/today';

export async function todayRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/today', { preHandler: requireUser }, async (req, reply) => {
    const user = req.user;
    if (!user) return sendError(reply, 401, 'unauthorized');
    const started = realNowMs();
    // A caller that goes away ends the Dentrix call: nobody is left to read the answer.
    const gone = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) gone.abort();
    };
    reply.raw.once('close', onClose);
    try {
      const today = await todayFor(deps, user, gone.signal);
      req.log.info({ route: ROUTE, status: 200, ms: realNowMs() - started }, 'today');
      return today;
    } finally {
      reply.raw.off('close', onClose);
    }
  });
}
