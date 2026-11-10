import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { AUDIT_ID_PATTERN, isAuditAction, listAudit } from '../audit/index.js';
import type { AuditPage } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const positiveInt = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform(Number)
  .refine((n) => n > 0);

const querySchema = z.object({
  action: z.string().refine(isAuditAction).optional(),
  actor_id: positiveInt.optional(),
  target_kind: z.string().regex(AUDIT_ID_PATTERN).optional(),
  target_id: z.string().regex(AUDIT_ID_PATTERN).optional(),
  before: positiveInt.optional(),
  limit: positiveInt.optional(),
});

export async function auditRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/audit', { preHandler: requireAdmin }, async (req, reply): Promise<AuditPage | FastifyReply> => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) {
      // Names the parameters only: never echo what was sent.
      const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'query'))];
      return sendError(reply, 400, 'invalid_query', `invalid: ${names.join(', ')}`);
    }
    const q = parsed.data;
    return listAudit(deps.db, {
      action: q.action !== undefined && isAuditAction(q.action) ? q.action : undefined,
      actorId: q.actor_id,
      targetKind: q.target_kind,
      targetId: q.target_id,
      before: q.before,
      limit: Math.min(q.limit ?? DEFAULT_LIMIT, MAX_LIMIT),
    });
  });
}
