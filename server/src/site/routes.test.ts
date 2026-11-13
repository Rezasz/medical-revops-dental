import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, testEnv, type TestApp } from '../../test/helpers.js';
import { setClockForTests } from '../lib/clock.js';
import { SITE_ART, SITE_MARKS } from './art.js';
import { SITE_JS, WIDGET_JS } from './client.js';
import { DIRECTIONS_PREFIX, FICTIONAL_LINE } from './html.js';
import { SITE_SEED_PAGES, seedSite } from './seed.js';
import { SITE_CSS } from './styles.js';

const SITE = 'site.prima.example.test';
const APP = 'prima.example.test';
const ORIGIN = `https://${SITE}`;
const PAGES = SITE_SEED_PAGES.map((p) => p.path);

const PAGE_HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cross-origin-opener-policy': 'same-origin',
};
const WIDGET_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'";

let webDist = '';
beforeAll(() => {
  webDist = mkdtempSync(join(tmpdir(), 'fd67-web-'));
  mkdirSync(join(webDist, 'assets'));
  writeFileSync(join(webDist, 'index.html'), '<!doctype html><title>SPA-INDEX</title>');
  writeFileSync(join(webDist, 'assets', 'app-1234.js'), 'console.log("SPA-ASSET")');
});
afterAll(() => rmSync(webDist, { recursive: true, force: true }));

let t: TestApp | null = null;
afterEach(async () => {
  setClockForTests(null);
  await t?.cleanup();
  t = null;
});

async function site(o: { web?: boolean; production?: boolean } = {}): Promise<TestApp> {
  t = await buildTestApp({ env: testEnv({ ...(o.web ? { WEB_DIST: webDist } : {}), ...(o.production ? { NODE_ENV: 'production' } : {}) }) });
  seedSite(t.db);
  return t;
}
const get = (a: TestApp, url: string, host = SITE, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> =>
  a.app.inject({ method: 'GET', url, headers: { host, ...headers } });

describe('site routes', () => {
  for (const web of [false, true]) {
    it(`the site host serves pages and never the staff API or SPA (${web ? 'with' : 'without'} a web build)`, async () => {
      const a = await site({ web });
      for (const path of PAGES) {
        const res = await get(a, path);
        expect([path, res.statusCode, res.headers['content-type']]).toEqual([path, 200, 'text/html; charset=utf-8']);
        expect(res.body, path).toMatch(/^<!doctype html>/);
        expect(res.body, path).not.toContain('SPA-');
      }
      expect((await get(a, '/')).body).toContain('Gentle dental care in Phoenix');
      expect((await get(a, '/Team', `${SITE}:443`)).statusCode).toBe(404);
      for (const url of ['/api/inbox', '/api/auth/me', '/api/site/pages', '/index.html', '/assets/app-1234.js']) {
        const res = await get(a, url);
        expect([url, res.statusCode]).toEqual([url, 404]);
        expect(res.body, url).not.toContain('SPA-');
      }
      const login = await get(a, '/login');
      expect([login.statusCode, login.body.includes("We couldn't find that page"), login.body.includes('SPA-')]).toEqual([404, true, false]);
      const staffLogin = await a.app.inject({ method: 'POST', url: '/api/auth/staff/login', headers: { host: SITE }, payload: { email: 'x@example.com', password: 'x' } });
      expect([staffLogin.statusCode, staffLogin.json()]).toEqual([404, { error: 'not_found' }]);
      // The site's own files.
      for (const [url, type] of [
        ['/robots.txt', 'text/plain; charset=utf-8'],
        ['/sitemap.xml', 'application/xml; charset=utf-8'],
        ['/assets/site/site.css', 'text/css; charset=utf-8'],
        ['/assets/site/theme.css', 'text/css; charset=utf-8'],
        ['/assets/site/site.js', 'text/javascript; charset=utf-8'],
        ['/assets/site/widget.js', 'text/javascript; charset=utf-8'],
        ['/assets/site/art/smile.svg', 'image/svg+xml'],
        ['/assets/site/mark/tooth.svg', 'image/svg+xml'],
        ['/widget?page=home', 'text/html; charset=utf-8'],
      ] as const) {
        const res = await get(a, url);
        expect([url, res.statusCode, res.headers['content-type']]).toEqual([url, 200, type]);
      }
      for (const url of ['/assets/site/art/nope.svg', '/assets/site/mark/none.svg', '/assets/site/other.js']) expect((await get(a, url)).statusCode, url).toBe(404);
      const sitemap = (await get(a, '/sitemap.xml')).body;
      for (const path of PAGES) expect(sitemap).toContain(`<loc>${ORIGIN}${path}</loc>`);
    });
  }

  it('the app host serves no site page', async () => {
    for (const web of [false, true]) {
      const a = await site({ web });
      for (const url of [...PAGES.filter((p) => p !== '/'), '/robots.txt', '/sitemap.xml', '/assets/site/site.js', '/assets/site/widget.js', '/widget', '/api/public/chat/config?page=home']) {
        for (const host of [APP, 'localhost:80', '127.0.0.1:3000']) {
          const res = await get(a, url, host);
          // A page's path is no route here: the SPA answers it when built. Every site route is the hook's 404.
          expect([url, host, res.statusCode]).toEqual([url, host, web && PAGES.includes(url) ? 200 : 404]);
          // With a web build the SPA answers its own paths; never the site's page.
          if (res.statusCode === 200) expect(res.body, url).toContain('SPA-INDEX');
          expect(res.body, url).not.toContain('Gentle dental care');
        }
      }
      // GET / is the SPA (static's own route) or the app's 404, never the home page.
      const home = await get(a, '/', APP);
      expect([home.statusCode, home.body.includes('SPA-INDEX'), home.body.includes('Gentle dental care')]).toEqual(web ? [200, true, false] : [404, false, false]);
      const beacon = await a.app.inject({ method: 'POST', url: '/api/public/site/view', headers: { host: APP }, payload: { page: 'home' } });
      expect([beacon.statusCode, beacon.json()]).toEqual([404, { error: 'not_found' }]);
      // The preview's stylesheets and the art are the site's and the app's alike.
      for (const url of ['/assets/site/site.css', '/assets/site/theme.css', '/assets/site/art/chair.svg', '/assets/site/mark/leaf.svg']) {
        expect((await get(a, url, APP)).statusCode, url).toBe(200);
      }
      await a.cleanup();
      t = null;
    }
  });

  it('pages carry the CSP and headers word for word', async () => {
    const a = await site({ production: true });
    for (const path of [...PAGES, '/no-such-page']) {
      const res = await get(a, path);
      for (const [name, value] of Object.entries(PAGE_HEADERS)) expect([path, name, res.headers[name]]).toEqual([path, name, value]);
      expect(res.headers['x-robots-tag'], path).toBe('noindex, nofollow');
      expect(res.headers['set-cookie'], path).toBeUndefined();
    }
    const home = await get(a, '/');
    expect(home.headers['cache-control']).toBe('public, max-age=60');
    const etag = String(home.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f-]+"$/);
    const again = await get(a, '/', SITE, { 'if-none-match': etag });
    expect([again.statusCode, again.body]).toEqual([304, '']);
    // Publishing a new version or changing the theme moves the tag.
    a.db.prepare("UPDATE site_pages SET published_version = 2 WHERE key = 'home'").run();
    expect((await get(a, '/', SITE, { 'if-none-match': etag })).statusCode).toBe(200);

    const widget = await get(a, '/widget?page=team');
    expect(widget.headers['content-security-policy']).toBe(WIDGET_CSP);
    for (const [name, value] of Object.entries(PAGE_HEADERS)) if (name !== 'content-security-policy') expect([name, widget.headers[name]]).toEqual([name, value]);
    expect(widget.body).toContain('data-page="team"');
    expect((await get(a, '/widget?page=%3Cx%3E')).body).toContain('data-page="home"');

    for (const url of ['/assets/site/site.css', '/assets/site/site.js', '/assets/site/widget.js', '/assets/site/art/smile.svg', '/assets/site/theme.css']) {
      const res = await get(a, `${url}?v=1`);
      expect([url, res.headers['cache-control'], res.headers['x-content-type-options']]).toEqual([url, 'public, max-age=86400', 'nosniff']);
    }
    expect((await get(a, '/assets/site/art/smile.svg')).headers['content-security-policy']).toBe("default-src 'none'");
  });

  it('an unpublished or archived page is 404', async () => {
    const a = await site();
    a.db.prepare("UPDATE site_pages SET published = NULL, published_version = NULL WHERE key = 'invisalign'").run();
    a.db.prepare("UPDATE site_pages SET archived = 1 WHERE key = 'insurance'").run();
    for (const path of ['/invisalign', '/insurance']) {
      const res = await get(a, path);
      expect([path, res.statusCode, res.body.includes("We couldn't find that page")]).toEqual([path, 404, true]);
    }
    const home = (await get(a, '/')).body;
    expect(home).not.toContain('href="/insurance"');
    expect(home).not.toContain('href="/invisalign"');
    const sitemap = (await get(a, '/sitemap.xml')).body;
    expect(sitemap).not.toContain('/insurance<');
    expect(sitemap).not.toContain('/invisalign<');
    const beacon = await a.app.inject({ method: 'POST', url: '/api/public/site/view', headers: { host: SITE }, payload: { page: 'insurance' } });
    expect([beacon.statusCode, beacon.body]).toEqual([404, JSON.stringify({ error: 'not_found' })]);
  });

  it('fictional mode sends noindex and the demo line', async () => {
    const a = await site();
    for (const path of PAGES) {
      const res = await get(a, path);
      expect(res.headers['x-robots-tag'], path).toBe('noindex, nofollow');
      expect(res.body, path).toContain('<meta name="robots" content="noindex, nofollow">');
      expect(res.body, path).toContain(FICTIONAL_LINE.replace("'", '&#39;'));
    }
    expect((await get(a, '/widget?page=home')).body).toContain(FICTIONAL_LINE.replace("'", '&#39;'));
    const robots = await get(a, '/robots.txt');
    expect([robots.body, robots.headers['x-robots-tag']]).toEqual(['User-agent: *\nDisallow: /\n', 'noindex, nofollow']);
  });

  it('no rendered page or client source references another origin', async () => {
    const a = await site();
    const sources: [string, string][] = [];
    for (const path of [...PAGES, '/no-such-page', '/widget?page=home', '/robots.txt', '/sitemap.xml', '/assets/site/theme.css']) sources.push([path, (await get(a, path)).body]);
    sources.push(['site.js', SITE_JS], ['widget.js', WIDGET_JS], ['site.css', SITE_CSS]);
    for (const [name, svg] of Object.entries({ ...SITE_ART, ...SITE_MARKS })) sources.push([`${name}.svg`, svg]);
    // Identifiers, never fetched: the SVG namespace and JSON-LD's vocabulary.
    const names = new Set(['http://www.w3.org/2000/svg', 'https://schema.org', 'http://www.sitemaps.org/schemas/sitemap/0.9']);
    let directions = 0;
    for (const [name, text] of sources) {
      for (const m of text.matchAll(/(?:https?:)?\/\/[^\s"'<>)\\]+/gi)) {
        const url = m[0];
        if (url.startsWith(`${ORIGIN}/`) || url === ORIGIN || names.has(url)) continue;
        if (url.startsWith(DIRECTIONS_PREFIX.replace('&', '&amp;'))) {
          directions++;
          continue;
        }
        // A regex or comment in the scripts is not a URL; anything else is.
        if (/\.js$/.test(name) && !/^https?:/i.test(url)) continue;
        expect.fail(`${name}: ${url}`);
      }
      // Nothing inline: no style attribute or element, no handler attribute, no script with a body but JSON-LD.
      if (!name.endsWith('.js') && !name.endsWith('.css') && !name.endsWith('.svg')) {
        expect(text, name).not.toMatch(/<style|\sstyle=|\son[a-z]+=|javascript:/i);
        for (const s of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
          if (s[2] !== '') expect(s[1], name).toBe(' type="application/ld+json"');
        }
      }
      if (name.endsWith('.svg')) expect(text, name).not.toMatch(/<script|<style|href=|<foreignObject|\son[a-z]+=/i);
    }
    expect(directions).toBeGreaterThan(0);
  });

  it('a view beacon counts once, answers no-store, skips bots and holds to 60 a minute per IP', async () => {
    setClockForTests(() => Date.parse('2026-11-10T10:00:00-07:00'));
    const a = await site();
    const beacon = (page: string, ua = 'Mozilla/5.0 (X11; Linux x86_64)', ip = '203.0.113.7') =>
      a.app.inject({ method: 'POST', url: '/api/public/site/view', headers: { host: SITE, 'user-agent': ua, origin: ORIGIN }, remoteAddress: ip, payload: { page } });
    const res = await beacon('team');
    expect([res.statusCode, res.json(), res.headers['cache-control']]).toEqual([200, { ok: true }, 'no-store']);
    expect((await beacon('team', 'Googlebot/2.1')).json()).toEqual({ ok: true });
    expect((await beacon('embed')).statusCode).toBe(200);
    const day = a.db.prepare('SELECT page_id, views, visitors FROM site_daily ORDER BY page_id').all();
    const teamId = a.db.prepare("SELECT id FROM site_pages WHERE key = 'team'").pluck().get();
    expect(day).toEqual([
      { page_id: 0, views: 2, visitors: 1 },
      { page_id: teamId, views: 1, visitors: 1 },
    ]);
    for (const page of ['', 'x'.repeat(41), 'Team', '../team']) expect((await beacon(page)).statusCode, page).toBe(400);
    const big = await a.app.inject({ method: 'POST', url: '/api/public/site/view', headers: { host: SITE, 'content-type': 'application/json' }, payload: JSON.stringify({ page: 'home', pad: 'x'.repeat(9000) }) });
    expect(big.statusCode).toBe(413);
    // A beacon posted from the app's origin is refused before anything counts.
    const cross = await a.app.inject({ method: 'POST', url: '/api/public/site/view', headers: { host: SITE, origin: `https://${APP}` }, payload: { page: 'home' } });
    expect([cross.statusCode, cross.json()]).toEqual([403, { error: 'bad_origin' }]);
    // 60 a minute per IP: the 61st from one IP is refused; another IP is not held back.
    const codes: number[] = [];
    for (let i = 0; i < 61; i++) codes.push((await beacon('home', 'Mozilla/5.0', '198.51.100.20')).statusCode);
    expect([codes.slice(0, 60).every((c) => c === 200), codes[60]]).toEqual([true, 429]);
    const held = await beacon('home', 'Mozilla/5.0', '198.51.100.20');
    expect([held.statusCode, held.headers['cache-control']]).toEqual([429, 'no-store']);
    expect((await beacon('home', 'Mozilla/5.0', '198.51.100.21')).statusCode).toBe(200);
  });
});
