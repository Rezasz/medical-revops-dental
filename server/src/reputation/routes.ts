// The reputation API (FD-70, spec §6.9). Reads, the public check and Regenerate: any signed-in user. Post, dismiss,
// suggestions and the follow-up: a named staff member (the owner's break-glass session gets 403: a public post names
// the person who made it). Sync now: admins. Error bodies carry codes, field names and rule keys only: a 404 never
// echoes the id, and a refused body is never sent back.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { REVIEW_FILTERS } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import type { Actor } from '../exceptions/types.js';
import { intParam, requireAdmin, requireStaffMember, requireUser, sendError } from '../http.js';
import { ReviewPlatform } from '../integrations/contracts/reviews.js';
import { now as clockNow } from '../lib/clock.js';
import { publicReplyHits } from './draft.js';
import { dismissReview, postReviewReply, ReviewError } from './post.js';
import { getReviewView, listReviewViews, reputationSummary } from './store.js';
import { askForSuggestions, openFollowUp } from './suggest.js';
import { regenerateDraft, syncReviews } from './sync.js';

const MODEL_TIMEOUT_MS = 30_000;
const POST_TIMEOUT_MS = 20_000;
const SYNC_TIMEOUT_MS = 120_000;

const listQuery = z.strictObject({
  filter: z.enum(REVIEW_FILTERS).optional(),
  platform: ReviewPlatform.optional(),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).optional(),
  limit: z.string().regex(/^\d{1,3}$/).optional(),
});
const checkBody = z.strictObject({ text: z.string().max(4000), greet_name: z.string().max(40).nullable().optional() });
const replyBody = z.strictObject({ body: z.string().max(4000), client_ref: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/) });
const followUpBody = z.strictObject({ patient_id: z.string().min(1).max(64).nullable() });
const cursorShape = z.tuple([z.iso.datetime(), z.number().int().positive()]);

/** Names the fields only: nothing that was sent is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

const encodeCursor = (c: { posted_at: string; id: number }): string => Buffer.from(JSON.stringify([c.posted_at, c.id])).toString('base64url');
function decodeCursor(raw: string): { posted_at: string; id: number } | null {
  try {
    const parsed = cursorShape.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    return parsed.success ? { posted_at: parsed.data[0], id: parsed.data[1] } : null;
  } catch {
    return null;
  }
}

function refuse(reply: FastifyReply, err: ReviewError): FastifyReply {
  if (err.code === 'reply_unsafe') return reply.code(err.status).send({ error: err.code, hits: err.hits });
  if (err.code === 'platform_error') return reply.code(err.status).send({ error: err.code, code: err.connectorCode });
  return sendError(reply, err.status, err.code);
}

/** The staff member behind a STAFF_MEMBER_ONLY route (the guard has already refused anyone else). */
const staffOf = (req: FastifyRequest): Actor & { kind: 'staff' } => ({ kind: 'staff', id: req.user?.kind === 'staff' ? req.user.staff_id : -1 });

export async function reputationRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  /** Runs one review route; a ReviewError becomes its status and code, an unknown or non-numeric id a bare 404. */
  async function withReview<T>(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, run: (id: number) => Promise<T> | T): Promise<T | FastifyReply> {
    const id = intParam(req.params.id);
    if (id === null || getReviewView(db, id) === null) return sendError(reply, 404, 'not_found');
    try {
      return await run(id);
    } catch (err) {
      if (err instanceof ReviewError) return refuse(reply, err);
      throw err;
    }
  }

  app.get('/api/reviews', { preHandler: requireUser }, async (req, reply) => {
    const q = listQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    const limit = q.data.limit === undefined ? 20 : Number(q.data.limit);
    if (limit < 1 || limit > 100) return sendError(reply, 400, 'invalid_request', 'invalid: limit');
    const after = q.data.cursor === undefined ? null : decodeCursor(q.data.cursor);
    if (q.data.cursor !== undefined && after === null) return sendError(reply, 400, 'invalid_request', 'invalid: cursor');
    const page = listReviewViews(db, { filter: q.data.filter ?? 'all', platform: q.data.platform ?? null, after, limit });
    return { reviews: page.reviews, next: page.next === null ? null : encodeCursor(page.next) };
  });

  app.get('/api/reviews/summary', { preHandler: requireUser }, async () => reputationSummary(db, clockNow()));

  app.post('/api/reviews/check', { preHandler: requireUser }, async (req, reply) => {
    const body = checkBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return { hits: publicReplyHits(deps, body.data.text, body.data.greet_name ?? null) };
  });

  app.post<{ Params: { id: string } }>('/api/reviews/:id/regenerate', { preHandler: requireUser }, async (req, reply) =>
    withReview(req, reply, async (id) => ({ review: await regenerateDraft(deps, id, AbortSignal.timeout(MODEL_TIMEOUT_MS)) })),
  );

  app.post<{ Params: { id: string } }>('/api/reviews/:id/reply', { preHandler: requireStaffMember }, async (req, reply) => {
    const body = replyBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return withReview(req, reply, async (id) => ({
      review: await postReviewReply(deps, id, body.data.body, staffOf(req), body.data.client_ref, AbortSignal.timeout(POST_TIMEOUT_MS)),
    }));
  });

  app.post<{ Params: { id: string } }>('/api/reviews/:id/dismiss', { preHandler: requireStaffMember }, async (req, reply) =>
    withReview(req, reply, (id) => ({ review: dismissReview(db, id, staffOf(req)) })),
  );

  app.post<{ Params: { id: string } }>('/api/reviews/:id/suggestions', { preHandler: requireStaffMember }, async (req, reply) =>
    withReview(req, reply, (id) => ({ suggestions: askForSuggestions(db, id, staffOf(req)) })),
  );

  app.post<{ Params: { id: string } }>('/api/reviews/:id/follow-up', { preHandler: requireStaffMember }, async (req, reply) => {
    const body = followUpBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return withReview(req, reply, (id) => ({ conversation_id: openFollowUp(db, id, body.data.patient_id, staffOf(req)) }));
  });

  app.post('/api/reviews/sync', { preHandler: requireAdmin }, async (req, reply) => {
    if (!deps.connectors.forRole('reviews')) return sendError(reply, 409, 'no_connector');
    recordAudit(db, { actor: auditActorOf(req.user), action: 'review.sync' });
    await syncReviews(deps, AbortSignal.timeout(SYNC_TIMEOUT_MS));
    return { ok: true as const };
  });
}
