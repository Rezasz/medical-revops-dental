import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { PRACTICE_TIME_ZONE, type SchedulingApi, type SchedulingTemplate } from '../contracts.js';
import { tx } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { AppointmentType, LocalDate, LocalTime } from '../integrations/contracts/pms.js';
import { now } from '../lib/clock.js';
import { addDays, localParts, weekdayOf } from '../lib/time.js';
import { getSchedulingRules, saveSchedulingRules, schedulingRulesSchema } from '../scheduling/rules.js';
import { findSlotsFor, loadTemplate } from '../scheduling/service.js';

const DAY_MS = 86_400_000;
const MAX_SPAN_DAYS = 14;
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

const rulesBody = z.strictObject({ rules: schedulingRulesSchema });
const slotsBody = z
  .strictObject({
    type: AppointmentType,
    from: LocalDate,
    to: LocalDate,
    provider_id: z.string().min(1).max(64).optional(),
    prefer: z.strictObject({ days: z.array(z.enum(WEEK)).max(7).optional(), from: LocalTime.optional(), to: LocalTime.optional() }).optional(),
    exclude: z.array(z.strictObject({ date: LocalDate, start: LocalTime })).max(200).optional(),
  })
  .refine((b) => {
    const days = (Date.parse(`${b.to}T00:00:00Z`) - Date.parse(`${b.from}T00:00:00Z`)) / DAY_MS;
    return days >= 0 && days <= MAX_SPAN_DAYS;
  }, 'to must be on or after from, at most 14 days later');
const templateQuery = z.strictObject({ from: LocalDate.optional() });

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** What a failed pms call is, to the caller: the connector's code, with the status that fits it. */
function pmsFailure(reply: FastifyReply, code: string): FastifyReply {
  if (code === 'no_pms') return sendError(reply, 503, 'no_pms');
  const status = code === 'not_found' ? 404 : code === 'invalid_args' ? 400 : code === 'timeout' ? 504 : 502;
  return sendError(reply, status, code);
}

/** This week's Monday on the practice's calendar. */
function thisMonday(): string {
  const today = localParts(now(), PRACTICE_TIME_ZONE).date;
  return addDays(today, -WEEK.indexOf(weekdayOf(today) as (typeof WEEK)[number]));
}

/** Rules are the app's; free time and the block template are Dentrix's, read through the pms connector. */
export async function schedulingRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const admin = { preHandler: requireAdmin };
  const user = { preHandler: requireUser };

  app.get('/api/scheduling/rules', admin, async (): Promise<SchedulingApi['GET /api/scheduling/rules']['res']> => ({ rules: getSchedulingRules(deps.db, deps.log) }));

  app.put('/api/scheduling/rules', admin, async (req, reply): Promise<SchedulingApi['PUT /api/scheduling/rules']['res'] | FastifyReply> => {
    const body = rulesBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    tx(deps.db, () => {
      const changed = JSON.stringify(getSchedulingRules(deps.db, deps.log)) !== JSON.stringify(body.data.rules);
      saveSchedulingRules(deps.db, body.data.rules);
      // The key, never the value: labels and notes are the practice's own words.
      if (changed) recordAudit(deps.db, { actor: auditActorOf(req.user), action: 'settings.change', detail: { key: 'scheduling_rules' } });
    });
    return { rules: getSchedulingRules(deps.db, deps.log) };
  });

  app.get('/api/scheduling/template', admin, async (req, reply): Promise<SchedulingTemplate | FastifyReply> => {
    const query = templateQuery.safeParse(req.query);
    if (!query.success) return invalid(reply, query.error);
    const outcome = await loadTemplate(deps, query.data.from ?? thisMonday(), AbortSignal.timeout(30_000));
    if (!outcome.ok) {
      req.log.warn({ code: outcome.code }, 'schedule template unavailable');
      return pmsFailure(reply, outcome.code);
    }
    return outcome.template;
  });

  app.post('/api/scheduling/slots', user, async (req, reply): Promise<SchedulingApi['POST /api/scheduling/slots']['res'] | FastifyReply> => {
    const body = slotsBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const outcome = await findSlotsFor(deps, body.data, AbortSignal.timeout(30_000));
    if (!outcome.ok) {
      req.log.warn({ code: outcome.code }, 'slot search unavailable');
      return pmsFailure(reply, outcome.code);
    }
    return { slots: outcome.slots };
  });
}
