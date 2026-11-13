// The website on its own host (FD-67, D1): the pages, robots.txt, sitemap.xml, the site's assets, the chat widget's
// page and the view beacon. Every page carries the strict CSP and the other headers below, word for word; nothing
// inline, nothing from another origin. Unmatched paths on the site host get the site's own 404 page, never the SPA.
//
// Which host a route answers on (app.ts's hook): the pages match only on the site host, through the router's siteHost
// constraint, so on the app host their paths stay the SPA's; robots.txt, the sitemap, the scripts, the widget and the
// beacon are `site`; the stylesheets and the art are `both`, since the staff app's preview (staffRoutes.ts) uses them.

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppDeps } from '../deps.js';
import { sendError } from '../http.js';
import { getPracticeProfile } from '../practice/profile.js';
import { SITE_ART, SITE_MARKS } from './art.js';
import { SITE_JS, WIDGET_JS } from './client.js';
import { siteOrigin } from './host.js';
import { escapeText, renderNotFoundPage, renderPage, renderWidgetPage, themeVersion } from './html.js';
import { getSiteTheme, listPages, navOf, pageByKey, pageByPath, recordView } from './store.js';
import { SITE_CSS } from './styles.js';
import { themeCss } from './theme.js';

/** The pages' policy: scripts, styles, images, frames and fetches from the site itself only; never framed. */
export const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'";
/** The chat widget's page: the same, framed only by the site itself (FD-69 adds the embed origins). */
export const WIDGET_CSP = PAGE_CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'");
/** An SVG asset: shapes only, nothing to load or run. */
const SVG_CSP = "default-src 'none'";

/** A hash of everything the site's asset routes serve from code: the `?v=` that lets them cache for a day. */
export const ASSETS_VERSION = createHash('sha256')
  .update(JSON.stringify([SITE_CSS, SITE_JS, WIDGET_JS, SITE_ART, SITE_MARKS]))
  .digest('hex')
  .slice(0, 12);

/** A page key as the beacon, the widget and the chat send it. */
export const PAGE_KEY = /^[a-z0-9_]{1,40}$/;
/** Every public request body (D3): small JSON only. */
export const PUBLIC_BODY_LIMIT = 8192;

const PAGE_LIMIT = { max: 300, timeWindow: '1 minute' };
const BEACON_LIMIT = { max: 60, timeWindow: '1 minute' };
const ASSET_CACHE = 'public, max-age=86400';
const PAGE_CACHE = 'public, max-age=60';

/** Every /api/public answer, errors and 429s included, is never cached. Route-level onSend. */
export async function noStore(_req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<unknown> {
  reply.header('cache-control', 'no-store');
  return payload;
}

/** The headers every site page, the widget and the site's 404 page carry. */
export function pageHeaders(reply: FastifyReply, csp: string, fictional: boolean): FastifyReply {
  reply
    .header('content-security-policy', csp)
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'strict-origin-when-cross-origin')
    .header('permissions-policy', 'camera=(), microphone=(), geolocation=()')
    .header('cross-origin-opener-policy', 'same-origin');
  if (fictional) reply.header('x-robots-tag', 'noindex, nofollow');
  return reply;
}

/** The site's 404 page, as HTML with status 404. */
export function sendSiteNotFound(deps: Pick<AppDeps, 'db' | 'env' | 'log'>, reply: FastifyReply): FastifyReply {
  const fictional = deps.env.DATA_MODE === 'fictional';
  const home = listPages(deps.db)[0];
  const html = renderNotFoundPage({
    nav: navOf(deps.db),
    profile: getPracticeProfile(deps.db, deps.log),
    theme: getSiteTheme(deps.db),
    assetsVersion: ASSETS_VERSION,
    fictional,
    origin: siteOrigin(deps.env),
    homeKey: home?.key ?? 'home',
  });
  return pageHeaders(reply, PAGE_CSP, fictional).code(404).header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(html);
}

const BEACON_BODY = {
  type: 'object',
  required: ['page'],
  properties: { page: { type: 'string', pattern: PAGE_KEY.source }, utm: { type: 'object' } },
};

export async function siteRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, env, log } = deps;
  const fictional = env.DATA_MODE === 'fictional';
  const origin = siteOrigin(env);

  // ── pages ──
  const servePage = async (req: FastifyRequest, reply: FastifyReply) => {
    const path = req.url.split('?')[0] ?? '';
    const page = pageByPath(db, path);
    if (!page?.published) return sendSiteNotFound(deps, reply);
    const theme = getSiteTheme(db);
    const profile = getPracticeProfile(db, log);
    const nav = navOf(db);
    // The published version, and a hash of everything else the page shows: the theme, the profile, the nav and assets.
    const rest = createHash('sha256').update(JSON.stringify([themeVersion(theme), profile, nav, ASSETS_VERSION, fictional])).digest('hex').slice(0, 12);
    const etag = `"${page.published_version ?? 0}-${rest}"`;
    pageHeaders(reply, PAGE_CSP, fictional).header('cache-control', PAGE_CACHE).header('etag', etag);
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    const html = renderPage({ page, content: page.published, nav, profile, theme, assetsVersion: ASSETS_VERSION, mode: 'live', fictional, origin });
    return reply.type('text/html; charset=utf-8').send(html);
  };
  const pageRoute = { constraints: { siteHost: 'site' }, config: { host: 'site' as const, rateLimit: PAGE_LIMIT } };
  app.get('/', pageRoute, servePage);
  app.get('/*', pageRoute, servePage);

  app.get('/robots.txt', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (_req, reply) => {
    // A demo on fictional data is never indexed.
    const body = fictional ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`;
    return pageHeaders(reply, PAGE_CSP, fictional).header('cache-control', PAGE_CACHE).type('text/plain; charset=utf-8').send(body);
  });

  app.get('/sitemap.xml', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (_req, reply) => {
    const urls = listPages(db)
      .filter((p) => p.published !== null)
      .map((p) => `<url><loc>${escapeText(`${origin}${p.path}`)}</loc></url>`);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>\n`;
    return pageHeaders(reply, PAGE_CSP, fictional).header('cache-control', PAGE_CACHE).type('application/xml; charset=utf-8').send(xml);
  });

  // ── assets: a day in the cache behind ?v= ──
  const asset = (reply: FastifyReply, type: string, body: string) =>
    reply.header('cache-control', ASSET_CACHE).header('x-content-type-options', 'nosniff').type(type).send(body);
  app.get('/assets/site/site.css', { config: { host: 'both', rateLimit: PAGE_LIMIT } }, async (_req, reply) => asset(reply, 'text/css; charset=utf-8', SITE_CSS));
  app.get('/assets/site/theme.css', { config: { host: 'both', rateLimit: PAGE_LIMIT } }, async (_req, reply) =>
    asset(reply, 'text/css; charset=utf-8', themeCss(getSiteTheme(db))),
  );
  app.get('/assets/site/site.js', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (_req, reply) => asset(reply, 'text/javascript; charset=utf-8', SITE_JS));
  app.get('/assets/site/widget.js', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (_req, reply) =>
    asset(reply, 'text/javascript; charset=utf-8', WIDGET_JS),
  );
  const svgFrom = (set: Readonly<Record<string, string>>) => async (req: FastifyRequest<{ Params: { file: string } }>, reply: FastifyReply) => {
    const name = /^([a-z]{1,20})\.svg$/.exec(req.params.file)?.[1];
    const svg = name !== undefined && Object.hasOwn(set, name) ? set[name] : undefined;
    if (svg === undefined) return reply.callNotFound();
    return asset(reply.header('content-security-policy', SVG_CSP), 'image/svg+xml', svg);
  };
  app.get('/assets/site/art/:file', { config: { host: 'both', rateLimit: PAGE_LIMIT } }, svgFrom(SITE_ART));
  app.get('/assets/site/mark/:file', { config: { host: 'both', rateLimit: PAGE_LIMIT } }, svgFrom(SITE_MARKS));

  // ── the chat widget's page (site.js frames it; without script the bubble links to it) ──
  app.get<{ Querystring: { page?: string } }>('/widget', { config: { host: 'site', rateLimit: PAGE_LIMIT } }, async (req, reply) => {
    const key = typeof req.query.page === 'string' && PAGE_KEY.test(req.query.page) ? req.query.page : 'home';
    const html = renderWidgetPage({ pageKey: key, profile: getPracticeProfile(db, log), theme: getSiteTheme(db), assetsVersion: ASSETS_VERSION, fictional });
    return pageHeaders(reply, WIDGET_CSP, fictional).header('cache-control', PAGE_CACHE).type('text/html; charset=utf-8').send(html);
  });

  // ── the view beacon (D3): counts without cookies; neither the IP nor the user agent is kept or logged ──
  app.post<{ Body: { page: string } }>(
    '/api/public/site/view',
    { bodyLimit: PUBLIC_BODY_LIMIT, schema: { body: BEACON_BODY }, onSend: noStore, config: { host: 'site', rateLimit: BEACON_LIMIT } },
    async (req, reply) => {
      const key = req.body.page;
      // 'embed' (FD-69's widget on another site) counts for the site only.
      const pageId = key === 'embed' ? 0 : pageByKey(db, key)?.id;
      if (pageId === undefined) return sendError(reply, 404, 'not_found');
      recordView(db, pageId, req.ip, String(req.headers['user-agent'] ?? ''));
      return { ok: true as const };
    },
  );
}
