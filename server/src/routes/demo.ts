// Play the night (spec section 11, Demo 2; FD-48), admin only. GET answers the last night and whether a new one may
// start; POST starts one and answers 202 at once, the night running in the background (demo/night.ts).

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditActorOf } from '../audit/index.js';
import type { DemoApi } from '../contracts.js';
import { NightBlockedError, nightAvailability, readNight, startNight, stopNight } from '../demo/night.js';
import { DemoTimeError, demoTimeView, jumpDemoTime } from '../demo/time.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';
import { now } from '../lib/clock.js';

// Days are checked (1 to 7, whole) after the refusals that come before them, in the jump itself.
const jumpBody = z.union([z.strictObject({ to: z.literal('next_0700') }), z.strictObject({ days: z.number() })]);
const TIME_STATUS = { not_fictional: 403, night_running: 409, too_far: 409, invalid_request: 400 } as const;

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

  // FD-58: the demo clock, admin only. The view answers on any data (its `fictional` says which); a jump only on fictional.
  app.get('/api/demo/time', admin, async (): Promise<DemoApi['GET /api/demo/time']['res']> => demoTimeView(deps));

  app.post('/api/demo/time', admin, async (req, reply) => {
    const user = req.user;
    if (!user) return sendError(reply, 401, 'unauthorized');
    // Not fictional data is refused before the body is read, and a night running before a bad body.
    if (deps.env.DATA_MODE !== 'fictional') return sendError(reply, 403, 'not_fictional');
    const body = jumpBody.safeParse(req.body);
    try {
      if (!body.success) throw new DemoTimeError(readNight(deps.db)?.state === 'running' ? 'night_running' : 'invalid_request');
      return await jumpDemoTime(deps, body.data, user);
    } catch (err) {
      if (err instanceof DemoTimeError) return sendError(reply, TIME_STATUS[err.code], err.code);
      throw err;
    }
  });

  // The app is closing: a running night stops between steps and is saved as interrupted, before the database closes.
  app.addHook('onClose', async () => {
    await stopNight(deps.db);
  });
}
