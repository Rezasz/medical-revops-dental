// The treatment follow-up API (FD-49, spec §6.5, §6.6 "Treatment reasons"): any signed-in user reads the acceptance funnel
// and the waiting list and records a reason, since front desk staff note what a patient said at the desk. Bodies and queries
// are strict; an `invalid_request` answer names fields, never a value. Nothing here messages the patient. Logs and error
// bodies carry ids and reason keys only.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SessionUser } from '../contracts.js';
import type { Actor } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import { sendError, requireUser } from '../http.js';
import { now as clockNow } from '../lib/clock.js';
import { treatmentFunnel } from '../treatment/funnel.js';
import { openItemFor, openItems, recordTreatmentReason, TreatmentReasonError } from '../treatment/reasons.js';

const RECORDED = ['cost', 'fear', 'timing', 'insurance', 'spouse', 'wait', 'second_opinion'] as const;

const funnelQuery = z.strictObject({
  days: z.enum(['30', '90', '180']).optional(),
  priority: z.enum(['A', 'B', 'C']).optional(),
});
const reasonBody = z.strictObject({
  patient_id: z.string().min(1).max(64),
  plan_id: z.string().min(1).max(64),
  reason: z.enum(RECORDED),
  follow_up_on: z.string().max(32).optional(),
});

const names = (error: z.ZodError, whole: string): string => [...new Set(error.issues.map((i) => i.path.join('.') || whole))].join(', ');

/** The conversation actor for a signed-in user: the owner is break-glass, staff carry their id. */
const actorOf = (user: SessionUser | null): Actor => (user?.kind === 'staff' ? { kind: 'staff', id: user.staff_id } : { kind: 'break_glass' });

export async function treatmentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const reader = { preHandler: requireUser };

  app.get('/api/treatment/funnel', reader, async (req, reply) => {
    const q = funnelQuery.safeParse(req.query);
    if (!q.success) return sendError(reply, 400, 'invalid_request', `invalid: ${names(q.error, 'query')}`);
    return { funnel: treatmentFunnel(db, clockNow(), { days: Number(q.data.days ?? '90'), priority: q.data.priority ?? null }) };
  });

  app.get('/api/treatment/open', reader, async () => ({ items: openItems(db) }));

  app.post('/api/treatment/reasons', reader, async (req, reply) => {
    const body = reasonBody.safeParse(req.body ?? {});
    if (!body.success) return sendError(reply, 400, 'invalid_request', `invalid: ${names(body.error, 'body')}`);
    const b = body.data;
    try {
      recordTreatmentReason(deps, { patient_id: b.patient_id, plan_id: b.plan_id, reason: b.reason, ...(b.follow_up_on !== undefined ? { follow_up_on: b.follow_up_on } : {}), source: 'staff', actor: actorOf(req.user) });
    } catch (err) {
      if (!(err instanceof TreatmentReasonError)) throw err;
      return err.code === 'no_plan' ? sendError(reply, 404, 'no_plan') : sendError(reply, 400, 'invalid_request', 'invalid: follow_up_on');
    }
    const item = openItemFor(db, b.patient_id, b.plan_id);
    return { item };
  });
}
