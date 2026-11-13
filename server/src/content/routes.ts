// The content API (FD-75, spec §6.9 Content). Reads, create, edit, delete, generate, the check, submit and Check again:
// any signed-in user. Approve, decline, schedule, Mark published and Request consent: a named staff member (the
// owner's break-glass session gets 403: each names the person who did it). Error bodies carry codes, field names and
// rule keys only: a 404 never echoes the id, a refused body is never sent back, and the request's client_ref is never
// logged.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CONTENT_STATUSES, CONTENT_TYPES, SEO_TAGS, type QuotableReview } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import type { Actor } from '../exceptions/types.js';
import { intParam, requireStaffMember, requireUser, sendError } from '../http.js';
import { REVIEW_PLATFORM_NAMES, type ReviewPlatform } from '../integrations/contracts/reviews.js';
import { approveContent, declineContent } from './approval.js';
import { quotableExcerpt } from './check.js';
import { checkConsentNow, requestConsent } from './consent.js';
import { ContentError, getRow, hitsFor, staffNamesOf } from './core.js';
import { generateItem } from './generate.js';
import { createItem, deleteItem, getItem, markPublished, pageItems, scheduleItem, submitItem, updateItem } from './store.js';

const MODEL_TIMEOUT_MS = 60_000;
const PMS_TIMEOUT_MS = 20_000;
const SEND_TIMEOUT_MS = 20_000;
const QUOTABLE_SCAN = 200;
const QUOTABLE_MAX = 20;

const listQuery = z.strictObject({
  type: z.enum(CONTENT_TYPES).optional(),
  status: z
    .string()
    .max(200)
    .transform((s) => s.split(','))
    .pipe(z.array(z.enum(CONTENT_STATUSES)).max(CONTENT_STATUSES.length))
    .optional(),
  tag: z.enum(SEO_TAGS).optional(),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).optional(),
  limit: z.string().regex(/^\d{1,3}$/).optional(),
});
const checkBody = z.strictObject({ text: z.string().max(25_000), featured_patient_id: z.string().min(1).max(64).nullable() });
const approveBody = z.strictObject({ version: z.number().int().positive() });
const declineBody = z.strictObject({ note: z.string().max(200).nullable() });
const scheduleBody = z.strictObject({ at: z.iso.datetime().nullable() });
const consentBody = z.strictObject({ client_ref: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/) });
const cursorShape = z.tuple([z.iso.datetime(), z.number().int().positive()]);

/** Names the fields only: nothing that was sent is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

const encodeCursor = (c: { updated_at: string; id: number }): string => Buffer.from(JSON.stringify([c.updated_at, c.id])).toString('base64url');
function decodeCursor(raw: string): { updated_at: string; id: number } | null {
  try {
    const parsed = cursorShape.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    return parsed.success ? { updated_at: parsed.data[0], id: parsed.data[1] } : null;
  } catch {
    return null;
  }
}

function refuse(reply: FastifyReply, err: ContentError): FastifyReply {
  if (err.code === 'content_unsafe') return reply.code(err.status).send({ error: err.code, hits: err.hits });
  if (err.code === 'invalid_request') return sendError(reply, 400, 'invalid_request', `invalid: ${err.fields.join(', ')}`);
  // A fixed sentence only where the error has one (no_model); never anything sent.
  return sendError(reply, err.status, err.code, err.message !== err.code ? err.message : undefined);
}

/** The signed-in user as the actor: a staff member, or the owner's break-glass session. */
const actorOf = (req: FastifyRequest): Actor => (req.user?.kind === 'staff' ? { kind: 'staff', id: req.user.staff_id } : { kind: 'break_glass' });
/** The staff member behind a STAFF_MEMBER_ONLY route (the guard has already refused anyone else). */
const staffOf = (req: FastifyRequest): Actor & { kind: 'staff' } => ({ kind: 'staff', id: req.user?.kind === 'staff' ? req.user.staff_id : -1 });

/** The 5★ reviews with a quotable excerpt, newest first: never the author, a photo or a link. */
function quotableReviews(deps: AppDeps): QuotableReview[] {
  const rows = deps.db.prepare('SELECT id, platform, author, body, posted_at FROM reviews WHERE rating = 5 ORDER BY posted_at DESC, id DESC LIMIT ?').all(QUOTABLE_SCAN) as {
    id: number;
    platform: ReviewPlatform;
    author: string;
    body: string;
    posted_at: string;
  }[];
  const staff = staffNamesOf(deps.db);
  const out: QuotableReview[] = [];
  for (const r of rows) {
    const excerpt = quotableExcerpt(r.body, staff, r.author);
    if (excerpt !== null) out.push({ id: r.id, platform_name: REVIEW_PLATFORM_NAMES[r.platform], excerpt, posted_at: r.posted_at });
    if (out.length === QUOTABLE_MAX) break;
  }
  return out;
}

export async function contentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  /** Runs one item route; a ContentError becomes its status and code, an unknown or non-numeric id a bare 404. */
  async function withItem<T>(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, run: (id: number) => Promise<T> | T): Promise<T | FastifyReply> {
    const id = intParam(req.params.id);
    if (id === null || getRow(db, id) === null) return sendError(reply, 404, 'not_found');
    return guarded(reply, () => run(id));
  }
  async function guarded<T>(reply: FastifyReply, run: () => Promise<T> | T): Promise<T | FastifyReply> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ContentError) return refuse(reply, err);
      throw err;
    }
  }

  app.get('/api/content', { preHandler: requireUser }, async (req, reply) => {
    const q = listQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    const limit = q.data.limit === undefined ? 30 : Number(q.data.limit);
    if (limit < 1 || limit > 100) return sendError(reply, 400, 'invalid_request', 'invalid: limit');
    const after = q.data.cursor === undefined ? null : decodeCursor(q.data.cursor);
    if (q.data.cursor !== undefined && after === null) return sendError(reply, 400, 'invalid_request', 'invalid: cursor');
    const page = pageItems(db, { type: q.data.type ?? null, status: q.data.status ?? [], tag: q.data.tag ?? null, after, limit });
    return { items: page.items, next: page.next === null ? null : encodeCursor(page.next), counts: page.counts };
  });

  app.get('/api/content/quotable-reviews', { preHandler: requireUser }, async () => ({ reviews: quotableReviews(deps) }));

  app.get<{ Params: { id: string } }>('/api/content/:id', { preHandler: requireUser }, async (req, reply) => withItem(req, reply, (id) => ({ item: getItem(db, id) })));

  app.post('/api/content', { preHandler: requireUser }, async (req, reply) =>
    guarded(reply, () => {
      const body = req.body !== null && typeof req.body === 'object' ? req.body : {};
      const item = createItem(db, { ...(body as object), source: 'manual', source_ref: null, ai: false } as Parameters<typeof createItem>[1], actorOf(req));
      return reply.code(201).send({ item });
    }),
  );

  app.put<{ Params: { id: string } }>('/api/content/:id', { preHandler: requireUser }, async (req, reply) =>
    withItem(req, reply, (id) => ({ item: updateItem(db, id, req.body as Parameters<typeof updateItem>[2], actorOf(req)) })),
  );

  app.delete<{ Params: { id: string } }>('/api/content/:id', { preHandler: requireUser }, async (req, reply) =>
    withItem(req, reply, (id) => {
      deleteItem(db, id, actorOf(req));
      return { ok: true as const };
    }),
  );

  app.post('/api/content/generate', { preHandler: requireUser }, async (req, reply) =>
    guarded(reply, async () => {
      const item = await generateItem(deps, req.body, actorOf(req), AbortSignal.timeout(MODEL_TIMEOUT_MS));
      return reply.code(201).send({ item });
    }),
  );

  app.post('/api/content/check', { preHandler: requireUser }, async (req, reply) => {
    const body = checkBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return { hits: hitsFor(db, body.data.text, body.data.featured_patient_id) };
  });

  app.post<{ Params: { id: string } }>('/api/content/:id/submit', { preHandler: requireUser }, async (req, reply) =>
    withItem(req, reply, async (id) => ({ item: await submitItem(deps, id, actorOf(req), AbortSignal.timeout(PMS_TIMEOUT_MS)) })),
  );

  app.post<{ Params: { id: string } }>('/api/content/:id/consent-check', { preHandler: requireUser }, async (req, reply) =>
    withItem(req, reply, async (id) => ({ item: await checkConsentNow(deps, id, actorOf(req), AbortSignal.timeout(PMS_TIMEOUT_MS)) })),
  );

  app.post<{ Params: { id: string } }>('/api/content/:id/approve', { preHandler: requireStaffMember }, async (req, reply) => {
    const body = approveBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return withItem(req, reply, async (id) => ({ item: await approveContent(deps, id, body.data.version, staffOf(req), AbortSignal.timeout(PMS_TIMEOUT_MS), { closeItem: true }) }));
  });

  app.post<{ Params: { id: string } }>('/api/content/:id/decline', { preHandler: requireStaffMember }, async (req, reply) => {
    const body = declineBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return withItem(req, reply, (id) => ({ item: declineContent(db, id, body.data.note, staffOf(req), { closeItem: true }) }));
  });

  app.post<{ Params: { id: string } }>('/api/content/:id/schedule', { preHandler: requireStaffMember }, async (req, reply) => {
    const body = scheduleBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return withItem(req, reply, async (id) => ({ item: await scheduleItem(deps, id, body.data.at, staffOf(req), AbortSignal.timeout(PMS_TIMEOUT_MS)) }));
  });

  app.post<{ Params: { id: string } }>('/api/content/:id/published', { preHandler: requireStaffMember }, async (req, reply) =>
    withItem(req, reply, async (id) => ({ item: await markPublished(deps, id, staffOf(req), AbortSignal.timeout(PMS_TIMEOUT_MS)) })),
  );

  app.post<{ Params: { id: string } }>('/api/content/:id/request-consent', { preHandler: requireStaffMember }, async (req, reply) => {
    // The body's client_ref is the web's double-submit guard; the gate's key is the server's own. Never logged.
    const body = consentBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return withItem(req, reply, (id) => requestConsent(deps, id, staffOf(req), AbortSignal.timeout(SEND_TIMEOUT_MS)));
  });
}
