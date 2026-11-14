// The exceptions API (FD-54, spec §6.5 "Exception queue"): any signed-in user reads the queue and works an item, since
// exceptions are worked by every team; "Check now" is an admin's. Bodies are strict and an `invalid` answer names fields,
// never a value. Logs, error bodies and audit details carry ids and codes only.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { ExceptionActionResult, ExceptionErrorCode } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { runCheckNow } from '../exceptions/engine.js';
import { EXCEPTION_CHECKS } from '../exceptions/checks.js';
import { EXCEPTION_ACTIONS } from '../exceptions/actions.js';
import { runAction } from '../exceptions/run.js';
import { exceptionView, findException, listExceptions } from '../exceptions/view.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';
import { now as clockNow } from '../lib/clock.js';
import { getWorkflow } from '../workflows/store.js';

const STATUS: Record<ExceptionErrorCode, number> = { not_found: 404, state: 409, invalid: 400, unavailable: 503, conflict: 409, still_listed: 409, busy: 409 };
const RUN_NOW_TIMEOUT_MS = 30_000;

const listQuery = z.strictObject({
  check: z.string().min(1).max(48).optional(),
  state: z.enum(['open', 'resolved']).optional(),
  before: z.string().regex(/^\d{1,15}$/).optional(),
});
const actionBody = z.strictObject({ input: z.record(z.string(), z.unknown()).optional(), dry_run: z.boolean().optional() });
const actionName = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);

const names = (error: z.ZodError): string => [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))].join(', ');

const refused = (reply: FastifyReply, error: ExceptionErrorCode, message: string): FastifyReply => reply.code(STATUS[error]).send({ ok: false, error, message } satisfies ExceptionActionResult);

export async function exceptionRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const reader = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };

  app.get('/api/exceptions', reader, async (req, reply) => {
    const q = listQuery.safeParse(req.query);
    if (!q.success) return sendError(reply, 400, 'invalid_request', `invalid: ${names(q.error)}`);
    return listExceptions(db, { state: q.data.state ?? 'open', ...(q.data.check !== undefined ? { check: q.data.check } : {}), ...(q.data.before !== undefined ? { before: Number(q.data.before) } : {}) }, clockNow());
  });

  app.get<{ Params: { id: string } }>('/api/exceptions/:id', reader, async (req, reply) => {
    const id = intParam(req.params.id);
    const found = id === null ? null : findException(db, id);
    if (!found) return sendError(reply, 404, 'not_found');
    return { exception: await exceptionView(deps, found, clockNow(), AbortSignal.timeout(RUN_NOW_TIMEOUT_MS)) };
  });

  app.post<{ Params: { id: string; name: string } }>('/api/exceptions/:id/actions/:name', reader, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || !actionName.safeParse(req.params.name).success) return refused(reply, 'not_found', 'No such action.');
    const body = actionBody.safeParse(req.body ?? {});
    if (!body.success) return refused(reply, 'invalid', `invalid: ${names(body.error)}`);
    const result = await runAction(
      deps,
      id,
      req.params.name,
      { ...(body.data.input !== undefined ? { input: body.data.input } : {}), ...(body.data.dry_run !== undefined ? { dry_run: body.data.dry_run } : {}) },
      req.user,
      AbortSignal.timeout(RUN_NOW_TIMEOUT_MS),
    );
    // A name the caller typed is logged only when it is a registered action: anything else is 'unknown'.
    const action = EXCEPTION_ACTIONS.some((a) => a.name === req.params.name) ? req.params.name : 'unknown';
    req.log.info({ exception: id, action, ok: result.ok, ...(result.ok ? { outcome: result.outcome, dry_run: result.dry_run } : { error: result.error }) }, 'exception action');
    return result.ok ? result : refused(reply, result.error, result.message);
  });

  app.post<{ Params: { key: string } }>('/api/exceptions/checks/:key/run', admin, async (req, reply) => {
    const check = EXCEPTION_CHECKS.find((c) => c.key === req.params.key);
    if (!check) return sendError(reply, 404, 'not_found');
    // An off workflow does nothing, even on demand.
    const wf = getWorkflow(db, check.key);
    if (!wf || wf.status !== 'on') return sendError(reply, 409, 'state');
    const { ran } = await runCheckNow(deps, wf, clockNow(), AbortSignal.timeout(RUN_NOW_TIMEOUT_MS));
    recordAudit(db, { actor: auditActorOf(req.user), action: 'workflow.run_now', target: { kind: 'workflow', id: check.key }, detail: { key: check.key } });
    req.log.info({ workflow: check.key, action: 'run_now', ran }, 'exception');
    return { ok: true };
  });
}
