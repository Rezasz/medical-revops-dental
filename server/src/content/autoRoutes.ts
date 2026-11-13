// The content calendar and automations API (FD-76, spec §6.9 Content). Reads: any signed-in user. Switching an
// automation on or off and Run now: admins only (FD-44's rule for switching outreach on). Error bodies carry codes and
// field names only: a 404 never echoes the key and a refused body is never sent back.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import type { Actor } from '../exceptions/types.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { now as clockNow } from '../lib/clock.js';
import { addDays } from '../lib/time.js';
import { AutomationRefusal, automationViews, runAutomationNow, switchAutomation } from './automations.js';
import { contentCalendar } from './calendar.js';

// A real calendar date, YYYY-MM-DD: 2026-02-30 shapes like a date and is not one (addDays rejects what is not shaped).
const calendarQuery = z.strictObject({ week: z.string().refine((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && addDays(d, 0) === d).optional() });
const switchBody = z.strictObject({ enabled: z.boolean() });
/** Run now's own deadline is each automation's 60 seconds; the route adds none. */
const RUN_NOW_BUDGET_MS = 5 * 60_000;

/** The signed-in admin as the actor: a staff member, or the owner's break-glass session. */
const actorOf = (req: FastifyRequest): Actor => (req.user?.kind === 'staff' ? { kind: 'staff', id: req.user.staff_id } : { kind: 'break_glass' });

const invalid = (reply: FastifyReply, error: z.ZodError): FastifyReply => sendError(reply, 400, 'invalid_request', `invalid: ${[...new Set(error.issues.map((i) => i.path.join('.') || 'body'))].join(', ')}`);

export async function contentAutomationRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  app.get('/api/content/calendar', { preHandler: requireUser }, async (req, reply) => {
    const q = calendarQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    return contentCalendar(db, q.data.week ?? null, clockNow());
  });

  app.get('/api/content/automations', { preHandler: requireUser }, async () => ({ automations: automationViews(db, clockNow()) }));

  app.put<{ Params: { key: string } }>('/api/content/automations/:key', { preHandler: requireAdmin }, async (req, reply) => {
    const body = switchBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const automation = switchAutomation(db, req.params.key, body.data.enabled, actorOf(req));
    return automation === null ? sendError(reply, 404, 'not_found') : { automation };
  });

  app.post<{ Params: { key: string } }>('/api/content/automations/:key/run', { preHandler: requireAdmin }, async (req, reply) => {
    try {
      return await runAutomationNow(deps, req.params.key, actorOf(req), AbortSignal.timeout(RUN_NOW_BUDGET_MS));
    } catch (err) {
      if (err instanceof AutomationRefusal) return sendError(reply, err.status, err.code);
      throw err;
    }
  });
}
