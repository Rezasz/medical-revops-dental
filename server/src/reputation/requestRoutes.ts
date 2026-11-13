// The review-request and platform API (FD-71, spec §6.9). Reads: any signed-in user. Link settings, connect and
// disconnect: admins, the owner's break-glass session included (it is audited as break_glass). Error bodies carry codes
// and field names only: a refused body is never sent back, and an unknown platform key is a bare 404. The view's stats
// are counts: no patient, no review and no link text but the preview's, which uses an invented first name.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { ReviewRequestsView } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { Actor } from '../exceptions/types.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { ReviewPlatform } from '../integrations/contracts/reviews.js';
import { now as clockNow, realNowMs } from '../lib/clock.js';
import { fillTemplate } from '../lib/template.js';
import { workflowSummary } from '../workflows/live.js';
import { getWorkflow } from '../workflows/store.js';
import { practiceValues, stepBody } from '../workflows/templates.js';
import { cadenceSettingsSchema } from '../workflows/types.js';
import { platformViews, setPlatformConnected } from './platforms.js';
import { ReviewError } from './post.js';
import { getReviewLinkSettings, linkablePlatforms, REVIEW_REQUESTS_SEED, reviewLinkFor, reviewLinkSettingsSchema, saveReviewLinkSettings } from './requests.js';
import { reviewsConnector } from './store.js';

const KEY = 'review_requests';
const DAY_MS = 86_400_000;
const PLATFORM_TIMEOUT_MS = 120_000;
/** The name the preview's message greets: invented, like the one FD-44's template check fills. */
const SAMPLE_NAME = 'Alex';

/** When the workflow was last switched on, in the practice's clock: its `workflow.status` audit (real time, shifted by the demo offset), else its row's. */
function onSince(db: Db, updatedAt: string, now: Date): string {
  const at = db
    .prepare("SELECT at FROM audit_log WHERE action = 'workflow.status' AND target_kind = 'workflow' AND target_id = ? AND json_extract(detail, '$.to') = 'on' ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(KEY) as string | undefined;
  return at === undefined ? updatedAt : new Date(Date.parse(at) + (now.getTime() - realNowMs())).toISOString();
}

/** The first message's text and subject for an invented name and the first saved link. */
function preview(db: Db): ReviewRequestsView['preview'] {
  const wf = getWorkflow(db, KEY);
  const parsed = cadenceSettingsSchema.safeParse(wf ? wf.settings : REVIEW_REQUESTS_SEED.settings);
  const step = parsed.success ? parsed.data.steps.find((s) => s.kind !== 'task') : undefined;
  if (!step) return { sms: '', email_subject: '' };
  const shared = practiceValues(db);
  const values: Record<string, string> = { ...shared, first_name: SAMPLE_NAME, review_link: reviewLinkFor(db, 0)?.url ?? 'your review link' };
  const subject = step.kind === 'message' || step.kind === 'assistant' ? step.subject : undefined;
  // An email with no subject of its own is sent with the practice's name (workflows/cadence.ts).
  return { sms: stepBody(step, 'en', values), email_subject: fillTemplate(subject ?? shared.practice_name ?? '', values) };
}

export function reviewRequestsView(db: Db, now: Date): ReviewRequestsView {
  const row = db.prepare('SELECT status, banner, updated_at FROM workflows WHERE key = ?').get(KEY) as { status: 'on' | 'off' | 'archived'; banner: string | null; updated_at: string } | undefined;
  const status = row?.status ?? 'missing';
  const since = status === 'on' && row ? onSince(db, row.updated_at, now) : null;
  const results = workflowSummary(db, new Date(now.getTime() - 30 * DAY_MS)).find((w) => w.key === KEY);
  const fresh =
    since === null
      ? null
      : (db
          .prepare("SELECT COUNT(*) FROM reviews WHERE strftime('%Y-%m-%dT%H:%M:%fZ', posted_at) >= strftime('%Y-%m-%dT%H:%M:%fZ', ?)")
          .pluck()
          .get(since) as number);
  return {
    workflow: { key: KEY, status, banner: row?.banner ?? null, on_since: since },
    links: getReviewLinkSettings(db),
    stats: { sent_30d: results?.sent ?? 0, replied_30d: results?.replied ?? 0, new_reviews_since_on: fresh },
    preview: preview(db),
  };
}

/** Names the fields only: nothing that was sent is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

function refuse(reply: FastifyReply, err: ReviewError): FastifyReply {
  if (err.code === 'platform_error') return reply.code(err.status).send({ error: err.code, code: err.connectorCode });
  return sendError(reply, err.status, err.code);
}

export async function reviewRequestRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  app.get('/api/review-requests', { preHandler: requireUser }, async () => reviewRequestsView(db, clockNow()));

  app.put('/api/review-requests/links', { preHandler: requireAdmin }, async (req, reply) => {
    const body = reviewLinkSettingsSchema.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const usable = linkablePlatforms(db);
    if (body.data.platforms.some((p) => !usable.has(p))) return sendError(reply, 400, 'platform_unavailable');
    db.transaction(() => {
      saveReviewLinkSettings(db, body.data);
      recordAudit(db, {
        actor: auditActorOf(req.user),
        action: 'review_request.links',
        target: { kind: 'workflow', id: KEY },
        detail: { count: body.data.platforms.length, rotate: body.data.rotate },
      });
    }).immediate();
    return reviewRequestsView(db, clockNow());
  });

  app.get('/api/reviews/platforms', { preHandler: requireUser }, async () => ({ connector: reviewsConnector(db), platforms: platformViews(db) }));

  for (const verb of ['connect', 'disconnect'] as const) {
    app.post<{ Params: { key: string } }>(`/api/reviews/platforms/:key/${verb}`, { preHandler: requireAdmin }, async (req, reply) => {
      const key = ReviewPlatform.safeParse(req.params.key);
      if (!key.success) return sendError(reply, 404, 'not_found');
      // The owner has no staff row: its break-glass session is the actor, and the audit says so.
      const actor: Actor = req.user?.kind === 'staff' ? { kind: 'staff', id: req.user.staff_id } : { kind: 'break_glass' };
      try {
        return { platforms: await setPlatformConnected(deps, key.data, verb === 'connect', actor, AbortSignal.timeout(PLATFORM_TIMEOUT_MS)) };
      } catch (err) {
        if (err instanceof ReviewError) return refuse(reply, err);
        throw err;
      }
    });
  }
}
