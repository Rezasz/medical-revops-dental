import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { PageContent } from '../contracts.js';
import { createDoc } from '../knowledge/store.js';
import { setClockForTests } from '../lib/clock.js';
import { archivePage, createPage, discardDraft, fieldIssues, publishPage, restoreVersion, RESERVED_KEYS, saveDraft } from './editor.js';
import { seedSite } from './seed.js';
import { listPages, pageById, pageSummaries } from './store.js';

const T0 = Date.parse('2026-11-10T10:00:00-07:00');
let tmp: TmpDb | null = null;
afterEach(() => {
  setClockForTests(null);
  tmp?.cleanup();
  tmp = null;
});

function rig() {
  setClockForTests(() => T0);
  tmp = tmpDb();
  seedSite(tmp.db);
  const member = seedAgent(tmp.db, { role: 'admin', first_name: 'Odile', last_name: 'Marsh' });
  return { db: tmp.db, file: tmp.file, actor: { kind: 'staff' as const, id: member.id }, member };
}
type Rig = ReturnType<typeof rig>;

const idOf = (r: Rig, key: string): number => r.db.prepare('SELECT id FROM site_pages WHERE key = ?').pluck().get(key) as number;
const rowOf = (r: Rig, id: number) => r.db.prepare('SELECT * FROM site_pages WHERE id = ?').get(id) as Record<string, unknown>;
const versionRows = (r: Rig, id: number) => r.db.prepare('SELECT version, content, published_by FROM site_page_versions WHERE page_id = ? ORDER BY version').all(id) as { version: number; content: string; published_by: number | null }[];
const websiteDocBodies = (r: Rig): string[] => r.db.prepare("SELECT body FROM knowledge_docs WHERE source = 'website' ORDER BY id").pluck().all() as string[];

/** The draft with the first section's headline replaced, saved at the page's current draft version. */
function setHeadline(r: Rig, id: number, headline: string) {
  const page = pageById(r.db, id)!;
  const content = structuredClone(page.draft);
  const first = content.sections[0]!;
  if (first.kind !== 'hero') throw new Error('test expects a hero first');
  first.headline = headline;
  return saveDraft(r.db, id, { content, nav_label: page.nav_label, in_nav: page.in_nav, draft_version: page.draft_version });
}

describe('the editor store', () => {
  it('a save with a stale version is refused and changes nothing', () => {
    const r = rig();
    const id = idOf(r, 'home');
    const before = rowOf(r, id);
    expect(before.draft_version).toBe(1);
    const page = pageById(r.db, id)!;
    const content = structuredClone(page.draft);
    (content.sections[0] as { headline: string }).headline = 'Evenings and Saturdays';

    const first = saveDraft(r.db, id, { content, nav_label: 'Start', in_nav: false, draft_version: 1 });
    expect(first).toEqual({ ok: true, draft_version: 2 });
    const saved = rowOf(r, id);
    expect([saved.draft_version, saved.nav_label, saved.in_nav]).toEqual([2, 'Start', 0]);

    // A second editor still holding version 1 is refused, and the row is exactly as the first save left it.
    const other = structuredClone(page.draft);
    (other.sections[0] as { headline: string }).headline = 'Overwritten';
    expect(saveDraft(r.db, id, { content: other, nav_label: 'Overwritten', in_nav: true, draft_version: 1 })).toEqual({ ok: false, code: 'stale' });
    expect(rowOf(r, id)).toEqual(saved);
    // A version from the future is no better.
    expect(saveDraft(r.db, id, { content: other, nav_label: 'x', in_nav: true, draft_version: 3 })).toEqual({ ok: false, code: 'stale' });
    expect(rowOf(r, id)).toEqual(saved);
    // The published page and its versions were never touched by a draft save.
    expect([saved.published, saved.published_version]).toEqual([before.published, 1]);
    expect(versionRows(r, id)).toHaveLength(1);

    expect(saveDraft(r.db, 99999, { content, nav_label: 'x', in_nav: true, draft_version: 1 })).toEqual({ ok: false, code: 'not_found' });
    r.db.prepare('UPDATE site_pages SET archived = 1 WHERE id = ?').run(id);
    expect(saveDraft(r.db, id, { content, nav_label: 'x', in_nav: true, draft_version: 2 })).toEqual({ ok: false, code: 'not_found' });
  });

  it('two publishes at once on one version: one publishes, one is stale', async () => {
    const r = rig();
    const id = idOf(r, 'home');
    expect(setHeadline(r, id, 'Open late on Thursdays')).toEqual({ ok: true, draft_version: 2 });
    const start = new Int32Array(new SharedArrayBuffer(4));
    const workers = [0, 1].map(
      () =>
        new Worker(new URL('./editor.race.worker.mjs', import.meta.url), {
          execArgv: ['--experimental-transform-types', '--no-warnings'],
          workerData: { file: r.file, clock: T0, start: start.buffer, pageId: id, draftVersion: 2, actor: r.actor },
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ ok: boolean; version?: number; code?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (m: unknown) => {
            if (m !== 'ready') resolve(m as { ok: boolean; version?: number; code?: string });
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const results = await Promise.all(outcomes);

    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect(results.filter((x) => !x.ok)).toEqual([{ ok: false, code: 'stale' }]);
    // One new version and one knowledge document, whichever worker won.
    expect(versionRows(r, id).map((v) => v.version)).toEqual([1, 3]);
    expect(rowOf(r, id)).toMatchObject({ published_version: 3, draft_version: 3 });
    expect(websiteDocBodies(r).filter((b) => b.includes('Open late on Thursdays'))).toHaveLength(1);
    expect(r.db.prepare("SELECT count(*) FROM knowledge_docs WHERE source = 'website'").pluck().get()).toBe(7);
  });

  it('publish writes a version, keeps the latest 20 and syncs the knowledge document', () => {
    const r = rig();
    const id = idOf(r, 'home');
    const unpublishedFirst = publishPage(r.db, id, 1, r.actor);
    // Nothing changed since the seed's version: refused, and nothing written.
    expect(unpublishedFirst).toEqual({ ok: false, code: 'unchanged' });
    expect(versionRows(r, id)).toHaveLength(1);

    expect(setHeadline(r, id, 'Headline 1')).toEqual({ ok: true, draft_version: 2 });
    const first = publishPage(r.db, id, 2, r.actor);
    expect(first).toEqual({ ok: true, version: 3, knowledge: 'synced' });
    const row = rowOf(r, id);
    expect([row.published_version, row.draft_version, row.published_by, row.published_at]).toEqual([3, 3, r.member.id, new Date(T0).toISOString()]);
    expect(JSON.parse(row.published as string).sections[0].headline).toBe('Headline 1');
    expect(websiteDocBodies(r).some((b) => b.includes('Headline 1'))).toBe(true);
    // The version row holds the published text and who published it.
    expect(versionRows(r, id).map((v) => [v.version, v.published_by, JSON.parse(v.content).sections[0].headline])).toEqual([
      [1, null, 'Gentle dental care in Phoenix'],
      [3, r.member.id, 'Headline 1'],
    ]);
    // Publishing again with the old draft version is stale, not a second version.
    expect(publishPage(r.db, id, 2, r.actor)).toEqual({ ok: false, code: 'stale' });

    for (let i = 2; i <= 22; i++) {
      expect(setHeadline(r, id, `Headline ${i}`).ok, `save ${i}`).toBe(true);
      const dv = rowOf(r, id).draft_version as number;
      expect(publishPage(r.db, id, dv, r.actor).ok, `publish ${i}`).toBe(true);
    }
    // 22 publishes after the seed: the latest 20 stay (versions 7, 9 … 45), the seed and the first two are gone.
    expect(versionRows(r, id).map((v) => v.version)).toEqual([7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35, 37, 39, 41, 43, 45]);
    expect(rowOf(r, id).published_version).toBe(45);
    // The page's one website document reads the latest text; no document was added.
    expect(websiteDocBodies(r).filter((b) => b.includes('Headline 22'))).toHaveLength(1);
    expect(websiteDocBodies(r).some((b) => b.includes('Headline 21'))).toBe(false);
    expect(websiteDocBodies(r)).toHaveLength(7);
    // Another page's versions are not pruned by this one's.
    expect(versionRows(r, idOf(r, 'team'))).toHaveLength(1);
  });

  it('a publish with the knowledge store full still publishes and says so', () => {
    const r = rig();
    // The knowledge store holds at most 200 documents; seven are the site's. Fill it, then give home a new page.
    const filler = { title: 'Filler', source: 'text', source_name: null, body: 'x', enabled: true, review_every_days: 180 } as const;
    while ((r.db.prepare('SELECT count(*) FROM knowledge_docs').pluck().get() as number) < 200) expect(createDoc(r.db, filler, null)).not.toBe('full');
    const made = createPage(r.db, { nav_label: 'Whitening', key: 'whitening' }, r.actor);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const page = pageById(r.db, made.id)!;
    expect(publishPage(r.db, made.id, page.draft_version, r.actor)).toEqual({ ok: true, version: 2, knowledge: 'full' });
    expect(rowOf(r, made.id).published_version).toBe(2);
    expect(r.db.prepare('SELECT knowledge_doc_id FROM site_pages WHERE id = ?').pluck().get(made.id)).toBeNull();
  });

  it('discard and restore move content into the draft only', () => {
    const r = rig();
    const id = idOf(r, 'home');
    const seedText = JSON.parse(rowOf(r, id).published as string) as PageContent;
    setHeadline(r, id, 'Version two');
    expect(publishPage(r.db, id, 2, r.actor)).toMatchObject({ ok: true, version: 3 });
    const afterPublish = { ...rowOf(r, id) };
    const docs = websiteDocBodies(r);

    // Discard: the draft goes back to the published text; the published text, its versions and its document stay.
    setHeadline(r, id, 'An abandoned idea');
    const beforeDiscard = rowOf(r, id).draft_version as number;
    expect(discardDraft(r.db, id, r.actor)).toEqual({ ok: true });
    const discarded = rowOf(r, id);
    expect(discarded.draft).toBe(afterPublish.published);
    // The draft version only ever moves forward, so a save made from the discarded draft is stale.
    expect(discarded.draft_version).toBe(beforeDiscard + 1);
    expect([discarded.published, discarded.published_version, discarded.published_at]).toEqual([afterPublish.published, 3, afterPublish.published_at]);
    expect(versionRows(r, id).map((v) => v.version)).toEqual([1, 3]);
    expect(websiteDocBodies(r)).toEqual(docs);
    expect(discardDraft(r.db, 99999, r.actor)).toEqual({ ok: false, code: 'not_found' });
    // A page nobody has published has nothing to go back to.
    const fresh = createPage(r.db, { nav_label: 'Fresh', key: 'fresh' }, r.actor);
    expect(fresh.ok).toBe(true);
    if (fresh.ok) expect(discardDraft(r.db, fresh.id, r.actor)).toEqual({ ok: false, code: 'unpublished' });

    // Restore the seed's version 1: it lands in the draft, and publishing it is a separate step.
    expect(restoreVersion(r.db, id, 1, r.actor)).toEqual({ ok: true });
    const restored = rowOf(r, id);
    expect(JSON.parse(restored.draft as string)).toEqual(seedText);
    expect(restored.draft_version).toBe((discarded.draft_version as number) + 1);
    expect([restored.published, restored.published_version]).toEqual([afterPublish.published, 3]);
    expect(versionRows(r, id).map((v) => v.version)).toEqual([1, 3]);
    expect(websiteDocBodies(r)).toEqual(docs);
    expect(restoreVersion(r.db, id, 2, r.actor)).toEqual({ ok: false, code: 'not_found' });
    expect(restoreVersion(r.db, 99999, 1, r.actor)).toEqual({ ok: false, code: 'not_found' });
    // A version of another page is not this page's to restore.
    expect(restoreVersion(r.db, idOf(r, 'team'), 3, r.actor)).toEqual({ ok: false, code: 'not_found' });
    // A restored draft that differs from the published page can be published.
    expect(publishPage(r.db, id, restored.draft_version as number, r.actor)).toMatchObject({ ok: true, version: 7 });
  });

  it('after Discard, or a Restore of the published version, the page reads published, not draft_changes', () => {
    const r = rig();
    const id = idOf(r, 'home');
    const stateOf = (key: string) => pageSummaries(r.db, new Date(T0)).find((p) => p.key === key)?.state;
    expect(stateOf('home')).toBe('published');

    // Publish version 3, then edit: the draft differs from the published page.
    setHeadline(r, id, 'Version two');
    expect(publishPage(r.db, id, 2, r.actor)).toMatchObject({ ok: true, version: 3 });
    expect(stateOf('home')).toBe('published');
    setHeadline(r, id, 'An abandoned idea');
    expect(stateOf('home')).toBe('draft_changes');

    // Discard moves the draft version past the published one, but the content is the published content again.
    expect(discardDraft(r.db, id, r.actor)).toEqual({ ok: true });
    expect(rowOf(r, id).draft_version).toBe(5);
    expect(rowOf(r, id).published_version).toBe(3);
    expect(stateOf('home')).toBe('published');

    // Restoring an older version differs from the published page; restoring the published version does not.
    expect(restoreVersion(r.db, id, 1, r.actor)).toEqual({ ok: true });
    expect(stateOf('home')).toBe('draft_changes');
    expect(restoreVersion(r.db, id, 3, r.actor)).toEqual({ ok: true });
    expect(rowOf(r, id).draft_version).toBe(7);
    expect(stateOf('home')).toBe('published');

    // A page nobody has published stays unpublished, and an untouched seeded page stays published.
    const fresh = createPage(r.db, { nav_label: 'Fresh', key: 'fresh' }, r.actor);
    expect(fresh.ok).toBe(true);
    expect(stateOf('fresh')).toBe('unpublished');
    expect(stateOf('team')).toBe('published');
  });

  it('keys are unique, patterned and not reserved; Home cannot be archived; at most 20 pages', () => {
    const r = rig();
    const make = (key: string, label = 'A page') => createPage(r.db, { nav_label: label, key }, r.actor);

    expect([...RESERVED_KEYS]).toEqual(['book', 'forms', 'widget', 'embed', 'assets', 'api', 'robots', 'sitemap', 'webhooks', 'admin']);
    for (const key of RESERVED_KEYS) expect(make(key), key).toEqual({ ok: false, code: 'reserved_key' });
    for (const key of ['', 'a', 'A-page', 'has space', 'under_score', 'x'.repeat(41), 'ünï', '-', 'a/b', '../x']) expect(make(key), key).toEqual({ ok: false, code: 'bad_key' });
    // Seven digits in a row would read as a phone number in the audit log, so a key cannot hold them.
    expect(make('call-6025550142')).toEqual({ ok: false, code: 'bad_key' });
    expect(make('x'.repeat(40)).ok).toBe(true);
    expect(make('ab').ok).toBe(true);
    // A key in use, seeded or made here, is taken; so is the key of an archived page.
    expect(make('team')).toEqual({ ok: false, code: 'key_taken' });
    expect(make('ab')).toEqual({ ok: false, code: 'key_taken' });
    expect(make('home')).toEqual({ ok: false, code: 'key_taken' });
    const gone = make('retired');
    if (!gone.ok) throw new Error('not made');
    expect(archivePage(r.db, gone.id, r.actor)).toEqual({ ok: true });
    expect(make('retired')).toEqual({ ok: false, code: 'key_taken' });
    // The label is required, one line, and holds no angle bracket.
    for (const label of ['', '   ', 'a'.repeat(31), 'Two\nlines', '<b>Bold</b>']) expect(make('labelled', label), label).toEqual({ ok: false, code: 'bad_label' });

    // A new page is a blank hero at /<key>, unpublished, and is not served until published.
    const created = make('whitening', '  Whitening  ');
    if (!created.ok) throw new Error('not made');
    const row = rowOf(r, created.id);
    expect([row.key, row.path, row.nav_label, row.published, row.published_version, row.published_at, row.draft_version]).toEqual(['whitening', '/whitening', 'Whitening', null, null, null, 1]);
    const page = pageById(r.db, created.id)!;
    expect(page.draft.sections.map((s) => s.kind)).toEqual(['hero']);
    expect(r.db.prepare('SELECT count(*) FROM site_page_versions WHERE page_id = ?').pluck().get(created.id)).toBe(0);
    expect(r.db.prepare("SELECT count(*) FROM knowledge_docs WHERE source_name = '/whitening'").pluck().get()).toBe(0);
    // A copy starts from the other page's draft (not its published text), unpublished.
    setHeadline(r, idOf(r, 'home'), 'Home draft only');
    const copy = createPage(r.db, { nav_label: 'Copy', key: 'copy-of-home', copy_of: idOf(r, 'home') }, r.actor);
    if (!copy.ok) throw new Error('not made');
    expect(pageById(r.db, copy.id)!.draft).toEqual(pageById(r.db, idOf(r, 'home'))!.draft);
    expect(pageById(r.db, copy.id)!.published).toBeNull();
    expect(createPage(r.db, { nav_label: 'Copy', key: 'copy-two', copy_of: 99999 }, r.actor)).toEqual({ ok: false, code: 'not_found' });
    expect(createPage(r.db, { nav_label: 'Copy', key: 'copy-three', copy_of: gone.id }, r.actor)).toEqual({ ok: false, code: 'not_found' });

    // Home cannot be archived; another page can, and its document goes with it.
    expect(archivePage(r.db, idOf(r, 'home'), r.actor)).toEqual({ ok: false, code: 'home' });
    expect(rowOf(r, idOf(r, 'home')).archived).toBe(0);
    expect(archivePage(r.db, 99999, r.actor)).toEqual({ ok: false, code: 'not_found' });
    expect(archivePage(r.db, gone.id, r.actor)).toEqual({ ok: false, code: 'not_found' });
    const contact = idOf(r, 'contact');
    expect(websiteDocBodies(r)).toHaveLength(7);
    expect(archivePage(r.db, contact, r.actor)).toEqual({ ok: true });
    expect(websiteDocBodies(r)).toHaveLength(6);
    expect(listPages(r.db).some((p) => p.id === contact)).toBe(false);

    // Twenty pages that are not archived at most: seven seeded, minus contact, plus the 40-letter key, 'ab', 'whitening' and 'copy-of-home' = 10.
    expect(listPages(r.db)).toHaveLength(10);
    for (let i = 0; i < 10; i++) expect(make(`filler-${i}`).ok, String(i)).toBe(true);
    expect(listPages(r.db)).toHaveLength(20);
    expect(make('one-too-many')).toEqual({ ok: false, code: 'too_many_pages' });
    expect(archivePage(r.db, idOf(r, 'filler-0'), r.actor)).toEqual({ ok: true });
    expect(make('one-too-many').ok).toBe(true);
  });

  it('fieldIssues finds a price in an FAQ answer and a promise in a hero', () => {
    const content: PageContent = {
      sections: [
        { id: 's1', kind: 'hero', headline: 'Gentle care', text: 'Your visit will be fully covered by insurance.', button_label: 'Book', button_action: 'book', art: 'smile' },
        {
          id: 's2',
          kind: 'faq',
          title: 'Questions',
          items: [
            { q: 'Where do I park?', a: 'Behind the building.' },
            { q: 'What does a cleaning cost?', a: 'A cleaning is $120 for most people.' },
          ],
        },
        { id: 's3', kind: 'insurance', title: 'Plans', text: 'We work with many plans.', carriers: ['Delta Dental', 'Your cleaning is $45 here'], ask_in_chat: true },
      ],
      seo: { title: 'Gentle care in Phoenix', description: 'Same-week visits for $59.' },
    };
    expect(fieldIssues(content, 'Dana')).toEqual([
      { section_id: 's1', field: 'text', key: 'guarantee' },
      { section_id: 's2', field: 'items.1.a', key: 'amount' },
      { section_id: 's3', field: 'carriers.1', key: 'amount' },
      { section_id: 'seo', field: 'description', key: 'amount' },
    ]);
    // Clean copy has none, and the question is not a price (only the answer is).
    const clean: PageContent = { ...content, sections: [content.sections[0]!, { ...content.sections[1]!, items: [{ q: 'What does a cleaning cost?', a: 'We will give you an estimate at your visit.' }] } as PageContent['sections'][number]], seo: { title: 'Welcome', description: 'A dental practice.' } };
    (clean.sections[0] as { text: string }).text = 'Same-week visits for the whole family.';
    expect(fieldIssues(clean, 'Dana')).toEqual([]);
  });
});
