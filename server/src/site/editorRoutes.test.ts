import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import type { PageDetail, SiteTheme } from '../contracts.js';
import { createDoc } from '../knowledge/store.js';
import { setClockForTests } from '../lib/clock.js';
import { seedSite } from './seed.js';
import { getSiteTheme } from './store.js';
import { contrastRatio, themeCss } from './theme.js';

const APP = 'prima.example.test';
const SITE = 'site.prima.example.test';
const T0 = Date.parse('2026-11-10T10:00:00-07:00');
const NO_FLAGS = JSON.stringify({ price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false });

let t: TestApp | null = null;
afterEach(async () => {
  setClockForTests(null);
  await t?.cleanup();
  t = null;
});

interface Rig {
  a: TestApp;
  model: ReturnType<typeof fakeChatModel>;
  say: { answer: string; check: string };
  log: ReturnType<typeof captureLogger>;
  owner: string;
  admin: string;
  adminId: number;
  staff: string;
}

/** The app over the seeded site, a model that answers the rewrite with `say.answer` and the check with `say.check`. */
async function rig(env: Parameters<typeof testEnv>[0] = {}): Promise<Rig> {
  setClockForTests(() => T0);
  const say = { answer: 'We would love to see your whole family this week.', check: NO_FLAGS };
  const model = fakeChatModel((req) => ({ content: String(req.messages[0]?.content).startsWith('You rewrite website copy') ? say.answer : say.check, tool_calls: [] }));
  const log = captureLogger();
  t = await buildTestApp({ chatModel: model, log: log.log, env: testEnv(env) });
  seedSite(t.db);
  const admin = seedAgent(t.db, { role: 'admin', first_name: 'Oriel', last_name: 'Quast' });
  const member = seedAgent(t.db, { role: 'staff', first_name: 'Pell', last_name: 'Ruddock' });
  return {
    a: t,
    model,
    say,
    log,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    adminId: admin.id,
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

const call = (a: TestApp, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie: string | null, payload?: unknown, host = APP): Promise<LightMyRequestResponse> =>
  a.app.inject({ method, url, headers: { host, ...(cookie ? { cookie } : {}) }, ...(payload === undefined ? {} : { payload: payload as object }) });
const idOf = (a: TestApp, key: string): number => a.db.prepare('SELECT id FROM site_pages WHERE key = ?').pluck().get(key) as number;
const detail = (res: LightMyRequestResponse): PageDetail => {
  expect(res.statusCode, res.body).toBe(200);
  return res.json<PageDetail>();
};
const auditRows = (a: TestApp) => a.db.prepare('SELECT action, actor_kind, actor_id, target_kind, target_id, detail FROM audit_log ORDER BY id').all() as { action: string; actor_kind: string; actor_id: number | null; target_kind: string | null; target_id: string | null; detail: string }[];
const snapshot = (a: TestApp) => ({
  pages: a.db.prepare('SELECT * FROM site_pages ORDER BY id').all(),
  versions: a.db.prepare('SELECT * FROM site_page_versions ORDER BY id').all(),
  audit: a.db.prepare('SELECT * FROM audit_log ORDER BY id').all(),
  theme: a.db.prepare("SELECT value FROM settings WHERE key = 'site_theme'").pluck().get(),
  docs: a.db.prepare('SELECT count(*) FROM knowledge_docs').pluck().get(),
});

/** A save of the draft the page holds with the first section's headline changed. */
async function save(r: Rig, id: number, headline: string, cookie = r.admin) {
  const got = detail(await call(r.a, 'GET', `/api/site/pages/${id}`, cookie));
  const content = structuredClone(got.draft);
  (content.sections[0] as { headline: string }).headline = headline;
  return call(r.a, 'PUT', `/api/site/pages/${id}/draft`, cookie, { content, nav_label: got.page.nav_label, in_nav: got.page.in_nav, draft_version: got.draft_version });
}

describe('the website editor API', () => {
  it('a staff member gets 403 on every write', async () => {
    const r = await rig();
    const home = idOf(r.a, 'home');
    const got = detail(await call(r.a, 'GET', `/api/site/pages/${home}`, r.admin));
    const writes = [
      ['PUT', `/api/site/pages/${home}/draft`, { content: got.draft, nav_label: 'Home', in_nav: true, draft_version: got.draft_version }],
      ['POST', `/api/site/pages/${home}/publish`, { draft_version: got.draft_version }],
      ['POST', `/api/site/pages/${home}/discard`, undefined],
      ['POST', `/api/site/pages/${home}/versions/1/restore`, undefined],
      ['POST', '/api/site/pages', { nav_label: 'Whitening', key: 'whitening' }],
      ['DELETE', `/api/site/pages/${idOf(r.a, 'team')}`, undefined],
      ['POST', '/api/site/rewrite', { page_id: home, section_id: 's1', field: 'headline', text: 'Gentle dental care', style: 'warmer' }],
      ['PUT', '/api/site/theme', { primary: '#112233', accent: '#445566', font: 'serif', mark: 'leaf' }],
    ] as const;
    const before = snapshot(r.a);
    for (const [method, url, payload] of writes) {
      const signedOut = await call(r.a, method, url, null, payload);
      expect([method, url, signedOut.statusCode]).toEqual([method, url, 401]);
      const refused = await call(r.a, method, url, r.staff, payload);
      expect([method, url, refused.statusCode, refused.json()]).toEqual([method, url, 403, { error: 'forbidden' }]);
    }
    // Nothing moved, and the model was never asked.
    expect(snapshot(r.a)).toEqual(before);
    expect(r.model.requests).toEqual([]);
    // The owner and a staff admin are let in (each on its own request, so a refused write above proves nothing else).
    expect((await call(r.a, 'POST', `/api/site/pages/${home}/discard`, r.admin)).statusCode).toBe(200);
    expect((await call(r.a, 'PUT', '/api/site/theme', r.owner, writes[7][2])).statusCode).toBe(200);

    // The two reads are any signed-in user's; signed out is 401, and the site host has no such routes.
    for (const url of [`/api/site/pages/${home}`, `/api/site/pages/${home}/versions`]) {
      expect([url, (await call(r.a, 'GET', url, null)).statusCode]).toEqual([url, 401]);
      expect([url, (await call(r.a, 'GET', url, r.staff)).statusCode]).toEqual([url, 200]);
      expect([url, (await call(r.a, 'GET', url, r.staff, undefined, SITE)).statusCode]).toEqual([url, 404]);
    }
  });

  it('audit rows carry ids and versions only', async () => {
    const r = await rig();
    const home = idOf(r.a, 'home');
    const secret = 'Zephyrine Quillfeather opens on Sundays';
    // The seed's own rows (the webchat channel) come first; the editor's follow.
    const seeded = auditRows(r.a).length;
    expect((await save(r, home, secret)).statusCode).toBe(200);
    // A draft save is not audited.
    expect(auditRows(r.a)).toHaveLength(seeded);
    const made = await call(r.a, 'POST', '/api/site/pages', r.admin, { nav_label: 'Whitening', key: 'whitening' });
    expect(made.statusCode).toBe(200);
    const created = detail(made).page.id;
    const published = await call(r.a, 'POST', `/api/site/pages/${home}/publish`, r.admin, { draft_version: 2 });
    expect([published.statusCode, detail(published).published_version]).toEqual([200, 3]);
    expect((await save(r, home, 'A second thought')).statusCode).toBe(200);
    expect((await call(r.a, 'POST', `/api/site/pages/${home}/discard`, r.admin)).statusCode).toBe(200);
    expect((await call(r.a, 'POST', `/api/site/pages/${home}/versions/1/restore`, r.owner)).statusCode).toBe(200);
    expect((await call(r.a, 'DELETE', `/api/site/pages/${created}`, r.admin)).statusCode).toBe(200);
    expect((await call(r.a, 'PUT', '/api/site/theme', r.admin, { primary: '#112233', accent: '#445566', font: 'serif', mark: 'leaf' })).statusCode).toBe(200);

    const rows = auditRows(r.a).slice(seeded);
    expect(rows.map((x) => [x.action, x.actor_kind, x.actor_id, x.target_kind, x.target_id, JSON.parse(x.detail)])).toEqual([
      ['site.page_create', 'staff', r.adminId, 'site_page', String(created), { key: 'whitening' }],
      ['site.publish', 'staff', r.adminId, 'site_page', String(home), { version: 3 }],
      ['site.discard', 'staff', r.adminId, 'site_page', String(home), {}],
      ['site.restore', 'break_glass', null, 'site_page', String(home), { version: 1 }],
      ['site.page_archive', 'staff', r.adminId, 'site_page', String(created), {}],
      ['settings.change', 'staff', r.adminId, null, null, { key: 'site_theme' }],
    ]);
    // No text of the site is in any row.
    expect(JSON.stringify(rows)).not.toMatch(/Zephyrine|second thought|Whitening|Gentle/);
    // Saving the look again unchanged is no change, and no row.
    expect((await call(r.a, 'PUT', '/api/site/theme', r.admin, { primary: '#112233', accent: '#445566', font: 'serif', mark: 'leaf' })).statusCode).toBe(200);
    expect(auditRows(r.a)).toHaveLength(seeded + 6);
  });

  it('a draft saves, a stale save is 409, publish and restore work, and the list and preview follow', async () => {
    const r = await rig();
    const home = idOf(r.a, 'home');
    const first = detail(await call(r.a, 'GET', `/api/site/pages/${home}`, r.staff));
    expect(first).toMatchObject({ draft_version: 1, published_version: 1, issues: [], page: { id: home, key: 'home', state: 'published', published_by: null } });
    expect(first.published).toEqual(first.draft);

    // A draft with a price in the search description saves, and says so.
    const content = structuredClone(first.draft);
    content.seo.description = 'Same-week visits from $59 for most people.';
    const saved = await call(r.a, 'PUT', `/api/site/pages/${home}/draft`, r.admin, { content, nav_label: 'Start', in_nav: true, draft_version: 1 });
    expect([saved.statusCode, saved.json()]).toEqual([200, { draft_version: 2, issues: [{ section_id: 'seo', field: 'description', key: 'amount' }] }]);
    const reloaded = detail(await call(r.a, 'GET', `/api/site/pages/${home}`, r.staff));
    expect(reloaded).toMatchObject({ draft_version: 2, published_version: 1, page: { nav_label: 'Start', state: 'draft_changes' }, issues: [{ section_id: 'seo', field: 'description', key: 'amount' }] });
    // The draft preview shows it, the published one does not.
    expect((await call(r.a, 'GET', `/api/site/pages/${home}/preview?state=draft`, r.staff)).body).toContain('$59');
    expect((await call(r.a, 'GET', `/api/site/pages/${home}/preview`, r.staff)).body).not.toContain('$59');

    // Stale: another editor holding version 1 is told, and nothing is overwritten.
    const stale = await call(r.a, 'PUT', `/api/site/pages/${home}/draft`, r.admin, { content: first.draft, nav_label: 'Home', in_nav: true, draft_version: 1 });
    expect([stale.statusCode, stale.json()]).toEqual([409, { error: 'stale', message: 'Someone else changed this page. Reload to see their changes.' }]);
    expect(detail(await call(r.a, 'GET', `/api/site/pages/${home}`, r.staff)).draft).toEqual(reloaded.draft);

    // Publish needs the draft version too; an unchanged draft is 409 unchanged; an unknown page is 404.
    const publishStale = await call(r.a, 'POST', `/api/site/pages/${home}/publish`, r.admin, { draft_version: 1 });
    expect([publishStale.statusCode, publishStale.json<{ error: string }>().error]).toEqual([409, 'stale']);
    const ok = await call(r.a, 'POST', `/api/site/pages/${home}/publish`, r.admin, { draft_version: 2 });
    expect([ok.statusCode, detail(ok).published_version, detail(ok).page.state, detail(ok).page.published_by]).toEqual([200, 3, 'published', 'Oriel Quast']);
    const again = await call(r.a, 'POST', `/api/site/pages/${home}/publish`, r.admin, { draft_version: 3 });
    expect([again.statusCode, again.json<{ error: string }>().error]).toEqual([409, 'unchanged']);
    expect((await call(r.a, 'POST', '/api/site/pages/99999/publish', r.admin, { draft_version: 1 })).statusCode).toBe(404);
    expect((await call(r.a, 'POST', `/api/site/pages/${home}/publish`, r.admin, { draft_version: 'x' })).statusCode).toBe(400);

    // Versions, newest first, with the publisher's display name (null for the seed).
    const versions = await call(r.a, 'GET', `/api/site/pages/${home}/versions`, r.staff);
    expect(versions.json()).toEqual({
      versions: [
        { version: 3, published_at: new Date(T0).toISOString(), published_by: 'Oriel Quast' },
        { version: 1, published_at: new Date(T0).toISOString(), published_by: null },
      ],
    });
    expect((await call(r.a, 'GET', '/api/site/pages/99999/versions', r.staff)).statusCode).toBe(404);

    // Restore the seed's version into the draft; the published page stays.
    const restored = detail(await call(r.a, 'POST', `/api/site/pages/${home}/versions/1/restore`, r.admin));
    expect(restored.draft).toEqual(first.draft);
    expect(restored.published).toEqual(reloaded.draft);
    expect(restored.page.state).toBe('draft_changes');
    expect((await call(r.a, 'POST', `/api/site/pages/${home}/versions/2/restore`, r.admin)).statusCode).toBe(404);
    expect((await call(r.a, 'POST', `/api/site/pages/${home}/versions/x/restore`, r.admin)).statusCode).toBe(404);
    // Discard puts the draft back on the published page.
    const discarded = detail(await call(r.a, 'POST', `/api/site/pages/${home}/discard`, r.admin));
    expect(discarded.draft).toEqual(discarded.published);

    // Pages: made blank, made as a copy; refused as taken, reserved, ill-formed, or when Home is archived.
    const blank = await call(r.a, 'POST', '/api/site/pages', r.admin, { nav_label: 'Whitening', key: 'whitening' });
    expect([blank.statusCode, detail(blank).page, detail(blank).published]).toMatchObject([200, { key: 'whitening', path: '/whitening', state: 'unpublished' }, null]);
    const copy = await call(r.a, 'POST', '/api/site/pages', r.admin, { nav_label: 'Home copy', key: 'home-copy', copy_of: home });
    expect(detail(copy).draft).toEqual(discarded.draft);
    expect(detail(copy).published_version).toBeNull();
    const refused = async (payload: object) => {
      const res = await call(r.a, 'POST', '/api/site/pages', r.admin, payload);
      return [res.statusCode, res.json<{ error: string }>().error];
    };
    expect(await refused({ nav_label: 'Team', key: 'team' })).toEqual([409, 'key_taken']);
    expect(await refused({ nav_label: 'Book', key: 'book' })).toEqual([400, 'reserved_key']);
    expect(await refused({ nav_label: 'Odd', key: 'Not A Key' })).toEqual([400, 'bad_key']);
    expect(await refused({ nav_label: '   ', key: 'blank-label' })).toEqual([400, 'bad_label']);
    expect(await refused({ nav_label: 'Copy', key: 'copy-missing', copy_of: 99999 })).toEqual([404, 'not_found']);
    expect(await refused({ nav_label: 'Extra', key: 'extra-field', other: 1 })).toEqual([400, 'invalid_request']);
    const archive = await call(r.a, 'DELETE', `/api/site/pages/${home}`, r.admin);
    expect([archive.statusCode, archive.json<{ error: string }>().error]).toEqual([409, 'home_page']);
    const team = idOf(r.a, 'team');
    expect((await call(r.a, 'DELETE', `/api/site/pages/${team}`, r.admin)).json()).toEqual({ ok: true });
    expect((await call(r.a, 'GET', `/api/site/pages/${team}`, r.admin)).statusCode).toBe(404);
    expect((await call(r.a, 'DELETE', `/api/site/pages/${team}`, r.admin)).statusCode).toBe(404);
    expect((await call(r.a, 'GET', '/api/site/pages/x', r.admin)).statusCode).toBe(404);
  });

  it('an over-cap field, unknown section or bad key is 400', async () => {
    const r = await rig();
    const home = idOf(r.a, 'home');
    const got = detail(await call(r.a, 'GET', `/api/site/pages/${home}`, r.admin));
    const before = snapshot(r.a);

    // One character over the headline's 80: refused, naming the field and no text.
    const over = structuredClone(got.draft);
    (over.sections[0] as { headline: string }).headline = 'h'.repeat(81);
    const res = await call(r.a, 'PUT', `/api/site/pages/${home}/draft`, r.admin, { content: over, nav_label: 'Home', in_nav: true, draft_version: 1 });
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request', message: 'invalid: content.sections.0.headline' }]);
    // Markup, an unknown field and a seventh page too many are refused the same way.
    const markup = structuredClone(got.draft);
    (markup.sections[0] as { text: string }).text = 'Click <b>here</b>';
    expect((await call(r.a, 'PUT', `/api/site/pages/${home}/draft`, r.admin, { content: markup, nav_label: 'Home', in_nav: true, draft_version: 1 })).statusCode).toBe(400);
    expect((await call(r.a, 'PUT', `/api/site/pages/${home}/draft`, r.admin, { content: got.draft, nav_label: '', in_nav: true, draft_version: 1 })).statusCode).toBe(400);
    expect((await call(r.a, 'PUT', `/api/site/pages/${home}/draft`, r.admin, { content: got.draft, nav_label: 'Home', in_nav: true, draft_version: 0 })).statusCode).toBe(400);
    expect((await call(r.a, 'PUT', `/api/site/pages/${home}/draft`, r.admin, { content: got.draft, nav_label: 'Home', in_nav: true, draft_version: 1, extra: true })).statusCode).toBe(400);
    expect((await call(r.a, 'PUT', '/api/site/pages/99999/draft', r.admin, { content: got.draft, nav_label: 'Home', in_nav: true, draft_version: 1 })).statusCode).toBe(404);

    // The rewrite names a page, a section and a field the server knows: anything else is bad_field, and the model is not asked.
    // A fresh admin each time: the ten-a-minute limit counts every call, refused or not.
    const fresh = () => authCookie(r.a.app, r.a.db, { kind: 'staff', staff_id: seedAgent(r.a.db, { role: 'admin' }).id, role: 'admin' });
    const rewrite = (over: object) => call(r.a, 'POST', '/api/site/rewrite', fresh(), { page_id: home, section_id: 's1', field: 'headline', text: 'Gentle dental care', style: 'warmer', ...over });
    for (const [what, over2] of [
      ['unknown page', { page_id: 99999 }],
      ['unknown section', { section_id: 's99' }],
      ['unknown field', { field: 'nope' }],
      ['an id', { field: 'id' }],
      ['a choice', { field: 'button_action' }],
      ['a field that is not text', { section_id: 's2', field: 'items' }],
      ['an item that is not there', { section_id: 's2', field: 'items.40.text' }],
    ] as const) {
      const bad = await rewrite(over2);
      expect([what, bad.statusCode, bad.json()]).toEqual([what, 400, { error: 'bad_field' }]);
    }
    for (const [what, over2] of [
      ['a style that is not offered', { style: 'rude' }],
      ['no text', { text: '' }],
      ['blank text', { text: '   ' }],
      ['text over 2000', { text: 'x'.repeat(2001) }],
      ['a cap from the client', { max: 9999 }],
      ['a page id that is a string', { page_id: '1' }],
    ] as const) {
      const bad = await rewrite(over2);
      expect([what, bad.statusCode, bad.json<{ error: string }>().error]).toEqual([what, 400, 'invalid_request']);
    }
    expect(r.model.requests).toEqual([]);
    expect(snapshot(r.a)).toEqual(before);
  });

  it('the rewrite answers with the text or the refusal, and changes nothing', async () => {
    const r = await rig();
    const home = idOf(r.a, 'home');
    const before = snapshot(r.a);
    const ask = (over: object = {}) => call(r.a, 'POST', '/api/site/rewrite', r.admin, { page_id: home, section_id: 's1', field: 'headline', text: 'Zephyrine Quillfeather smiles', style: 'warmer', ...over });

    const ok = await ask();
    expect([ok.statusCode, ok.json()]).toEqual([200, { text: 'We would love to see your whole family this week.' }]);
    // Nothing stored and nothing audited: the change counts when the draft saves.
    expect(snapshot(r.a)).toEqual(before);

    // The cap is the server's: the hero headline's 80, whatever the client says. An answer of 81 is too long.
    r.say.answer = 'w'.repeat(81);
    const long = await ask();
    expect([long.statusCode, long.json()]).toEqual([422, { error: 'too_long', keys: [] }]);
    r.say.answer = 'w'.repeat(80);
    expect((await ask()).statusCode).toBe(200);
    // …and a different cap for another kind of field: the hero's text takes 240.
    r.say.answer = 'w'.repeat(240);
    expect((await ask({ field: 'text' })).statusCode).toBe(200);
    r.say.answer = 'w'.repeat(241);
    expect((await ask({ field: 'text' })).statusCode).toBe(422);
    // The SEO title's 60.
    r.say.answer = 'w'.repeat(61);
    expect((await ask({ section_id: 'seo', field: 'title' })).statusCode).toBe(422);
    r.say.answer = 'w'.repeat(60);
    expect((await ask({ section_id: 'seo', field: 'title' })).statusCode).toBe(200);

    r.say.answer = 'Cleanings are only $99 this month.';
    const priced = await ask();
    expect([priced.statusCode, priced.json()]).toEqual([422, { error: 'guardrail', keys: ['amount'] }]);
    r.say.answer = 'We would love to see you.';
    r.say.check = JSON.stringify({ price: false, diagnosis: true, necessity: false, guarantee: false, impersonation: false, claims_action: false });
    expect((await ask()).json()).toEqual({ error: 'guardrail', keys: ['diagnosis'] });
    r.say.check = 'not json';
    const unreadable = await ask();
    expect([unreadable.statusCode, unreadable.json()]).toEqual([502, { error: 'model_error' }]);
    expect(snapshot(r.a)).toEqual(before);

    // No LLM integration: 503, and the model is not asked.
    await r.a.cleanup();
    t = null;
    const none = await rig();
    // No key for the drafting task's provider (FD-83).
    none.model.keyed = (task) => task !== 'drafting';
    const down = await call(none.a, 'POST', '/api/site/rewrite', none.admin, { page_id: idOf(none.a, 'home'), section_id: 's1', field: 'headline', text: 'Gentle dental care', style: 'clearer' });
    expect([down.statusCode, down.json()]).toEqual([503, { error: 'no_model' }]);
    expect(none.model.requests).toEqual([]);
  });

  it('the rewrite logs ids and codes, never the text', async () => {
    const r = await rig();
    const home = idOf(r.a, 'home');
    const ask = (over: object = {}) => call(r.a, 'POST', '/api/site/rewrite', r.admin, { page_id: home, section_id: 's1', field: 'headline', text: 'Zephyrine Quillfeather smiles', style: 'shorter', ...over });
    await ask();
    r.say.answer = 'Quillfeather cleanings cost $45 today.';
    await ask();
    await ask({ section_id: 's99' });
    const lines = r.log.lines().filter((l) => l.msg === 'website rewrite');
    expect(lines.map((l) => [l.page_id, l.section_id, l.style, l.code])).toEqual([
      [home, 's1', 'shorter', 'ok'],
      [home, 's1', 'shorter', 'guardrail'],
      [home, 's99', 'shorter', 'bad_field'],
    ]);
    expect(lines.every((l) => l.user === `staff:${r.adminId}`)).toBe(true);
    for (const word of ['Zephyrine', 'Quillfeather', '$45', 'smiles', 'We would love']) expect(r.log.text(), word).not.toContain(word);
  });

  it('the rewrite limit answers 429 on the eleventh call in a minute', async () => {
    const r = await rig();
    const home = idOf(r.a, 'home');
    const ask = (cookie: string) => call(r.a, 'POST', '/api/site/rewrite', cookie, { page_id: home, section_id: 's1', field: 'headline', text: 'Gentle dental care', style: 'clearer' });
    for (let i = 1; i <= 10; i++) expect((await ask(r.admin)).statusCode, `call ${i}`).toBe(200);
    expect((await ask(r.admin)).statusCode).toBe(429);
    // Ten rewrites and their ten checks reached the model; the eleventh did not.
    expect(r.model.requests).toHaveLength(20);
    // The limit is the user's: the owner, and another admin, are not held by it.
    expect((await ask(r.owner)).statusCode).toBe(200);
    const other = seedAgent(r.a.db, { role: 'admin' });
    expect((await ask(authCookie(r.a.app, r.a.db, { kind: 'staff', staff_id: other.id, role: 'admin' }))).statusCode).toBe(200);
  });

  it('200 rewrites a practice day, every call that reached the model counted, then 429 rewrite_limit until the next day', async () => {
    const r = await rig();
    const home = idOf(r.a, 'home');
    const ask = (cookie: string) => call(r.a, 'POST', '/api/site/rewrite', cookie, { page_id: home, section_id: 's1', field: 'headline', text: 'Gentle dental care', style: 'clearer' });
    // Requests the model never saw do not count: 400s here, before the 200 below.
    for (let i = 0; i < 5; i++) expect((await call(r.a, 'POST', '/api/site/rewrite', r.admin, { page_id: home, section_id: 's9', field: 'headline', text: 'x', style: 'clearer' })).statusCode).toBe(400);
    // Twenty admins at ten a minute each: half the answers are refused by the guardrails, and still count.
    const cookies = Array.from({ length: 20 }, () => {
      const m = seedAgent(r.a.db, { role: 'admin' });
      return authCookie(r.a.app, r.a.db, { kind: 'staff', staff_id: m.id, role: 'admin' });
    });
    let n = 0;
    for (const cookie of cookies) {
      for (let i = 0; i < 10; i++) {
        r.say.answer = n++ % 2 === 0 ? 'We would love to see you.' : 'Cleanings are $45 here.';
        expect([200, 422], `call ${n}`).toContain((await ask(cookie)).statusCode);
      }
    }
    expect(n).toBe(200);
    const modelCalls = r.model.requests.length;
    const over = await call(r.a, 'POST', '/api/site/rewrite', authCookie(r.a.app, r.a.db, { kind: 'staff', staff_id: seedAgent(r.a.db, { role: 'admin' }).id, role: 'admin' }), { page_id: home, section_id: 's1', field: 'headline', text: 'Gentle dental care', style: 'clearer' });
    expect([over.statusCode, over.json()]).toEqual([429, { error: 'rewrite_limit' }]);
    expect(r.model.requests).toHaveLength(modelCalls);
    // The next practice day (Phoenix midnight is 07:00 UTC) starts the count again.
    setClockForTests(() => Date.parse('2026-11-11T00:00:01-07:00'));
    r.say.answer = 'We would love to see you.';
    expect((await ask(authCookie(r.a.app, r.a.db, { kind: 'staff', staff_id: seedAgent(r.a.db, { role: 'admin' }).id, role: 'admin' }))).statusCode).toBe(200);
  });

  it('the look saves, is read back by the pages list, and is audited as a settings change', async () => {
    const r = await rig();
    const theme: SiteTheme = { primary: '#112233', accent: '#FFAA00', font: 'serif', mark: 'leaf' };
    const res = await call(r.a, 'PUT', '/api/site/theme', r.admin, theme);
    expect([res.statusCode, res.json()]).toEqual([200, { theme }]);
    expect(getSiteTheme(r.a.db)).toEqual(theme);
    expect((await call(r.a, 'GET', '/api/site/pages', r.staff)).json<{ theme: SiteTheme }>().theme).toEqual(theme);
    for (const bad of [{ ...theme, primary: 'red' }, { ...theme, accent: '#fff' }, { ...theme, font: 'comic' }, { ...theme, mark: 'logo.png' }, { ...theme, extra: 1 }, { primary: '#112233' }]) {
      const refused = await call(r.a, 'PUT', '/api/site/theme', r.admin, bad);
      expect([JSON.stringify(bad), refused.statusCode, refused.json<{ error: string }>().error]).toEqual([JSON.stringify(bad), 400, 'invalid_request']);
    }
    expect(getSiteTheme(r.a.db)).toEqual(theme);

    // No contrast threshold: a pair that is hard to read saves, because themeCss gives each colour the better of black
    // and white (never below 4.5:1). Pins that a refusal does not come back.
    const grey: SiteTheme = { primary: '#777777', accent: '#777777', font: 'sans', mark: 'none' };
    const greyRes = await call(r.a, 'PUT', '/api/site/theme', r.admin, grey);
    expect([greyRes.statusCode, greyRes.json()]).toEqual([200, { theme: grey }]);
    const css = themeCss(getSiteTheme(r.a.db));
    for (const prop of ['primary', 'accent'] as const) {
      const text = new RegExp(`--on-${prop}: (#[0-9a-f]{6});`).exec(css)?.[1];
      expect(text, prop).toBeDefined();
      expect(contrastRatio(grey[prop], text as string), prop).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('a publish with the knowledge store full stands, and the log says so with the page id', async () => {
    const r = await rig();
    const filler = { title: 'Filler', source: 'text', source_name: null, body: 'x', enabled: true, review_every_days: 180 } as const;
    while ((r.a.db.prepare('SELECT count(*) FROM knowledge_docs').pluck().get() as number) < 200) expect(createDoc(r.a.db, filler, null)).not.toBe('full');
    const made = detail(await call(r.a, 'POST', '/api/site/pages', r.admin, { nav_label: 'Whitening', key: 'whitening' }));
    const res = await call(r.a, 'POST', `/api/site/pages/${made.page.id}/publish`, r.admin, { draft_version: made.draft_version });
    expect([res.statusCode, detail(res).page.state, detail(res).published_version]).toEqual([200, 'published', 2]);
    const line = r.log.lines().filter((l) => l.code === 'knowledge_full');
    expect(line.map((l) => l.page_id)).toEqual([made.page.id]);
    // Besides the logger's own fields: the page id and the code, nothing else.
    expect(Object.keys(line[0]!).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg'].includes(k)).sort()).toEqual(['code', 'page_id']);
  });
});
