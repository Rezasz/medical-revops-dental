// The callbacks API (plan FD-32): the teams' callback hours (any signed-in user reads them, an admin changes them, audited
// by key), the day's callbacks, and a callback's outcome (a staff member; the owner has no staff row to record it as).
// Error bodies carry codes and field names only.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { CALLBACK_OUTCOMES } from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireStaffMember, requireUser, sendError } from '../http.js';
import { getPracticeProfile } from '../practice/profile.js';
import { CALLBACK_HOURS_KEY, CallbackError, getCallbackHours, listCallbacks, recordOutcome, saveCallbackHours } from './book.js';
import { callbackHoursFor } from './slots.js';

const dateQuery = z.strictObject({ date: z.iso.date() });
const outcomeBody = z.strictObject({ outcome: z.enum(CALLBACK_OUTCOMES) });

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

export async function callbackRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  app.get('/api/callbacks/hours', { preHandler: requireUser }, async () => getCallbackHours(db));

  app.put('/api/callbacks/hours', { preHandler: requireAdmin }, async (req, reply) => {
    const body = callbackHoursFor(listTeams(db).map((t) => t.key)).safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    db.transaction(() => {
      saveCallbackHours(db, body.data);
      recordAudit(db, { actor: auditActorOf(req.user), action: 'settings.change', detail: { key: CALLBACK_HOURS_KEY } });
    }).immediate();
    return getCallbackHours(db);
  });

  app.get('/api/callbacks', { preHandler: requireUser }, async (req, reply) => {
    const query = dateQuery.safeParse(req.query);
    if (!query.success) return invalid(reply, query.error);
    return { callbacks: listCallbacks(db, query.data.date, getPracticeProfile(db, deps.log)) };
  });

  app.post<{ Params: { id: string } }>('/api/callbacks/:id/outcome', { preHandler: requireStaffMember }, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = outcomeBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    if (req.user?.kind !== 'staff') return sendError(reply, 403, 'forbidden');
    try {
      return { callback: await recordOutcome(deps, id, body.data.outcome, { kind: 'staff', id: req.user.staff_id }) };
    } catch (err) {
      if (err instanceof CallbackError && err.code === 'not_found') return sendError(reply, 404, 'not_found');
      if (err instanceof CallbackError && err.code === 'callback_done') return sendError(reply, 409, 'callback_done');
      throw err;
    }
  });
}
