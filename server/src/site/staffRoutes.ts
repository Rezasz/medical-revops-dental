// The Website page's API (FD-67), on the app host, for any signed-in user: the pages with their 30-day numbers, the
// site's stats, and a page's preview. The preview is the page rendered in preview mode (no script but the JSON-LD, no
// beacon, no widget) under a policy that starts with `sandbox`, so even framed by the staff app it runs nothing and
// reaches nothing of the app's origin; its stylesheets and art are the site's `both` routes.

import type { FastifyInstance } from 'fastify';
import type { SitePageSummary, SiteStats, SiteTheme } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireUser, sendError } from '../http.js';
import { now } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { siteOrigin } from './host.js';
import { renderPage } from './html.js';
import { ASSETS_VERSION } from './routes.js';
import { getSiteTheme, navOf, pageById, pageSummaries, siteStats } from './store.js';

/** The preview's policy: sandboxed, styles and images from the app's origin only, framed only by the app. */
export const PREVIEW_CSP = "sandbox; default-src 'none'; style-src 'self'; img-src 'self' data:; frame-ancestors 'self'";

const PREVIEW_QUERY = { type: 'object', properties: { state: { type: 'string', enum: ['draft', 'published'] } } };

export async function siteStaffRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, env, log } = deps;
  const user = { preHandler: requireUser };

  app.get('/api/site/pages', user, async (): Promise<{ pages: SitePageSummary[]; site_url: string; theme: SiteTheme }> => ({
    pages: pageSummaries(db, now()),
    site_url: siteOrigin(env),
    theme: getSiteTheme(db),
  }));

  app.get('/api/site/stats', user, async (): Promise<SiteStats> => siteStats(db, now()));

  app.get<{ Params: { id: string }; Querystring: { state?: 'draft' | 'published' } }>(
    '/api/site/pages/:id/preview',
    { ...user, schema: { querystring: PREVIEW_QUERY } },
    async (req, reply) => {
      const id = intParam(req.params.id);
      const page = id === null ? null : pageById(db, id);
      const content = req.query.state === 'draft' ? page?.draft : page?.published;
      if (!page || !content) return sendError(reply, 404, 'not_found');
      const html = renderPage({
        page,
        content,
        nav: navOf(db),
        profile: getPracticeProfile(db, log),
        theme: getSiteTheme(db),
        assetsVersion: ASSETS_VERSION,
        mode: 'preview',
        fictional: env.DATA_MODE === 'fictional',
        origin: siteOrigin(env),
      });
      return reply
        .header('content-security-policy', PREVIEW_CSP)
        .header('x-content-type-options', 'nosniff')
        .header('referrer-policy', 'strict-origin-when-cross-origin')
        .header('cache-control', 'no-store')
        .type('text/html; charset=utf-8')
        .send(html);
    },
  );
}
