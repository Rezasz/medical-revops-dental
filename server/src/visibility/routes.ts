// The visibility API (FD-74, spec §6.9 Campaigns › SEO·GEO·AEO·AIO). The read: any signed-in user. Refresh now, Track a
// question and Remove: admins. Error bodies carry codes only: a refused question is never sent back, and a log line
// never holds one.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { isAdmin } from '../auth/roles.js';
import type { VisibilityView } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { MAX_TRACKED_QUESTIONS } from '../integrations/contracts/visibility.js';
import { now as clockNow, nowIso, realNowMs } from '../lib/clock.js';
import { deleteQuestion, listQuestions, putQuestion, visibilityConnector, visibilityView } from './store.js';
import { syncVisibility, syncVisibilityAfterChange } from './sync.js';

const SYNC_TIMEOUT_MS = 120_000;
const CALL_TIMEOUT_MS = 20_000;
/** Refresh now runs at most this often, on real time (a demo-time jump does not lift it). */
export const REFRESH_EVERY_MS = 10 * 60_000;

const addBody = z.strictObject({ query: z.string() });
const QUESTION_ID = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * A run of seven or more digits, joined only by spaces, dots, dashes or brackets, reads as a phone number:
 * "(602) 555-0101" is one, "dentist 85016" and "open 24 7" are not.
 */
const PHONE_LIKE = /\d(?:[\s.()-]*\d){6}/;

/** Trimmed, whitespace collapsed and lower case, with look-alike characters (full-width digits and @) made plain. */
export function foldQuestion(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The most recent Refresh now per database, in real ms. A restart forgets it, which is accepted. */
const lastRefresh = new WeakMap<Db, number>();

export async function visibilityRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const viewFor = (user: Parameters<typeof isAdmin>[0]): VisibilityView => visibilityView(db, { admin: isAdmin(user), now: clockNow() });

  const providerError = (reply: FastifyReply, code: string): FastifyReply => reply.code(502).send({ error: 'provider_error', code });

  app.get('/api/visibility', { preHandler: requireUser }, async (req) => viewFor(req.user));

  app.post('/api/visibility/refresh', { preHandler: requireAdmin }, async (req, reply) => {
    if (!visibilityConnector(db)) return sendError(reply, 409, 'no_connector');
    const at = realNowMs();
    const last = lastRefresh.get(db);
    if (last !== undefined && at - last < REFRESH_EVERY_MS) return sendError(reply, 429, 'refresh_limit');
    // Set before the sync runs, so a second click while it runs is refused too.
    lastRefresh.set(db, at);
    recordAudit(db, { actor: auditActorOf(req.user), action: 'visibility.refresh' });
    await syncVisibility(deps, AbortSignal.timeout(SYNC_TIMEOUT_MS));
    return viewFor(req.user);
  });

  app.post('/api/visibility/questions', { preHandler: requireAdmin }, async (req, reply) => {
    const body = addBody.safeParse(req.body);
    if (!body.success) return sendError(reply, 400, 'invalid_request', 'invalid: query');
    const query = foldQuestion(body.data.query);
    if (query.length < 3 || query.length > 160) return sendError(reply, 400, 'invalid_request', 'invalid: query');
    // A question is a public search phrase, never a patient's detail.
    if (query.includes('@') || PHONE_LIKE.test(query)) return sendError(reply, 400, 'looks_personal');
    const client = deps.connectors.forRole('visibility');
    if (!client) return sendError(reply, 409, 'no_connector');
    const known = listQuestions(db);
    if (known.some((q) => q.query === query)) return sendError(reply, 409, 'exists');
    if (known.length >= MAX_TRACKED_QUESTIONS) return sendError(reply, 409, 'questions_full');

    const added = await client.call('add_tracked_query', { query }, AbortSignal.timeout(CALL_TIMEOUT_MS));
    // The provider's own refusal: another admin's add that this mirror has not read yet.
    if (!added.ok) return added.code === 'conflict' ? sendError(reply, 409, 'exists') : providerError(reply, added.code);
    putQuestion(db, added.value.query, nowIso());
    recordAudit(db, { actor: auditActorOf(req.user), action: 'visibility.query_add', detail: { query: added.value.query.id } });
    await syncVisibilityAfterChange(deps, AbortSignal.timeout(SYNC_TIMEOUT_MS));
    return viewFor(req.user);
  });

  app.delete<{ Params: { id: string } }>('/api/visibility/questions/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params;
    if (!QUESTION_ID.test(id) || !listQuestions(db).some((q) => q.id === id)) return sendError(reply, 404, 'not_found');
    const client = deps.connectors.forRole('visibility');
    if (!client) return sendError(reply, 409, 'no_connector');
    const removed = await client.call('remove_tracked_query', { id }, AbortSignal.timeout(CALL_TIMEOUT_MS));
    // A question the provider no longer has is gone from here too.
    if (!removed.ok && removed.code !== 'not_found') return providerError(reply, removed.code);
    deleteQuestion(db, id);
    recordAudit(db, { actor: auditActorOf(req.user), action: 'visibility.query_remove', detail: { query: id } });
    await syncVisibilityAfterChange(deps, AbortSignal.timeout(SYNC_TIMEOUT_MS));
    return viewFor(req.user);
  });
}
