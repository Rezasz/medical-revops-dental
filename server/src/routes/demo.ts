// Play the night (spec section 11, Demo 2; FD-48), admin only. GET answers the last night and whether a new one may
// start; POST starts one and answers 202 at once, the night running in the background (demo/night.ts). Beside it, the
// demo history (FD-78): the run's state and its start, and the count behind "Includes demo history".

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf } from '../audit/index.js';
import { isAdmin } from '../auth/roles.js';
import type { DemoApi } from '../contracts.js';
import { demoNotice } from '../demo/history/notice.js';
import { DEFAULT_DAYS, MAX_DAYS, MIN_DAYS } from '../demo/history/mix.js';
import { generateHistory, historyAvailability, historyState, stopHistory } from '../demo/history/run.js';
import { NightBlockedError, nightAvailability, readNight, startNight, stopNight } from '../demo/night.js';
import { DemoTimeError, demoTimeView, jumpDemoTime } from '../demo/time.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireStaffMember, requireUser, sendError } from '../http.js';
import { now } from '../lib/clock.js';

// Days are checked (1 to 7, whole) after the refusals that come before them, in the jump itself.
const jumpBody = z.union([z.strictObject({ to: z.literal('next_0700') }), z.strictObject({ days: z.number() })]);
// `days` is whole, 28 to 91; nothing else is read (the seed is the install's, DEMO_HISTORY_SEED)
const historyBody = z.strictObject({ days: z.number().int().min(MIN_DAYS).max(MAX_DAYS).optional() });
const noticeQuery = z
  .strictObject({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) })
  .refine((q) => Date.parse(q.from) < Date.parse(q.to));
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

  // ───────────── demo history (FD-78) ─────────────

  // Any signed-in user may read the state: the view carries dates and counts only.
  app.get('/api/demo/history', { preHandler: requireUser }, async (): Promise<DemoApi['GET /api/demo/history']['res']> => ({
    history: historyState(deps.db),
    available: historyAvailability(deps),
  }));

  // A staff admin starts it: the owner has no staff row (requireStaffMember, 403 forbidden), and staff are not admins.
  const staffAdmin = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!isAdmin(req.user)) await sendError(reply, 403, 'admin_only');
  };
  app.post('/api/demo/history', { preHandler: [requireStaffMember, staffAdmin] }, async (req, reply) => {
    // A refusal comes before the body is read, as the demo clock's do
    const available = historyAvailability(deps);
    if (!available.ok) return sendError(reply, 409, available.reason);
    const body = historyBody.safeParse(req.body ?? {});
    if (!body.success) return sendError(reply, 400, 'invalid_request');
    // The run goes on in the background and settles by itself; the answer is the state it is in at once (`running`)
    generateHistory(deps, { seed: deps.env.DEMO_HISTORY_SEED, days: body.data.days ?? DEFAULT_DAYS, actor: auditActorOf(req.user) }).catch((err: unknown) =>
      deps.log.error({ err_class: err instanceof Error ? err.constructor.name : 'Error' }, 'demo history did not start'),
    );
    return reply.code(202).send({ history: historyState(deps.db) } satisfies DemoApi['POST /api/demo/history']['res']);
  });

  app.get('/api/demo/notice', { preHandler: requireUser }, async (req, reply): Promise<DemoApi['GET /api/demo/notice']['res'] | FastifyReply> => {
    const q = noticeQuery.safeParse(req.query);
    if (!q.success) return sendError(reply, 400, 'invalid_request');
    return { notice: demoNotice(deps.db, new Date(q.data.from), new Date(q.data.to)) };
  });

  // The app is closing: a running night stops between steps and is saved as interrupted, and so is a running history,
  // before the database closes.
  app.addHook('onClose', async () => {
    await stopNight(deps.db);
    await stopHistory(deps.db);
  });
}
