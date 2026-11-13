// The website's store (FD-67, decision D3): pages and their published versions, the cookieless daily counts, the
// visitor marks and the visit attributions. A visitor is a 16-byte HMAC of the IP and the user agent under a salt that
// is replaced every practice day; neither value is stored, and marks older than yesterday are deleted by each day's
// first beacon. Days are practice days (America/Phoenix) from the clock. Nothing here logs.

import { createHmac, randomBytes } from 'node:crypto';
import {
  PRACTICE_TIME_ZONE,
  type Attribution,
  type AttributionSource,
  type PageContent,
  type SitePageSummary,
  type SiteStats,
  type SiteTheme,
} from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { now, nowIso } from '../lib/clock.js';
import { addDays, localParts, type LocalDate } from '../lib/time.js';
import { PageContentSchema } from './sections.js';
import { DEFAULT_SITE_THEME, SiteThemeSchema } from './theme.js';

export interface SitePageRow {
  id: number;
  key: string;
  path: string;
  nav_label: string;
  position: number;
  in_nav: boolean;
  draft: PageContent;
  draft_version: number;
  published: PageContent | null;
  published_version: number | null;
  archived: boolean;
}

interface PageRaw {
  id: number;
  key: string;
  path: string;
  nav_label: string;
  position: number;
  in_nav: number;
  draft: string;
  draft_version: number;
  published: string | null;
  published_version: number | null;
  published_at: string | null;
  published_by: number | null;
  archived: number;
}

/** Stored content that no longer parses reads as unpublished (null), never as a half page. */
function content(text: string | null): PageContent | null {
  if (text === null) return null;
  const parsed = PageContentSchema.safeParse(parseJson<unknown>(text, null));
  return parsed.success ? parsed.data : null;
}

function toRow(r: PageRaw): SitePageRow {
  const published = content(r.published);
  return {
    id: r.id,
    key: r.key,
    path: r.path,
    nav_label: r.nav_label,
    position: r.position,
    in_nav: r.in_nav === 1,
    draft: content(r.draft) ?? (published as PageContent),
    draft_version: r.draft_version,
    published,
    published_version: published === null ? null : r.published_version,
    archived: r.archived === 1,
  };
}

const PAGE_COLUMNS = 'id, key, path, nav_label, position, in_nav, draft, draft_version, published, published_version, published_at, published_by, archived';

/**
 * A page, published as version 1 by the system (the seed; FD-68's editor writes its own). The content is checked
 * against the schema first. Returns the page's id.
 */
export function insertPage(db: Db, p: { key: string; path: string; nav_label: string; position: number; content: PageContent; in_nav?: boolean }): number {
  const checked = PageContentSchema.parse(p.content);
  const json = JSON.stringify(checked);
  const at = nowIso();
  return db.transaction(() => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO site_pages (key, path, nav_label, position, in_nav, draft, draft_version, published, published_version, published_at, published_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, NULL, ?, ?)`,
        )
        .run(p.key, p.path, p.nav_label, p.position, p.in_nav === false ? 0 : 1, json, json, at, at, at).lastInsertRowid,
    );
    db.prepare('INSERT INTO site_page_versions (page_id, version, content, published_at, published_by) VALUES (?, 1, ?, ?, NULL)').run(id, json, at);
    return id;
  })();
}

/** The site's pages that are not archived, in nav order, published or not. */
export function listPages(db: Db): SitePageRow[] {
  const rows = db.prepare(`SELECT ${PAGE_COLUMNS} FROM site_pages WHERE archived = 0 ORDER BY position, id`).all() as PageRaw[];
  return rows.map(toRow);
}

export function pageById(db: Db, id: number): SitePageRow | null {
  const r = db.prepare(`SELECT ${PAGE_COLUMNS} FROM site_pages WHERE id = ?`).get(id) as PageRaw | undefined;
  return r ? toRow(r) : null;
}

/** The page at a path: published, not archived; else null. */
export function pageByPath(db: Db, path: string): SitePageRow | null {
  const r = db.prepare(`SELECT ${PAGE_COLUMNS} FROM site_pages WHERE path = ? AND archived = 0 AND published IS NOT NULL`).get(path) as PageRaw | undefined;
  const row = r ? toRow(r) : null;
  return row && row.published !== null ? row : null;
}

/** The page with a key: published, not archived; else null. */
export function pageByKey(db: Db, key: string): SitePageRow | null {
  const r = db.prepare(`SELECT ${PAGE_COLUMNS} FROM site_pages WHERE key = ? AND archived = 0 AND published IS NOT NULL`).get(key) as PageRaw | undefined;
  const row = r ? toRow(r) : null;
  return row && row.published !== null ? row : null;
}

/** The nav: published pages marked in_nav, in order. */
export function navOf(db: Db): { label: string; path: string }[] {
  return listPages(db)
    .filter((p) => p.in_nav && p.published !== null)
    .map((p) => ({ label: p.nav_label, path: p.path }));
}

// ───────────── the theme ─────────────

const THEME_KEY = 'site_theme';

/** The saved theme, or the seed's when none is saved or the saved one no longer parses. */
export function getSiteTheme(db: Db): SiteTheme {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(THEME_KEY) as string | undefined;
  const parsed = SiteThemeSchema.safeParse(parseJson<unknown>(value, null));
  return parsed.success ? parsed.data : { ...DEFAULT_SITE_THEME };
}

/** Writes the theme unless one is saved (the seed); true when written. */
export function seedSiteTheme(db: Db, t: SiteTheme): boolean {
  const checked = SiteThemeSchema.parse(t);
  return db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').run(THEME_KEY, JSON.stringify(checked)).changes === 1;
}

/** Parses with the theme schema and saves it (the editor's Site look); throws on a theme the schema refuses. */
export function saveSiteTheme(db: Db, t: SiteTheme): SiteTheme {
  const checked = SiteThemeSchema.parse(t);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(THEME_KEY, JSON.stringify(checked));
  return checked;
}

// ───────────── days, salt and marks ─────────────

export const practiceDay = (at: Date): LocalDate => localParts(at, PRACTICE_TIME_ZONE).date;

const SALT_KEY = 'site_visit_salt';

/**
 * The practice day's salt, made on the day's first call: a new one replaces yesterday's, and the visitor marks and
 * chat-start marks from before yesterday are deleted with it. Runs in the caller's transaction (IMMEDIATE, so two
 * connections cannot each make a salt for the same day).
 */
export function daySalt(db: Db, day: LocalDate): Buffer {
  const stored = parseJson<{ day?: unknown; salt?: unknown } | null>(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(SALT_KEY) as string | undefined, null);
  if (stored && stored.day === day && typeof stored.salt === 'string') {
    const salt = Buffer.from(stored.salt, 'base64');
    if (salt.length === 32) return salt;
  }
  const salt = randomBytes(32);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(SALT_KEY, JSON.stringify({ day, salt: salt.toString('base64') }));
  const yesterday = addDays(day, -1);
  db.prepare('DELETE FROM site_visitor_marks WHERE day < ?').run(yesterday);
  db.prepare('DELETE FROM site_chat_starts WHERE day < ?').run(yesterday);
  return salt;
}

/** The first 16 bytes of HMAC-SHA256 under the salt: a mark that names nobody and cannot be reversed. */
export function markOf(salt: Buffer, text: string): Buffer {
  return createHmac('sha256', salt).update(text).digest().subarray(0, 16);
}

const write = <T>(db: Db, fn: () => T): T => db.transaction(fn).immediate();

const COUNTS = { views: 'views', chats: 'chats', bookings: 'bookings', forms: 'forms', visitors: 'visitors' } as const;

function bump(db: Db, day: LocalDate, pageId: number, what: keyof typeof COUNTS): void {
  const col = COUNTS[what];
  db.prepare(`INSERT INTO site_daily (day, page_id, ${col}) VALUES (?, ?, 1) ON CONFLICT (day, page_id) DO UPDATE SET ${col} = ${col} + 1`).run(day, pageId);
}

/** One more on the page's row and on row 0 (the whole site) for the practice day; page 0 counts only once. */
export function countSite(db: Db, pageId: number, what: 'views' | 'chats' | 'bookings' | 'forms', at: Date = now()): void {
  const day = practiceDay(at);
  write(db, () => {
    bump(db, day, 0, what);
    if (pageId !== 0) bump(db, day, pageId, what);
  });
}

/** A new mark for the page or for row 0 adds one visitor there. Neither the IP nor the user agent is kept. */
export function markVisitor(db: Db, pageId: number, ip: string, ua: string, at: Date = now()): void {
  const day = practiceDay(at);
  write(db, () => {
    const mark = markOf(daySalt(db, day), `${ip}\n${ua}`);
    for (const id of pageId === 0 ? [0] : [0, pageId]) {
      const added = db.prepare('INSERT INTO site_visitor_marks (day, mark, page_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(day, mark, id).changes;
      if (added === 1) bump(db, day, id, 'visitors');
    }
  });
}

const BOT = /bot|crawl|spider|preview|headless/i;

/** Crawlers, link previews and headless browsers are not visitors. */
export function isBotAgent(ua: string): boolean {
  return BOT.test(ua);
}

/** A page view (the beacon): skipped for a bot; else a view and the visitor mark, in one transaction. True when counted. */
export function recordView(db: Db, pageId: number, ip: string, ua: string, at: Date = now()): boolean {
  if (isBotAgent(ua)) return false;
  write(db, () => {
    countSite(db, pageId, 'views', at);
    markVisitor(db, pageId, ip, ua, at);
  });
  return true;
}

// ───────────── attributions ─────────────

const UTM_VALUE = /^[A-Za-z0-9_.:-]{1,64}$/;
/** Our click id: mrc_ and 22 base64url characters (128 random bits), made by site.js on landing. */
const CLICK_ID = /^mrc_[A-Za-z0-9_-]{22}$/;

/** The UTM values and our click id, each kept only when it matches its pattern; anything else is dropped. */
export function parseAttribution(raw: unknown): Attribution {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: Attribution = {};
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign'] as const) {
    const v = r[key];
    if (typeof v === 'string' && UTM_VALUE.test(v)) out[key] = v;
  }
  if (typeof r.click_id === 'string' && CLICK_ID.test(r.click_id)) out.click_id = r.click_id;
  return out;
}

export function recordAttribution(db: Db, a: { source: AttributionSource; conversation_id: number | null; ref: string | null; page_id: number | null } & Attribution): number {
  const v = parseAttribution(a);
  return Number(
    db
      .prepare(
        `INSERT INTO attributions (source, conversation_id, ref, page_id, utm_source, utm_medium, utm_campaign, click_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(a.source, a.conversation_id, a.ref, a.page_id, v.utm_source ?? null, v.utm_medium ?? null, v.utm_campaign ?? null, v.click_id ?? null, nowIso()).lastInsertRowid,
  );
}

// ───────────── stats ─────────────

const WINDOW_DAYS = 30;

interface DailySums {
  views: number;
  visitors: number;
  chats: number;
  bookings: number;
  forms: number;
}

/** The window's first day: today and the 29 practice days before it. */
function windowStart(at: Date): LocalDate {
  return addDays(practiceDay(at), -(WINDOW_DAYS - 1));
}

// A chat, a booking or a form can come from a visitor no beacon counted (a bot, a blocker, the embed), and one
// visitor can convert twice; a rate over 100% would read as a fault, so it stops there. The counts stay raw.
const rate = (n: number, of: number): number | null => (of === 0 ? null : Math.min(1, n / of));

/** The whole site over the last 30 practice days, today included, from row 0. */
export function siteStats(db: Db, at: Date): SiteStats {
  const today = practiceDay(at);
  const from = windowStart(at);
  const sums = db
    .prepare(
      `SELECT coalesce(sum(views), 0) AS views, coalesce(sum(visitors), 0) AS visitors, coalesce(sum(chats), 0) AS chats,
              coalesce(sum(bookings), 0) AS bookings, coalesce(sum(forms), 0) AS forms
         FROM site_daily WHERE page_id = 0 AND day BETWEEN ? AND ?`,
    )
    .get(from, today) as DailySums;
  const byDay = new Map(
    (db.prepare('SELECT day, visitors, bookings FROM site_daily WHERE page_id = 0 AND day BETWEEN ? AND ?').all(from, today) as { day: string; visitors: number; bookings: number }[]).map((r) => [
      r.day,
      r,
    ]),
  );
  const trend = Array.from({ length: WINDOW_DAYS }, (_, i) => {
    const day = addDays(from, i);
    const r = byDay.get(day);
    return { day, visitors: r?.visitors ?? 0, bookings: r?.bookings ?? 0 };
  });
  return {
    days: WINDOW_DAYS,
    visitors: sums.visitors,
    views: sums.views,
    bookings: sums.bookings,
    forms: sums.forms,
    chats: sums.chats,
    visitor_to_booking: rate(sums.bookings, sums.visitors),
    trend,
  };
}

/**
 * The staff list: each page that is not archived, its state, who published it, and its 30 days. A published page reads
 * draft_changes only when its stored draft differs from its stored published content; the version numbers (which only
 * ever move forward, on Discard and Restore too) do not decide it.
 */
export function pageSummaries(db: Db, at: Date): SitePageSummary[] {
  const today = practiceDay(at);
  const from = windowStart(at);
  const rows = db
    .prepare(
      `SELECT p.id, p.key, p.path, p.nav_label, p.in_nav, p.draft_version, p.published_version, p.published_at, p.published IS NOT NULL AS has_published, p.draft IS NOT p.published AS draft_differs,
              CASE WHEN a.id IS NULL THEN NULL ELSE trim(a.first_name || ' ' || a.last_name) END AS published_by,
              coalesce(sum(d.views), 0) AS views, coalesce(sum(d.visitors), 0) AS visitors,
              coalesce(sum(d.chats), 0) + coalesce(sum(d.bookings), 0) + coalesce(sum(d.forms), 0) AS conversions
         FROM site_pages p
         LEFT JOIN agents a ON a.id = p.published_by
         LEFT JOIN site_daily d ON d.page_id = p.id AND d.day BETWEEN ? AND ?
        WHERE p.archived = 0
        GROUP BY p.id
        ORDER BY p.position, p.id`,
    )
    .all(from, today) as {
    id: number;
    key: string;
    path: string;
    nav_label: string;
    in_nav: number;
    draft_version: number;
    published_version: number | null;
    published_at: string | null;
    has_published: number;
    draft_differs: number;
    published_by: string | null;
    views: number;
    visitors: number;
    conversions: number;
  }[];
  return rows.map((r) => {
    const published = r.has_published === 1 && r.published_version !== null;
    return {
      id: r.id,
      key: r.key,
      path: r.path,
      nav_label: r.nav_label,
      in_nav: r.in_nav === 1,
      state: !published ? 'unpublished' : r.draft_differs === 1 ? 'draft_changes' : 'published',
      published_at: published ? r.published_at : null,
      published_by: published && r.published_by ? r.published_by : null,
      views_30d: r.views,
      visitors_30d: r.visitors,
      conversions_30d: r.conversions,
      conversion_rate: rate(r.conversions, r.visitors),
    };
  });
}
