// The sites allowed to frame the widget, /book and /forms/* (FD-69, D8): FD-5's settings key `site_embed_origins`, at
// most 10 exact `https://host[:port]` origins, no wildcard, no path. Its own module, holding only the database, so the
// site's routes (the widget) and the booking pages both read it without importing each other.

import type { Db } from '../db/core.js';

export const MAX_EMBED_ORIGINS = 10;
const KEY = 'site_embed_origins';
const HOST = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/;

/** True for an exact https origin: what `new URL(o).origin` gives back unchanged, with nothing a CSP would widen. */
export function isEmbedOrigin(o: unknown): o is string {
  if (typeof o !== 'string' || o.length > 200 || !HOST.test(o)) return false;
  try {
    return new URL(o).origin === o;
  } catch {
    return false;
  }
}

/** The stored list, each entry re-checked: a value written around the API never reaches a policy. */
export function getEmbedOrigins(db: Db): string[] {
  const raw = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(KEY) as string | undefined;
  let parsed: unknown = [];
  try {
    parsed = raw === undefined ? [] : JSON.parse(raw);
  } catch {
    parsed = [];
  }
  return Array.isArray(parsed) ? [...new Set(parsed.filter(isEmbedOrigin))].slice(0, MAX_EMBED_ORIGINS) : [];
}

export type EmbedOriginsResult = { ok: true; origins: string[]; changed: boolean } | { ok: false; code: 'invalid'; message: string };

export function saveEmbedOrigins(db: Db, input: unknown): EmbedOriginsResult {
  if (!Array.isArray(input)) return { ok: false, code: 'invalid', message: 'origins' };
  if (input.length > MAX_EMBED_ORIGINS) return { ok: false, code: 'invalid', message: `At most ${MAX_EMBED_ORIGINS} sites.` };
  const bad = input.findIndex((o) => !isEmbedOrigin(o));
  if (bad >= 0) return { ok: false, code: 'invalid', message: `origins.${bad}` };
  if (new Set(input).size !== input.length) return { ok: false, code: 'invalid', message: 'Each site once.' };
  const origins = input as string[];
  const before = getEmbedOrigins(db);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(origins));
  return { ok: true, origins, changed: JSON.stringify(before) !== JSON.stringify(origins) };
}

/** A page policy whose frame-ancestors is the site itself plus the listed origins (the embeddable pages only). */
export function framedBy(pagePolicy: string, origins: readonly string[]): string {
  const ancestors = ["'self'", ...origins.filter(isEmbedOrigin)].join(' ');
  return pagePolicy.replace("frame-ancestors 'none'", `frame-ancestors ${ancestors}`);
}

/** The `host` a framed page may post its height to: one of the listed origins, else none. */
export function embedHost(db: Db, host: unknown): string | null {
  return typeof host === 'string' && getEmbedOrigins(db).includes(host) ? host : null;
}
