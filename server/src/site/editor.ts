// The website editor's store (FD-68, spec §6.9): drafts that save with the version the editor holds, publish with a
// version row and the knowledge document, discard, restore, new pages and archive. Every write of a page is one
// IMMEDIATE transaction and is audited inside it (FD-5; ids, keys and versions only); the website document is synced
// after the commit, so a full knowledge store never undoes a publish. Nothing here logs: the routes log ids and codes.
//
// Versions. `draft_version` only ever grows: every save, discard, restore and publish moves it, so an editor holding an
// older number is always refused. A publish moves `published_version` to the same new number, so after it the two are
// equal (FD-67's list reads "draft changes" while the draft is ahead) and the version numbers of a page's history have
// gaps wherever drafts were saved between publishes.

import { z } from 'zod';
import { recordAudit, type AuditInput } from '../audit/index.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import type { FieldIssue, PageContent, PageDetail, SitePageSummary } from '../contracts.js';
import type { Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import { syncSiteKnowledge } from './knowledge.js';
import { PageContentSchema } from './sections.js';
import { pageById, pageSummaries } from './store.js';

export type Actor = AuditInput['actor'];

/** First path segments the site or the app already serves. */
export const RESERVED_KEYS: readonly string[] = ['book', 'forms', 'widget', 'embed', 'assets', 'api', 'robots', 'sitemap', 'webhooks', 'admin'];

export const MAX_PAGES = 20;
const KEEP_VERSIONS = 20;
const KEY_PATTERN = /^[a-z0-9-]{2,40}$/;
// recordAudit reads seven digits in a row as a phone number, so the key could not be audited.
const DIGIT_RUN = /\d{7,}/;

/** A page's menu label: one line of plain text. */
export const NavLabelSchema = z
  .string()
  .transform((s) => s.trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(30)
      .refine((s) => !/[<>\u0000-\u001f\u007f\u2028\u2029]/.test(s), 'must be one line without < or >'),
  );

// ───────────── field issues ─────────────

// Strings in a section that are not copy: ids, discriminators, enum values and FD-69's form key.
export const NOT_COPY = new Set(['id', 'kind', 'button_action', 'art', 'form_key']);

function* copyFields(value: unknown, path: readonly string[]): Generator<[string, string]> {
  if (typeof value === 'string') {
    yield [path.join('.'), value];
  } else if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) yield* copyFields(v, [...path, String(i)]);
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) if (!NOT_COPY.has(k)) yield* copyFields(v, [...path, k]);
  }
}

/** Each text field of the page whose words trip FD-27's outbound detectors, one entry per field and key. */
export function fieldIssues(c: PageContent, humanName: string): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const check = (section_id: string, field: string, text: string) => {
    for (const key of new Set(detectOutbound(text, { humanName }).map((h) => h.key))) issues.push({ section_id, field, key });
  };
  for (const s of c.sections) for (const [field, text] of copyFields(s, [])) check(s.id, field, text);
  for (const [field, text] of copyFields(c.seo, [])) check('seo', field, text);
  return issues;
}

// ───────────── drafts ─────────────

interface DraftInput {
  content: PageContent;
  nav_label: string;
  in_nav: boolean;
  draft_version: number;
}

/** Saves the draft when the editor's version is the page's; nothing is written otherwise. Throws on content or a label the schemas refuse (the route checks first). */
export function saveDraft(db: Db, pageId: number, input: DraftInput): { ok: true; draft_version: number } | { ok: false; code: 'stale' | 'not_found' } {
  const content = JSON.stringify(PageContentSchema.parse(input.content));
  const label = NavLabelSchema.parse(input.nav_label);
  const changed = db
    .prepare('UPDATE site_pages SET draft = ?, nav_label = ?, in_nav = ?, draft_version = draft_version + 1, updated_at = ? WHERE id = ? AND draft_version = ? AND archived = 0')
    .run(content, label, input.in_nav ? 1 : 0, nowIso(), pageId, input.draft_version).changes;
  if (changed === 1) return { ok: true, draft_version: input.draft_version + 1 };
  const exists = db.prepare('SELECT 1 FROM site_pages WHERE id = ? AND archived = 0').pluck().get(pageId) !== undefined;
  return exists ? { ok: false, code: 'stale' } : { ok: false, code: 'not_found' };
}

const canonical = (text: string | null): string | null => {
  if (text === null) return null;
  const parsed = PageContentSchema.safeParse(JSON.parse(text));
  return parsed.success ? JSON.stringify(parsed.data) : null;
};

interface PageRaw {
  draft: string;
  draft_version: number;
  published: string | null;
  published_version: number | null;
  archived: number;
  key: string;
  path: string;
}

const RAW = 'SELECT draft, draft_version, published, published_version, archived, key, path FROM site_pages WHERE id = ?';
const audited = (pageId: number) => ({ kind: 'site_page', id: pageId });

/**
 * Publishes the draft the editor holds: the draft version must be the page's (else stale), the draft must differ from
 * the published page (else unchanged). One IMMEDIATE transaction holds the check, the copy, the version row and the
 * prune to the latest 20; the page's website document is synced after the commit.
 */
export function publishPage(
  db: Db,
  pageId: number,
  draftVersion: number,
  actor: Actor,
): { ok: true; version: number; knowledge: 'synced' | 'removed' | 'full' } | { ok: false; code: 'stale' | 'not_found' | 'unchanged' } {
  const done = db
    .transaction((): { ok: true; version: number } | { ok: false; code: 'stale' | 'not_found' | 'unchanged' } => {
      const row = db.prepare(RAW).get(pageId) as PageRaw | undefined;
      if (!row || row.archived === 1) return { ok: false, code: 'not_found' };
      if (row.draft_version !== draftVersion) return { ok: false, code: 'stale' };
      const draft = canonical(row.draft);
      if (draft === null) return { ok: false, code: 'not_found' };
      if (canonical(row.published) === draft) return { ok: false, code: 'unchanged' };
      const version = row.draft_version + 1;
      const at = nowIso();
      const by = actor.kind === 'staff' ? (actor.id ?? null) : null;
      db.prepare('UPDATE site_pages SET published = ?, published_version = ?, draft_version = ?, published_at = ?, published_by = ?, updated_at = ? WHERE id = ?').run(draft, version, version, at, by, at, pageId);
      db.prepare('INSERT INTO site_page_versions (page_id, version, content, published_at, published_by) VALUES (?, ?, ?, ?, ?)').run(pageId, version, draft, at, by);
      db.prepare('DELETE FROM site_page_versions WHERE page_id = ? AND version NOT IN (SELECT version FROM site_page_versions WHERE page_id = ? ORDER BY version DESC LIMIT ?)').run(pageId, pageId, KEEP_VERSIONS);
      recordAudit(db, { actor, action: 'site.publish', target: audited(pageId), detail: { version } });
      return { ok: true, version };
    })
    .immediate();
  return done.ok ? { ...done, knowledge: syncSiteKnowledge(db, pageId) } : done;
}

/** The draft goes back to the published page. The published page, its versions and its document are untouched. */
export function discardDraft(db: Db, pageId: number, actor: Actor): { ok: true } | { ok: false; code: 'not_found' | 'unpublished' } {
  return db
    .transaction((): { ok: true } | { ok: false; code: 'not_found' | 'unpublished' } => {
      const row = db.prepare(RAW).get(pageId) as PageRaw | undefined;
      if (!row || row.archived === 1) return { ok: false, code: 'not_found' };
      if (row.published === null) return { ok: false, code: 'unpublished' };
      db.prepare('UPDATE site_pages SET draft = ?, draft_version = draft_version + 1, updated_at = ? WHERE id = ?').run(row.published, nowIso(), pageId);
      recordAudit(db, { actor, action: 'site.discard', target: audited(pageId) });
      return { ok: true };
    })
    .immediate();
}

/** Copies one of the page's own published versions into the draft; publishing it is a separate step. */
export function restoreVersion(db: Db, pageId: number, version: number, actor: Actor): { ok: true } | { ok: false; code: 'not_found' } {
  return db
    .transaction((): { ok: true } | { ok: false; code: 'not_found' } => {
      const row = db.prepare(RAW).get(pageId) as PageRaw | undefined;
      const stored = db.prepare('SELECT content FROM site_page_versions WHERE page_id = ? AND version = ?').pluck().get(pageId, version) as string | undefined;
      if (!row || row.archived === 1 || stored === undefined) return { ok: false, code: 'not_found' };
      db.prepare('UPDATE site_pages SET draft = ?, draft_version = draft_version + 1, updated_at = ? WHERE id = ?').run(stored, nowIso(), pageId);
      recordAudit(db, { actor, action: 'site.restore', target: audited(pageId), detail: { version } });
      return { ok: true };
    })
    .immediate();
}

// ───────────── pages ─────────────

/** A new page's one blank hero, in the label's words. */
function blankContent(label: string): PageContent {
  return PageContentSchema.parse({
    sections: [{ id: 's1', kind: 'hero', headline: label, text: 'Tell visitors what this page is about.', button_label: 'Book a visit', button_action: 'book', art: 'smile' }],
    seo: { title: label, description: 'Add a short description for search results.' },
  });
}

/** A page that is blank or a copy of another's draft; unpublished, so the site does not serve it until it is published. */
export function createPage(
  db: Db,
  input: { nav_label: string; key: string; copy_of?: number },
  actor: Actor,
): { ok: true; id: number } | { ok: false; code: 'bad_label' | 'bad_key' | 'reserved_key' | 'key_taken' | 'too_many_pages' | 'not_found' } {
  const label = NavLabelSchema.safeParse(input.nav_label);
  if (!label.success) return { ok: false, code: 'bad_label' };
  if (!KEY_PATTERN.test(input.key) || DIGIT_RUN.test(input.key)) return { ok: false, code: 'bad_key' };
  if (RESERVED_KEYS.includes(input.key)) return { ok: false, code: 'reserved_key' };
  return db
    .transaction((): ReturnType<typeof createPage> => {
      if (db.prepare('SELECT 1 FROM site_pages WHERE key = ?').pluck().get(input.key) !== undefined) return { ok: false, code: 'key_taken' };
      if ((db.prepare('SELECT count(*) FROM site_pages WHERE archived = 0').pluck().get() as number) >= MAX_PAGES) return { ok: false, code: 'too_many_pages' };
      let content = blankContent(label.data);
      if (input.copy_of !== undefined) {
        const source = pageById(db, input.copy_of);
        if (!source || source.archived) return { ok: false, code: 'not_found' };
        content = source.draft;
      }
      const at = nowIso();
      const id = Number(
        db
          .prepare(
            `INSERT INTO site_pages (key, path, nav_label, position, in_nav, draft, draft_version, created_at, updated_at)
             VALUES (?, ?, ?, (SELECT coalesce(max(position), 0) + 1 FROM site_pages), 1, ?, 1, ?, ?)`,
          )
          .run(input.key, `/${input.key}`, label.data, JSON.stringify(content), at, at).lastInsertRowid,
      );
      recordAudit(db, { actor, action: 'site.page_create', target: audited(id), detail: { key: input.key } });
      return { ok: true, id };
    })
    .immediate();
}

/** Hides the page and removes its website document. Home stays. */
export function archivePage(db: Db, pageId: number, actor: Actor): { ok: true } | { ok: false; code: 'not_found' | 'home' } {
  const done = db
    .transaction((): { ok: true } | { ok: false; code: 'not_found' | 'home' } => {
      const row = db.prepare(RAW).get(pageId) as PageRaw | undefined;
      if (!row || row.archived === 1) return { ok: false, code: 'not_found' };
      if (row.key === 'home' || row.path === '/') return { ok: false, code: 'home' };
      db.prepare('UPDATE site_pages SET archived = 1, updated_at = ? WHERE id = ?').run(nowIso(), pageId);
      recordAudit(db, { actor, action: 'site.page_archive', target: audited(pageId) });
      return { ok: true };
    })
    .immediate();
  if (done.ok) syncSiteKnowledge(db, pageId);
  return done;
}

// ───────────── reads ─────────────

/** The page as the editor loads it, or null for an unknown or archived page. */
export function pageDetail(db: Db, pageId: number, at: Date): PageDetail | null {
  const row = pageById(db, pageId);
  if (!row || row.archived) return null;
  const page = pageSummaries(db, at).find((p) => p.id === pageId) as SitePageSummary;
  return {
    page,
    draft: row.draft,
    draft_version: row.draft_version,
    published: row.published,
    published_version: row.published_version,
    issues: fieldIssues(row.draft, humanFirstName(getAssistantSettings(db))),
  };
}

/** The page's latest 20 published versions, newest first, each with the publishing staff member's display name. */
export function listVersions(db: Db, pageId: number): { version: number; published_at: string; published_by: string | null }[] | null {
  if (db.prepare('SELECT 1 FROM site_pages WHERE id = ? AND archived = 0').pluck().get(pageId) === undefined) return null;
  return db
    .prepare(
      `SELECT v.version, v.published_at, CASE WHEN a.id IS NULL THEN NULL ELSE trim(a.first_name || ' ' || a.last_name) END AS published_by
         FROM site_page_versions v LEFT JOIN agents a ON a.id = v.published_by
        WHERE v.page_id = ? ORDER BY v.version DESC LIMIT ?`,
    )
    .all(pageId, KEEP_VERSIONS) as { version: number; published_at: string; published_by: string | null }[];
}
