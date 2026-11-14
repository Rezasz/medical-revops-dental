// The help centre's config (plan FD-82): where the two buttons go. Any signed-in user; the articles are files in the
// web bundle, so this is the only route. There is no simulator beside real patients, so its address is served only in
// fictional mode whatever the env says. The log line carries the route, the status and the time, never the values.

import type { FastifyInstance } from 'fastify';
import type { HelpConfig } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';

const ROUTE = 'GET /api/help/config';

export async function helpRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/help/config', { preHandler: requireUser }, async (req, reply) => {
    if (!req.user) return sendError(reply, 401, 'unauthorized');
    const started = realNowMs();
    const { env } = deps;
    const config: HelpConfig = {
      simulator_url: env.DATA_MODE === 'fictional' ? (env.SIMULATOR_URL ?? null) : null,
      support_email: env.SUPPORT_EMAIL ?? null,
    };
    req.log.info({ route: ROUTE, status: 200, ms: realNowMs() - started }, 'help config');
    return config;
  });
}
