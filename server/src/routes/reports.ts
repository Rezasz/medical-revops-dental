import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { CATEGORY_KEY_PATTERN, SOURCES } from '../contracts.js';
import { getPlaybook, type Db } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { staffIdOf } from '../auth/roles.js';
import { intParam, requireAdmin, requireStaffMember, sendError } from '../http.js';
import { agentCard, agentRows, overview, type ReportFilters } from '../reports/queries.js';
import { daysBetween, makeRange, parseDay, type Range } from '../reports/range.js';

const MAX_DAYS = 366;

const day = z.string().refine((v) => parseDay(v) !== null, 'must be a real date, YYYY-MM-DD');

const querySchema = z
  .object({
    from: day,
    to: day,
    category: z.string().regex(new RegExp(CATEGORY_KEY_PATTERN)).optional(),
    source: z.enum(SOURCES).optional(),
  })
  .refine((q) => q.from <= q.to, { message: 'from must not be after to', path: ['to'] })
  .refine((q) => q.from > q.to || daysBetween(q.from, q.to) <= MAX_DAYS, {
    message: `range is at most ${MAX_DAYS} days`,
    path: ['to'],
  });

/** Parses the shared query, or answers 400 invalid_query and returns null. */
function parseQuery(query: unknown, reply: FastifyReply, db: Db): { range: Range; filters: ReportFilters } | null {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) {
    void sendError(reply, 400, 'invalid_query', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return null;
  }
  const { from, to, category, source } = parsed.data;
  if (category && !getPlaybook(db, category)) {
    void sendError(reply, 400, 'invalid_query', 'category: unknown lead type');
    return null;
  }
  return { range: makeRange(from, to), filters: { category, source } };
}

export async function reportRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/reports/overview', { preHandler: requireAdmin }, async (req, reply) => {
    const q = parseQuery(req.query, reply, deps.db);
    return q ? overview(deps.db, q.range, q.filters) : reply;
  });

  app.get('/api/reports/agents', { preHandler: requireAdmin }, async (req, reply) => {
    const q = parseQuery(req.query, reply, deps.db);
    return q ? agentRows(deps.db, q.range, q.filters) : reply;
  });

  app.get<{ Params: { id: string } }>('/api/reports/agents/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const q = parseQuery(req.query, reply, deps.db);
    if (!q) return reply;
    const id = intParam(req.params.id);
    const card = id === null ? null : agentCard(deps.db, id, q.range, q.filters);
    return card ?? sendError(reply, 404, 'not_found');
  });

  // The id comes from the session only, so a member can never ask for another member's card.
  app.get('/api/reports/me', { preHandler: requireStaffMember }, async (req, reply) => {
    const q = parseQuery(req.query, reply, deps.db);
    if (!q) return reply;
    const staffId = staffIdOf(req.user);
    const card = staffId === null ? null : agentCard(deps.db, staffId, q.range, q.filters);
    return card ?? sendError(reply, 404, 'not_found');
  });
}
