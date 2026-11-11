// The macros API (spec §6.11). Reading needs a signed-in user, writing an admin, applying a staff member (the owner is
// break-glass and never writes to the inbox). Every write is audited with ids and field names only, in the write's own
// transaction. A title, reply, note, label or team key never reaches an error body, an audit detail or a log line: each
// route logs its name, status, time and ids, as the Today route does.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { AppDeps } from '../deps.js';
import { InboxError } from '../inbox/actions.js';
import { intParam, requireAdmin, requireStaffMember, requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { applyMacro } from './apply.js';
import { createMacro, deleteMacro, listMacros, MacroError, reorderMacros, updateMacro, type MacroErrorCode } from './store.js';

const orderBody = z.strictObject({ ids: z.array(z.number().int().positive()).max(200) });

const STATUS: Record<MacroErrorCode, number> = {
  invalid_request: 400,
  unknown_placeholder: 400,
  empty_macro: 400,
  resolve_with_reply: 400,
  unknown_label: 400,
  unknown_team: 400,
  invalid_order: 400,
  macro_exists: 409,
  macros_full: 409,
  macro_stale: 409,
  pending_draft: 409,
  not_found: 404,
};

/** The refusal in its code, naming the field when there is one: never what was sent. */
function refused(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof MacroError) return sendError(reply, STATUS[err.code], err.code, err.field !== undefined ? `invalid: ${err.field}` : undefined);
  // An inbox action's own refusal (never expected after the checks), told by its code.
  if (err instanceof InboxError && (err.code === 'pending_draft' || err.code === 'not_found')) return sendError(reply, err.code === 'not_found' ? 404 : 409, err.code);
  throw err;
}

/** Runs one route and logs its name, status and time, with the macro and conversation ids the URL names. */
function logged<Req extends FastifyRequest>(route: string, handler: (req: Req, reply: FastifyReply) => Promise<unknown>) {
  return async (req: Req, reply: FastifyReply): Promise<unknown> => {
    const started = realNowMs();
    const params = req.params as { id?: string; macroId?: string };
    const line = (status: number): void => {
      const ids: Record<string, number> = {};
      const conversation = route.includes('/inbox/') ? intParam(params.id ?? '') : null;
      const macro = intParam((route.includes('/inbox/') ? params.macroId : params.id) ?? '');
      if (conversation !== null) ids.conversation_id = conversation;
      if (macro !== null) ids.macro_id = macro;
      req.log.info({ route, status, ms: realNowMs() - started, ...ids }, 'macros');
    };
    try {
      const out = await handler(req, reply);
      line(reply.statusCode);
      return out;
    } catch (err) {
      line(500);
      throw err;
    }
  };
}

export async function macroRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const reader = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };
  const staffOnly = { preHandler: requireStaffMember };
  /** One write transaction: the change and its audit row stand or fall together. */
  const write = <T>(fn: () => T): T => db.transaction(fn).immediate();

  app.get('/api/macros', reader, logged('GET /api/macros', async () => ({ macros: listMacros(db) })));

  app.post(
    '/api/macros',
    admin,
    logged('POST /api/macros', async (req, reply) => {
      try {
        const macro = write(() => {
          const created = createMacro(db, req.body);
          recordAudit(db, { actor: auditActorOf(req.user), action: 'macro.create', target: { kind: 'macro', id: created.id }, detail: {} });
          return created;
        });
        return { macro };
      } catch (err) {
        return refused(reply, err);
      }
    }),
  );

  // Registered beside `/api/macros/:id`: the router matches the fixed path first.
  app.put(
    '/api/macros/order',
    admin,
    logged('PUT /api/macros/order', async (req, reply) => {
      const body = orderBody.safeParse(req.body);
      if (!body.success) return sendError(reply, 400, 'invalid_request', 'invalid: ids');
      try {
        const macros = write(() => {
          const ordered = reorderMacros(db, body.data.ids);
          recordAudit(db, { actor: auditActorOf(req.user), action: 'macro.reorder', target: { kind: 'macro', id: 'order' }, detail: {} });
          return ordered;
        });
        return { macros };
      } catch (err) {
        return refused(reply, err);
      }
    }),
  );

  app.put<{ Params: { id: string } }>(
    '/api/macros/:id',
    admin,
    logged('PUT /api/macros/:id', async (req, reply) => {
      const id = intParam(req.params.id);
      if (id === null) return sendError(reply, 404, 'not_found');
      try {
        const macro = write(() => {
          const { macro: saved, changed } = updateMacro(db, id, req.body);
          if (changed.length > 0) {
            recordAudit(db, { actor: auditActorOf(req.user), action: 'macro.update', target: { kind: 'macro', id }, detail: { fields: changed.join(',') } });
          }
          return saved;
        });
        return { macro };
      } catch (err) {
        return refused(reply, err);
      }
    }),
  );

  app.delete<{ Params: { id: string } }>(
    '/api/macros/:id',
    admin,
    logged('DELETE /api/macros/:id', async (req, reply) => {
      const id = intParam(req.params.id);
      if (id === null) return sendError(reply, 404, 'not_found');
      try {
        write(() => {
          deleteMacro(db, id);
          recordAudit(db, { actor: auditActorOf(req.user), action: 'macro.delete', target: { kind: 'macro', id }, detail: {} });
        });
        return { ok: true };
      } catch (err) {
        return refused(reply, err);
      }
    }),
  );

  app.post<{ Params: { id: string; macroId: string } }>(
    '/api/inbox/:id/macros/:macroId',
    staffOnly,
    logged('POST /api/inbox/:id/macros/:macroId', async (req, reply) => {
      const conversationId = intParam(req.params.id);
      const macroId = intParam(req.params.macroId);
      if (conversationId === null || macroId === null) return sendError(reply, 404, 'not_found');
      const user = req.user;
      if (user?.kind !== 'staff') return sendError(reply, 403, 'forbidden');
      try {
        return applyMacro(deps, conversationId, macroId, user);
      } catch (err) {
        return refused(reply, err);
      }
    }),
  );
}
