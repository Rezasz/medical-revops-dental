import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { DEFAULT_ASSISTANT_SETTINGS, humanFirstName } from '../assistant/settings.js';
import { setClockForTests } from '../lib/clock.js';
import { ATLANTIC_STAFF, seedAtlanticStaff } from '../seed/atlantic.js';
import { ATLANTIC_ASSISTANT } from '../seed/atlanticSetup.js';
import { PageContentSchema, plainText } from './sections.js';
import { SITE_SEED_PAGES, seedSite } from './seed.js';
import { getSiteTheme, listPages } from './store.js';

let tmp: TmpDb | null = null;
afterEach(() => {
  setClockForTests(null);
  tmp?.cleanup();
  tmp = null;
});

const snapshot = (t: TmpDb) =>
  ['site_pages', 'site_page_versions', 'knowledge_docs', 'knowledge_chunks'].map((table) => t.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());

/** Every string a page holds, as the site shows it. */
const textsOf = (c: unknown): string[] =>
  typeof c === 'string' ? [c] : Array.isArray(c) ? c.flatMap(textsOf) : c !== null && typeof c === 'object' ? Object.values(c).flatMap(textsOf) : [];

describe('the seed', () => {
  it('seven pages are published once; a second boot writes nothing; copy passes detectOutbound', () => {
    setClockForTests(() => Date.parse('2026-11-10T10:00:00-07:00'));
    tmp = tmpDb();
    expect(seedSite(tmp.db)).toEqual({ pages: 7 });
    const pages = listPages(tmp.db);
    expect(pages.map((p) => [p.key, p.path, p.nav_label])).toEqual([
      ['home', '/', 'Home'],
      ['new_patients', '/new-patients', 'New patients'],
      ['emergency', '/emergency', 'Emergency'],
      ['invisalign', '/invisalign', 'Invisalign'],
      ['insurance', '/insurance', 'Insurance'],
      ['team', '/team', 'Meet the team'],
      ['contact', '/contact', 'Contact'],
    ]);
    for (const p of pages) {
      expect(p, p.key).toMatchObject({ in_nav: true, archived: false, draft_version: 1, published_version: 1 });
      expect(p.published, p.key).toEqual(p.draft);
    }
    expect(tmp.db.prepare('SELECT count(*) FROM site_page_versions WHERE version = 1 AND published_by IS NULL').pluck().get()).toBe(7);
    expect(tmp.db.prepare('SELECT count(*) FROM site_pages WHERE published_by IS NOT NULL').pluck().get()).toBe(0);
    // One website document per page, and the theme.
    expect(tmp.db.prepare("SELECT source_name FROM knowledge_docs WHERE source = 'website' ORDER BY source_name").pluck().all()).toEqual(
      ['/', '/contact', '/emergency', '/insurance', '/invisalign', '/new-patients', '/team'],
    );
    expect(getSiteTheme(tmp.db)).toEqual({ primary: '#0F766E', accent: '#F59E0B', font: 'rounded', mark: 'tooth' });

    // A second boot, and one after an admin's change, write nothing.
    const before = snapshot(tmp);
    expect(seedSite(tmp.db)).toEqual({ pages: 0 });
    expect(snapshot(tmp)).toEqual(before);
    tmp.db.prepare('UPDATE site_pages SET archived = 1 WHERE key = ?').run('invisalign');
    expect(seedSite(tmp.db)).toEqual({ pages: 0 });
    expect(listPages(tmp.db)).toHaveLength(6);

    // The copy: valid, plain, fictional, and passing the outbound detectors for either install's human contact.
    for (const s of SITE_SEED_PAGES) {
      expect(PageContentSchema.safeParse(s.content).success, s.key).toBe(true);
      const texts = textsOf(s.content);
      for (const humanName of [humanFirstName(DEFAULT_ASSISTANT_SETTINGS), humanFirstName(ATLANTIC_ASSISTANT)]) {
        for (const text of texts) expect(detectOutbound(text, { humanName }), `${s.key}: ${text}`).toEqual([]);
        expect(detectOutbound(plainText(s.content), { humanName }), s.key).toEqual([]);
      }
      // No prices, no promise of coverage, no line that diagnoses, and no real staff name off the Atlantic install.
      for (const text of texts) {
        expect(text, s.key).not.toMatch(/\$|\bfree\b|\bguarantee/i);
        expect(text, s.key).not.toMatch(/\bcover(s|ed|age)?\b/i);
        expect(text, s.key).not.toMatch(/\b(you have|you've got|it's a|it is a|that's a)\b/i);
      }
    }
    const realNames = ATLANTIC_STAFF.slice(0, 3).map((m) => m.last_name || m.first_name);
    for (const name of realNames) expect(JSON.stringify(SITE_SEED_PAGES), name).not.toContain(name);
    for (const name of realNames) expect(JSON.stringify(listPages(tmp.db).map((p) => p.published)), name).not.toContain(name);
    // The demo's review is shown as an example: the seed has one on Home and one on the team page.
    expect(SITE_SEED_PAGES.filter((p) => p.content.sections.some((s) => s.kind === 'reviews_quote')).map((p) => p.key)).toEqual(['home', 'team']);
  });

  it("the team section uses the Atlantic staff's names only on the Atlantic install, and never the assistant's human contact", () => {
    tmp = tmpDb();
    seedAtlanticStaff(tmp.db);
    expect(seedSite(tmp.db)).toEqual({ pages: 7 });
    const team = listPages(tmp.db).find((p) => p.key === 'team')?.published?.sections.find((s) => s.kind === 'team');
    const names = team?.kind === 'team' ? team.members.map((m) => m.name) : [];
    const wanted = [ATLANTIC_STAFF[1], ATLANTIC_STAFF[2]].map((m) => `${m?.first_name ?? ''} ${m?.last_name ?? ''}`.trim());
    expect(names).toEqual(wanted);
    const human = humanFirstName(ATLANTIC_ASSISTANT);
    expect(JSON.stringify(listPages(tmp.db).map((p) => p.published)), 'the human contact').not.toContain(human);
    for (const text of textsOf(team)) expect(detectOutbound(text, { humanName: human }), text).toEqual([]);
    for (const p of listPages(tmp.db)) expect(detectOutbound(plainText(p.published!), { humanName: human }), p.key).toEqual([]);
  });
});
