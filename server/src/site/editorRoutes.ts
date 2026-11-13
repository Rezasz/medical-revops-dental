// The website editor's API (FD-68, spec §6.9), on the app host. The two reads are any signed-in user's; every write,
// the AI rewrite included (it spends model calls and serves only the editor), is an admin's. Bodies are parsed with
// strict schemas, and a refused body names its fields, never what was sent. The rewrite's cap is the server's: it
// finds the field in the page's draft and reads the limit off the page schema. Logs and errors carry ids and codes.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { REWRITE_STYLES, type RewriteRefusal, type SiteTheme } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';
import { now } from '../lib/clock.js';
import { llmKeySet } from '../llm/index.js';
import { archivePage, createPage, discardDraft, fieldIssues, listVersions, NavLabelSchema, pageDetail, publishPage, restoreVersion, saveDraft } from './editor.js';
import { createRewriteBudget, fieldRule, rewriteField } from './rewrite.js';
import { PageContentSchema } from './sections.js';
import { getSiteTheme, pageById, saveSiteTheme } from './store.js';
import { SiteThemeSchema } from './theme.js';

const MAX_REWRITE_TEXT = 2000;
const STALE_MESSAGE = 'Someone else changed this page. Reload to see their changes.';

const draftBody = z.strictObject({ content: PageContentSchema, nav_label: NavLabelSchema, in_nav: z.boolean(), draft_version: z.number().int().min(1) });
const publishBody = z.strictObject({ draft_version: z.number().int().min(1) });
const createBody = z.strictObject({ nav_label: z.string().max(200), key: z.string().max(200), copy_of: z.number().int().min(1).optional() });
const rewriteBody = z.strictObject({
  page_id: z.number().int().min(1),
  section_id: z.string().min(1).max(20),
  field: z.string().min(1).max(60),
  text: z.string().max(MAX_REWRITE_TEXT).refine((s) => s.trim() !== ''),
  style: z.enum(REWRITE_STYLES),
});

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** The rewrite limit's key: the signed-in identity, so members behind one address are counted apart. */
function rewriteKey(req: FastifyRequest): string {
  const actor = auditActorOf(req.user);
  return actor.kind === 'anonymous' ? `anonymous:${req.ip}` : `${actor.kind}:${actor.id ?? ''}`;
}

/** A section id as the page schema makes them, or `seo`: anything else is the client's text and is not logged. */
const loggable = (id: string): string | null => (id === 'seo' || /^s\d{1,3}$/.test(id) ? id : null);

export async function siteEditorRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, log } = deps;
  const user = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };
  const budget = createRewriteBudget();

  const idOf = (req: FastifyRequest<{ Params: { id: string } }>): number | null => intParam(req.params.id);
  const detailOf = (reply: FastifyReply, id: number) => pageDetail(db, id, now()) ?? sendError(reply, 404, 'not_found');

  app.get<{ Params: { id: string } }>('/api/site/pages/:id', user, async (req, reply) => {
    const id = idOf(req);
    return id === null ? sendError(reply, 404, 'not_found') : detailOf(reply, id);
  });

  app.get<{ Params: { id: string } }>('/api/site/pages/:id/versions', user, async (req, reply) => {
    const id = idOf(req);
    const versions = id === null ? null : listVersions(db, id);
    return versions === null ? sendError(reply, 404, 'not_found') : { versions };
  });

  app.put<{ Params: { id: string } }>('/api/site/pages/:id/draft', admin, async (req, reply) => {
    const id = idOf(req);
    if (id === null || !pageById(db, id)) return sendError(reply, 404, 'not_found');
    const body = draftBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const saved = saveDraft(db, id, body.data);
    if (!saved.ok) return saved.code === 'stale' ? sendError(reply, 409, 'stale', STALE_MESSAGE) : sendError(reply, 404, 'not_found');
    return { draft_version: saved.draft_version, issues: fieldIssues(body.data.content, humanFirstName(getAssistantSettings(db))) };
  });

  app.post<{ Params: { id: string } }>('/api/site/pages/:id/publish', admin, async (req, reply) => {
    const id = idOf(req);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = publishBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const done = publishPage(db, id, body.data.draft_version, auditActorOf(req.user));
    if (!done.ok) {
      if (done.code === 'not_found') return sendError(reply, 404, 'not_found');
      return done.code === 'stale' ? sendError(reply, 409, 'stale', STALE_MESSAGE) : sendError(reply, 409, 'unchanged');
    }
    // The publish stands whatever the knowledge store says; only the page's document is missing.
    if (done.knowledge === 'full') log.warn({ page_id: id, code: 'knowledge_full' }, 'website page published without its knowledge document');
    return detailOf(reply, id);
  });

  app.post<{ Params: { id: string } }>('/api/site/pages/:id/discard', admin, async (req, reply) => {
    const id = idOf(req);
    if (id === null) return sendError(reply, 404, 'not_found');
    const done = discardDraft(db, id, auditActorOf(req.user));
    if (!done.ok) return done.code === 'unpublished' ? sendError(reply, 409, 'unpublished') : sendError(reply, 404, 'not_found');
    return detailOf(reply, id);
  });

  app.post<{ Params: { id: string; version: string } }>('/api/site/pages/:id/versions/:version/restore', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    const version = intParam(req.params.version);
    if (id === null || version === null) return sendError(reply, 404, 'not_found');
    const done = restoreVersion(db, id, version, auditActorOf(req.user));
    return done.ok ? detailOf(reply, id) : sendError(reply, 404, 'not_found');
  });

  app.post('/api/site/pages', admin, async (req, reply) => {
    const body = createBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const made = createPage(db, body.data, auditActorOf(req.user));
    if (made.ok) return detailOf(reply, made.id);
    switch (made.code) {
      case 'key_taken':
      case 'too_many_pages':
        return sendError(reply, 409, made.code);
      case 'not_found':
        return sendError(reply, 404, 'not_found');
      default:
        return sendError(reply, 400, made.code);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/site/pages/:id', admin, async (req, reply) => {
    const id = idOf(req);
    if (id === null) return sendError(reply, 404, 'not_found');
    const done = archivePage(db, id, auditActorOf(req.user));
    if (done.ok) return { ok: true };
    return done.code === 'home' ? sendError(reply, 409, 'home_page') : sendError(reply, 404, 'not_found');
  });

  app.post('/api/site/rewrite', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: rewriteKey } } }, async (req, reply) => {
    const body = rewriteBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const r = body.data;
    const actor = auditActorOf(req.user);
    const logged = (code: string) => log.info({ user: `${actor.kind}:${actor.id ?? ''}`, page_id: r.page_id, section_id: loggable(r.section_id), style: r.style, code }, 'website rewrite');

    const page = pageById(db, r.page_id);
    const rule = page && !page.archived ? fieldRule(page.draft, r.section_id, r.field) : null;
    if (!rule) {
      logged('bad_field');
      return sendError(reply, 400, 'bad_field');
    }
    if (!llmKeySet(deps)) {
      logged('no_model');
      return sendError(reply, 503, 'no_model');
    }
    // Every call that reaches the model counts, whatever it answers.
    if (!budget.take(now())) {
      logged('rewrite_limit');
      return sendError(reply, 429, 'rewrite_limit');
    }
    const out = await rewriteField(deps, { kind: rule.kind, field: r.field, text: r.text, max: rule.max, style: r.style, multiline: rule.multiline });
    if (out.ok) {
      logged('ok');
      return { text: out.text };
    }
    logged(out.code);
    if (out.code === 'guardrail' || out.code === 'too_long') {
      const refusal: RewriteRefusal = { error: out.code, keys: out.keys ?? [] };
      return reply.code(422).send(refusal);
    }
    return out.code === 'no_model' ? sendError(reply, 503, 'no_model') : sendError(reply, 502, 'model_error');
  });

  app.put('/api/site/theme', admin, async (req, reply) => {
    const body = SiteThemeSchema.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const theme: SiteTheme = db
      .transaction(() => {
        const was = JSON.stringify(getSiteTheme(db));
        const saved = saveSiteTheme(db, body.data);
        if (JSON.stringify(saved) !== was) recordAudit(db, { actor: auditActorOf(req.user), action: 'settings.change', detail: { key: 'site_theme' } });
        return saved;
      })
      .immediate();
    return { theme };
  });
}
