import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, tmpDb, type TestApp, type TmpDb } from '../../test/helpers.js';
import type { PageContent } from '../contracts.js';
import { searchKnowledge } from '../knowledge/store.js';
import { setClockForTests } from '../lib/clock.js';
import { syncSiteKnowledge } from './knowledge.js';
import { insertPage } from './store.js';

let tmp: TmpDb | null = null;
let t: TestApp | null = null;
afterEach(async () => {
  setClockForTests(null);
  tmp?.cleanup();
  tmp = null;
  await t?.cleanup();
  t = null;
});

const content = (headline: string): PageContent => ({
  sections: [
    { id: 's1', kind: 'hero', headline, text: 'Same-week appointments for the whole family.', button_label: 'Book', button_action: 'book', art: 'smile' },
    { id: 's2', kind: 'faq', title: 'Parking', items: [{ q: 'Where do I park?', a: 'Visitor parking is behind the building.' }] },
  ],
  seo: { title: 'Welcome', description: 'A dental practice.' },
});

const websiteDocs = (t: TmpDb) =>
  t.db.prepare("SELECT id, title, source, source_name, status, enabled, body FROM knowledge_docs WHERE source = 'website' ORDER BY id").all() as {
    id: number;
    title: string;
    source: string;
    source_name: string;
    status: string;
    enabled: number;
    body: string;
  }[];

describe('site knowledge', () => {
  it('a published page becomes one website document; archiving removes it', () => {
    setClockForTests(() => Date.parse('2026-11-10T10:00:00-07:00'));
    tmp = tmpDb();
    const id = insertPage(tmp.db, { key: 'home', path: '/', nav_label: 'Home', position: 1, content: content('Gentle care in Phoenix') });
    expect(syncSiteKnowledge(tmp.db, id)).toBe('synced');
    const [doc] = websiteDocs(tmp);
    expect(doc).toMatchObject({ title: 'Website: Home', source: 'website', source_name: '/', status: 'synced', enabled: 1 });
    expect(doc?.body).toContain('## Gentle care in Phoenix');
    expect(searchKnowledge(tmp.db, 'parking').map((h) => h.doc_id)).toEqual([doc?.id]);

    // Syncing again changes nothing; a newly published version replaces the same document's text.
    expect(syncSiteKnowledge(tmp.db, id)).toBe('synced');
    expect(websiteDocs(tmp)).toHaveLength(1);
    const v2 = JSON.stringify(content('Evening hours on Thursdays'));
    tmp.db.prepare('UPDATE site_pages SET published = ?, published_version = 2, draft = ?, draft_version = 2 WHERE id = ?').run(v2, v2, id);
    expect(syncSiteKnowledge(tmp.db, id)).toBe('synced');
    expect(websiteDocs(tmp).map((d) => [d.id, d.body.includes('Evening hours'), d.body.includes('Gentle care')])).toEqual([[doc?.id, true, false]]);

    // Archived, or never published, the page has no document.
    tmp.db.prepare('UPDATE site_pages SET archived = 1 WHERE id = ?').run(id);
    expect(syncSiteKnowledge(tmp.db, id)).toBe('removed');
    expect(websiteDocs(tmp)).toEqual([]);
    expect(tmp.db.prepare('SELECT count(*) FROM knowledge_chunks').pluck().get()).toBe(0);
    tmp.db.prepare('UPDATE site_pages SET archived = 0, published = NULL, published_version = NULL WHERE id = ?').run(id);
    expect(syncSiteKnowledge(tmp.db, id)).toBe('removed');
    expect(websiteDocs(tmp)).toEqual([]);
    expect(syncSiteKnowledge(tmp.db, 9999)).toBe('removed');
  });

  it("a website document is the site's: the knowledge API cannot edit or delete it, only read it", async () => {
    t = await buildTestApp();
    const id = insertPage(t.db, { key: 'home', path: '/', nav_label: 'Home', position: 1, content: content('Gentle care in Phoenix') });
    expect(syncSiteKnowledge(t.db, id)).toBe('synced');
    const docId = t.db.prepare("SELECT id FROM knowledge_docs WHERE source = 'website'").pluck().get() as number;
    const admin = authCookie(t.app, t.db, { role: 'admin' });
    const body = { title: 'Mine now', source: 'text', source_name: null, body: 'Other words.', enabled: true, review_every_days: 180 };
    const put = await t.app.inject({ method: 'PUT', url: `/api/knowledge/${docId}`, headers: { cookie: admin }, payload: body });
    expect([put.statusCode, put.json()]).toEqual([409, { error: 'website_document' }]);
    const del = await t.app.inject({ method: 'DELETE', url: `/api/knowledge/${docId}`, headers: { cookie: admin } });
    expect([del.statusCode, del.json()]).toEqual([409, { error: 'website_document' }]);
    expect(t.db.prepare('SELECT title FROM knowledge_docs WHERE id = ?').pluck().get(docId)).toBe('Website: Home');
    expect(t.db.prepare("SELECT count(*) FROM audit_log WHERE action LIKE 'knowledge.%'").pluck().get()).toBe(0);
    const read = await t.app.inject({ method: 'GET', url: `/api/knowledge/${docId}`, headers: { cookie: admin } });
    expect(read.statusCode).toBe(200);
    // And a website document cannot be made through the API.
    const post = await t.app.inject({ method: 'POST', url: '/api/knowledge', headers: { cookie: admin }, payload: { ...body, source: 'website' } });
    expect(post.statusCode).toBe(400);
  });
});
