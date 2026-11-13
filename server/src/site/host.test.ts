import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import type { Env } from '../env.js';
import { isSiteHost, requestHost, siteHostOf, siteOrigin } from './host.js';

const SITE = 'site.prima.example.test';
const APP = 'prima.example.test';

// A web build in a scratch folder: @fastify/static registers GET /, /index.html and the asset as app routes.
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
  await t?.cleanup();
  t = null;
});

describe('which host', () => {
  it('the raw Host header decides, lowercased and without its port; SITE_HOST or site. + the app host', () => {
    const env = testEnv();
    expect(siteHostOf(env)).toBe(SITE);
    expect(siteOrigin(env)).toBe(`https://${SITE}`);
    expect(siteHostOf(testEnv({ SITE_HOST: 'localhost', PUBLIC_URL: 'http://127.0.0.1:3967' }))).toBe('localhost');
    expect(siteOrigin(testEnv({ SITE_HOST: 'localhost', PUBLIC_URL: 'http://127.0.0.1:3967' }))).toBe('http://localhost:3967');
    expect(siteOrigin(testEnv({ PUBLIC_URL: 'https://Prima.Example.test:8443/' }))).toBe(`https://${SITE}:8443`);
    for (const raw of [SITE, `${SITE}:443`, 'SITE.Prima.Example.Test', `${SITE.toUpperCase()}:80`, `${SITE}:`]) expect(isSiteHost(raw, SITE), raw).toBe(true);
    for (const raw of [undefined, '', APP, `${APP}:443`, '127.0.0.1', '127.0.0.1:3000', 'localhost', `${SITE}.`, `x${SITE}`, `${SITE}.evil.example`, `${SITE}@evil`, '[::1]:80']) {
      expect(isSiteHost(raw, SITE), String(raw)).toBe(false);
    }
    expect(requestHost('[::1]:8080')).toBe('[::1]');
    expect(requestHost('[::1]')).toBe('[::1]');
  });
});

async function app(o: { env?: Partial<Env>; web?: boolean } = {}): Promise<TestApp> {
  t = await buildTestApp({ env: testEnv({ ...o.env, ...(o.web ? { WEB_DIST: webDist } : {}) }) });
  return t;
}
const get = (a: TestApp, url: string, headers: Record<string, string> = {}) => a.app.inject({ method: 'GET', url, headers: { host: SITE, ...headers } });

describe('the site host', () => {
  for (const nodeEnv of ['test', 'production'] as const) {
    for (const web of [false, true]) {
      it(`never serves the staff API, the login or the SPA's files; an unknown path is the site's 404 page (${nodeEnv}, ${web ? 'with' : 'without'} a web build)`, async () => {
        const a = await app({ env: { NODE_ENV: nodeEnv }, web });
        for (const url of ['/api/inbox', '/api/auth/me', '/api/health', '/api/staff', '/login', '/index.html', '/assets/app-1234.js', '/webhooks/sms', '/%61pi/inbox']) {
          for (const host of [SITE, `${SITE}:443`, 'Site.Prima.Example.Test']) {
            const res = await get(a, url, { host });
            expect([res.statusCode, url, host]).toEqual([404, url, host]);
            expect(res.body, `${url} on ${host}`).not.toContain('SPA-');
            // An app route is the API's plain 404; an unmatched path is the site's own page.
            if (res.headers['content-type']?.toString().startsWith('application/json')) expect(res.json(), url).toEqual({ error: 'not_found' });
            else expect(res.body, url).toContain("We couldn't find that page");
          }
        }
        for (const [method, url] of [
          ['POST', '/api/auth/staff/login'],
          ['POST', '/api/auth/admin/login'],
          ['POST', '/api/inbox/1/reply'],
        ] as const) {
          const res = await a.app.inject({ method, url, headers: { host: SITE }, payload: { username: 'admin', password: 'x' } });
          expect([res.statusCode, res.json()], url).toEqual([404, { error: 'not_found' }]);
        }
        // The site's 404 page is HTML with status 404, with the site's headers, never the SPA.
        const missing = await get(a, '/no-such-page');
        expect(missing.statusCode).toBe(404);
        expect(missing.headers['content-type']).toMatch(/^text\/html/);
        expect(missing.headers['content-security-policy']).toMatch(/^default-src 'none'; script-src 'self';/);
        expect(missing.body).toContain("We couldn't find that page");
        expect(missing.body).not.toContain('SPA-');

        // The app host is as it was: the API asks for a session, the SPA answers its paths when built.
        const appRes = await a.app.inject({ method: 'GET', url: '/api/inbox', headers: { host: APP } });
        expect(appRes.statusCode).toBe(401);
        const local = await a.app.inject({ method: 'GET', url: '/api/inbox' });
        expect(local.statusCode, 'Host: localhost:80').toBe(401);
        const login = await a.app.inject({ method: 'GET', url: '/login', headers: { host: APP } });
        if (web) expect([login.statusCode, login.body.includes('SPA-INDEX')]).toEqual([200, true]);
        else expect([login.statusCode, login.json()]).toEqual([404, { error: 'not_found' }]);
      });
    }
  }

  it('X-Forwarded-Host and Forwarded never move a request to the other host (production, behind the proxy)', async () => {
    const a = await app({ env: { NODE_ENV: 'production' }, web: true });
    for (const forwarded of [{ 'x-forwarded-host': APP }, { forwarded: `host=${APP}` }, { 'x-forwarded-host': APP, 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.9' }]) {
      const res = await a.app.inject({ method: 'GET', url: '/api/inbox', headers: { host: SITE, ...forwarded }, remoteAddress: '10.0.0.2' });
      expect([res.statusCode, res.json()], JSON.stringify(forwarded)).toEqual([404, { error: 'not_found' }]);
    }
    // And the reverse: asked on the app's host, a forwarded site host does not make it the site.
    const res = await a.app.inject({ method: 'GET', url: '/api/inbox', headers: { host: APP, 'x-forwarded-host': SITE }, remoteAddress: '10.0.0.2' });
    expect(res.statusCode).toBe(401);
  });

  it("login's cookie is host-only, and a POST from the other host's origin is refused", async () => {
    const a = await app();
    seedAgent(a.db, { first_name: 'Mabry', last_name: 'Tolland', email: 'mabry@example.com' });
    const login = await a.app.inject({ method: 'POST', url: '/api/auth/admin/login', headers: { host: APP }, payload: { username: 'admin', password: 'correct horse battery staple' } });
    expect(login.statusCode).toBe(200);
    const cookies = ([] as string[]).concat(login.headers['set-cookie'] ?? []);
    expect(cookies.length).toBeGreaterThan(0);
    for (const c of cookies) expect(c, c.split(';')[0]?.split('=')[0]).not.toMatch(/;\s*domain=/i);
    // A browser on the site posting to the app's API carries the site's origin: refused before any auth.
    const cross = await a.app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      headers: { host: APP, origin: `https://${SITE}` },
      payload: { username: 'admin', password: 'correct horse battery staple' },
    });
    expect([cross.statusCode, cross.json()]).toEqual([403, { error: 'bad_origin' }]);
  });
});
