import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';
import type { SitePageSummary, SiteStats } from '../contracts.js';
import { setClockForTests } from '../lib/clock.js';
import { seedSite } from './seed.js';
import { countSite, recordView } from './store.js';

const APP = 'prima.example.test';
const SITE = 'site.prima.example.test';
const PREVIEW_CSP = "sandbox; default-src 'none'; style-src 'self'; img-src 'self' data:; frame-ancestors 'self'";
const T0 = Date.parse('2026-11-10T10:00:00-07:00');

let t: TestApp | null = null;
afterEach(async () => {
  setClockForTests(null);
  await t?.cleanup();
  t = null;
});

async function rig(): Promise<{ a: TestApp; staff: string }> {
  setClockForTests(() => T0);
  t = await buildTestApp();
  seedSite(t.db);
  const member = seedAgent(t.db, { role: 'staff', first_name: 'Odile', last_name: 'Marsh', email: 'odile.marsh@example.com' });
  return { a: t, staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }) };
}
const get = (a: TestApp, url: string, cookie: string | null, host = APP) => a.app.inject({ method: 'GET', url, headers: { host, ...(cookie ? { cookie } : {}) } });
const idOf = (a: TestApp, key: string): number => a.db.prepare('SELECT id FROM site_pages WHERE key = ?').pluck().get(key) as number;

describe('the website staff API', () => {
  it('pages and stats for any signed-in user, on the app host only', async () => {
    const { a, staff } = await rig();
    for (const url of ['/api/site/pages', '/api/site/stats', `/api/site/pages/${idOf(a, 'home')}/preview`]) {
      expect((await get(a, url, null)).statusCode, url).toBe(401);
      const onSite = await get(a, url, staff, SITE);
      expect([url, onSite.statusCode, onSite.json()]).toEqual([url, 404, { error: 'not_found' }]);
    }
    const team = idOf(a, 'team');
    recordView(a.db, team, '203.0.113.7', 'Mozilla/5.0');
    recordView(a.db, team, '203.0.113.8', 'Mozilla/5.0');
    countSite(a.db, team, 'chats');
    a.db.prepare("UPDATE site_pages SET draft = replace(draft, 'Meet the team', 'Our people'), draft_version = 2 WHERE key = 'team'").run();
    a.db.prepare("UPDATE site_pages SET published = NULL, published_version = NULL WHERE key = 'invisalign'").run();

    const pages = await get(a, '/api/site/pages', staff);
    expect([pages.statusCode]).toEqual([200]);
    const body = pages.json<{ pages: SitePageSummary[]; site_url: string; theme: unknown }>();
    expect(body.site_url).toBe(`https://${SITE}`);
    expect(body.theme).toEqual({ primary: '#0F766E', accent: '#F59E0B', font: 'rounded', mark: 'tooth' });
    expect(body.pages.map((p) => [p.key, p.state])).toEqual([
      ['home', 'published'],
      ['new_patients', 'published'],
      ['emergency', 'published'],
      ['invisalign', 'unpublished'],
      ['insurance', 'published'],
      ['team', 'draft_changes'],
      ['contact', 'published'],
    ]);
    expect(body.pages.find((p) => p.key === 'team')).toMatchObject({ path: '/team', nav_label: 'Meet the team', in_nav: true, published_by: null, views_30d: 2, visitors_30d: 2, conversions_30d: 1, conversion_rate: 0.5 });

    const stats = await get(a, '/api/site/stats', staff);
    expect(stats.statusCode).toBe(200);
    expect(stats.json<SiteStats>()).toMatchObject({ days: 30, visitors: 2, views: 2, chats: 1, bookings: 0, forms: 0, visitor_to_booking: 0 });
    expect(stats.json<SiteStats>().trend).toHaveLength(30);
  });

  it('the preview carries its CSP word for word, `sandbox` first, and serves no beacon or widget', async () => {
    const { a, staff } = await rig();
    const team = idOf(a, 'team');
    a.db.prepare("UPDATE site_pages SET draft = replace(draft, 'Meet the team', 'Our people'), draft_version = 2 WHERE key = 'team'").run();
    for (const [query, shows, hides] of [
      ['', 'Meet the team', 'Our people'],
      ['?state=published', 'Meet the team', 'Our people'],
      ['?state=draft', 'Our people', 'Meet the team</h1>'],
    ] as const) {
      const res = await get(a, `/api/site/pages/${team}/preview${query}`, staff);
      expect([query, res.statusCode, res.headers['content-type']]).toEqual([query, 200, 'text/html; charset=utf-8']);
      expect(res.headers['content-security-policy']).toBe(PREVIEW_CSP);
      expect(res.headers['content-security-policy']?.toString().split(';')[0]).toBe('sandbox');
      expect([res.headers['x-content-type-options'], res.headers['cache-control'], res.headers['referrer-policy']]).toEqual(['nosniff', 'no-store', 'strict-origin-when-cross-origin']);
      expect(res.body).toContain(shows);
      expect(res.body).not.toContain(hides);
      expect(res.body).toContain('data-mode="preview"');
      // No script at all but the JSON-LD; no beacon, no widget, no chat link.
      expect(res.body).not.toMatch(/site\.js|widget|data-chat|sendBeacon|<script(?! type="application\/ld\+json")/);
    }
    expect((await get(a, `/api/site/pages/${team}/preview?state=other`, staff)).statusCode).toBe(400);
    expect((await get(a, '/api/site/pages/9999/preview', staff)).statusCode).toBe(404);
    expect((await get(a, '/api/site/pages/x/preview', staff)).statusCode).toBe(404);
    // A page never published has no published preview, but its draft has one.
    a.db.prepare("UPDATE site_pages SET published = NULL, published_version = NULL WHERE key = 'invisalign'").run();
    const inv = idOf(a, 'invisalign');
    expect((await get(a, `/api/site/pages/${inv}/preview`, staff)).statusCode).toBe(404);
    expect((await get(a, `/api/site/pages/${inv}/preview?state=draft`, staff)).statusCode).toBe(200);
  });
});
