// The demo reset's routes (FD-87): the state, for any signed-in user (every screen polls it during maintenance), and the
// start, for a staff admin after a typed confirmation. The run goes on in the background (demo/reset.ts).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isAdmin } from '../auth/roles.js';
import type { DemoApi } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireStaffMember, requireUser, sendError } from '../http.js';
import { currentResetBlock, RESET_CONFIRM, ResetBlockedError, resetState, startDemoReset } from './reset.js';

// Exactly { confirm } or { confirm, history }: nothing else is read
const resetBody = z.strictObject({ confirm: z.string(), history: z.boolean().optional() });

export async function resetRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/demo/reset', { preHandler: requireUser }, async (): Promise<DemoApi['GET /api/demo/reset']['res']> => ({ reset: resetState(deps.db) }));

  // A staff admin starts it: the owner has no staff row (requireStaffMember, 403 forbidden), and staff are not admins.
  const staffAdmin = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!isAdmin(req.user)) await sendError(reply, 403, 'admin_only');
  };
  app.post('/api/demo/reset', { preHandler: [requireStaffMember, staffAdmin] }, async (req, reply) => {
    const user = req.user;
    if (!user) return sendError(reply, 401, 'unauthorized');
    // A refusal comes before the body is read, as the demo clock's and the history's do
    const block = currentResetBlock(deps);
    if (block !== null) return sendError(reply, 409, block);
    const body = resetBody.safeParse(req.body);
    if (!body.success) return sendError(reply, 400, 'invalid_request');
    if (body.data.confirm.trim() !== RESET_CONFIRM) return sendError(reply, 400, 'confirm_mismatch');
    try {
      const reset = startDemoReset(deps, user, { history: body.data.history ?? true });
      return reply.code(202).send({ reset } satisfies DemoApi['POST /api/demo/reset']['res']);
    } catch (err) {
      if (err instanceof ResetBlockedError) return sendError(reply, 409, err.reason);
      throw err;
    }
  });
}
