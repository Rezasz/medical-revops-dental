// The social API (FD-77, spec §6.9 Connected accounts). The accounts: any signed-in user. Connect, disconnect and the
// two toggles: admins (the owner's break-glass session included). Publish now and Hide comment: a named staff member
// (the owner gets 403: each names the person who did it). Error bodies carry codes and field names only, never a
// handle, a name or a text that was sent.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf } from '../audit/index.js';
import { ContentError, getRow } from '../content/core.js';
import type { Actor } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireStaffMember, requireUser, sendError } from '../http.js';
import { SocialId } from '../integrations/contracts/social.js';
import { connectAccount, disconnectAccount, getAccountView, listAccountViews, SocialError, updateAccountSettings } from './accounts.js';
import { nudgeSocialSync } from './inbox.js';
import { hideComment } from './moderate.js';
import { publishNow } from './publish.js';

const CONNECTOR_TIMEOUT_MS = 20_000;
const settingsBody = z
  .strictObject({ auto_publish: z.boolean().optional(), route_inbox: z.boolean().optional() })
  .refine((b) => b.auto_publish !== undefined || b.route_inbox !== undefined, { path: ['body'] });

/** Names the fields only: nothing that was sent is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** The staff member behind a STAFF_MEMBER_ONLY route (the guard has already refused anyone else). */
const staffOf = (req: FastifyRequest): Actor & { kind: 'staff' } => ({ kind: 'staff', id: req.user?.kind === 'staff' ? req.user.staff_id : -1 });

async function guarded<T>(reply: FastifyReply, run: () => Promise<T> | T): Promise<T | FastifyReply> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof SocialError) return sendError(reply, err.status, err.code);
    if (err instanceof ContentError) {
      if (err.code === 'content_unsafe') return reply.code(err.status).send({ error: err.code, hits: err.hits });
      return sendError(reply, err.status, err.code);
    }
    throw err;
  }
}

export async function socialRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const accountId = (req: FastifyRequest<{ Params: { id: string } }>): string | null => {
    const id = SocialId.safeParse(req.params.id);
    return id.success && getAccountView(db, id.data) ? id.data : null;
  };

  app.get('/api/social/accounts', { preHandler: requireUser }, async () => ({ connector: deps.connectors.forRole('social') !== null, accounts: listAccountViews(db) }));

  app.post<{ Params: { id: string } }>('/api/social/accounts/:id/connect', { preHandler: requireAdmin }, async (req, reply) => {
    const id = accountId(req);
    if (id === null) return sendError(reply, 404, 'not_found');
    return guarded(reply, async () => {
      const accounts = await connectAccount(deps, id, auditActorOf(req.user ?? null), AbortSignal.timeout(CONNECTOR_TIMEOUT_MS));
      nudgeSocialSync(id);
      return { accounts };
    });
  });

  app.post<{ Params: { id: string } }>('/api/social/accounts/:id/disconnect', { preHandler: requireAdmin }, async (req, reply) => {
    const id = accountId(req);
    if (id === null) return sendError(reply, 404, 'not_found');
    return guarded(reply, async () => ({ accounts: await disconnectAccount(deps, id, auditActorOf(req.user ?? null), AbortSignal.timeout(CONNECTOR_TIMEOUT_MS)) }));
  });

  app.put<{ Params: { id: string } }>('/api/social/accounts/:id/settings', { preHandler: requireAdmin }, async (req, reply) => {
    const id = accountId(req);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = settingsBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return guarded(reply, () => {
      const before = getAccountView(db, id);
      const account = updateAccountSettings(db, id, body.data, auditActorOf(req.user ?? null));
      // Routing just turned on: the sync imports the last 7 days without waiting for its 5 minutes.
      if (account.route_inbox && before?.route_inbox === false) nudgeSocialSync(id);
      return { account };
    });
  });

  app.post<{ Params: { id: string } }>('/api/content/:id/publish', { preHandler: requireStaffMember }, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || getRow(db, id) === null) return sendError(reply, 404, 'not_found');
    return guarded(reply, async () => ({ item: await publishNow(deps, id, staffOf(req), AbortSignal.timeout(CONNECTOR_TIMEOUT_MS)) }));
  });

  app.post<{ Params: { id: string } }>('/api/social/threads/:id/hide', { preHandler: requireStaffMember }, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    return guarded(reply, async () => {
      await hideComment(deps, id, staffOf(req), AbortSignal.timeout(CONNECTOR_TIMEOUT_MS));
      return { ok: true as const };
    });
  });
}
