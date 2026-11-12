// Play the night (spec section 11, Demo 2; FD-48), admin only. GET answers the last night and whether a new one may
// start; POST starts one and answers 202 at once, the night running in the background (demo/night.ts).

import type { FastifyInstance } from 'fastify';
import { auditActorOf } from '../audit/index.js';
import type { DemoApi } from '../contracts.js';
import { NightBlockedError, nightAvailability, readNight, startNight, stopNight } from '../demo/night.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';
import { now } from '../lib/clock.js';

export async function demoRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const admin = { preHandler: requireAdmin };

  app.get('/api/demo/night', admin, async (): Promise<DemoApi['GET /api/demo/night']['res']> => {
    const available = nightAvailability(deps, now());
    return {
      night: readNight(deps.db),
      available: available.ok ? { ok: true, from: available.from.toISOString(), to: available.to.toISOString() } : available,
    };
  });

  app.post('/api/demo/night', admin, async (req, reply) => {
    try {
      const { night } = startNight(deps, auditActorOf(req.user));
      return reply.code(202).send({ night } satisfies DemoApi['POST /api/demo/night']['res']);
    } catch (err) {
      if (err instanceof NightBlockedError) return sendError(reply, 409, err.reason);
      throw err;
    }
  });

  // The app is closing: a running night stops between steps and is saved as interrupted, before the database closes.
  app.addHook('onClose', async () => {
    await stopNight(deps.db);
  });
}
