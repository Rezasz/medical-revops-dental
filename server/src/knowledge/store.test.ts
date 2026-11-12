import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import type { KnowledgeInput } from '../contracts/knowledge.js';
import { setClockForTests } from '../lib/clock.js';
import { createDoc, deleteDoc, getDoc, knowledgeInput, listDocs, markReviewed, searchKnowledge, updateDoc } from './store.js';

const T0 = Date.parse('2026-11-10T10:00:00-07:00');
const DAY = 86_400_000;
let clockMs = T0;
let tmp: TmpDb | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
  setClockForTests(null);
});

function setup(): TmpDb {
  clockMs = T0;
  setClockForTests(() => clockMs);
  tmp = tmpDb();
  return tmp;
}

const input = (over: Partial<KnowledgeInput> = {}): KnowledgeInput => ({
  title: 'A document',
  source: 'text',
  source_name: null,
  body: 'Some words.',
  enabled: true,
  review_every_days: 180,
  ...over,
});

function add(t: TmpDb, over: Partial<KnowledgeInput> = {}): number {
  const doc = createDoc(t.db, input(over), null);
  expect(doc, 'created').toMatchObject({ id: expect.any(Number) });
  return (doc as { id: number }).id;
}

const titles = (t: TmpDb, q: string): string[] => searchKnowledge(t.db, q).map((p) => p.title);
const count = (t: TmpDb, sql: string, ...args: unknown[]): number => t.db.prepare(sql).pluck().get(...args) as number;
const ftsRows = (t: TmpDb, match: string): number => count(t, 'SELECT count(*) FROM knowledge_fts WHERE knowledge_fts MATCH ?', match);

describe('knowledge store', () => {
  it('a title or heading match ranks above a passing mention', () => {
    const t = setup();
    const filler = 'We see patients of every age and keep the office calm and friendly for the whole family. '.repeat(6);
    add(t, { title: 'New patients — what to bring', body: `${filler}Bring your card, and allow time for parking nearby. ${filler}` });
    add(t, { title: 'Location and parking', body: 'We are on the second floor of the building.' });
    add(t, { title: 'Office notes', body: `${filler}Ask about sealants at the next visit.` });
    add(t, { title: 'Front desk', body: `## Sealants\n\nA thin coating on the back teeth.\n\n## Other\n\n${filler}` });

    expect(titles(t, 'parking')).toEqual(['Location and parking', 'New patients — what to bring']);
    expect(titles(t, 'Is there PARKING?')[0]).toBe('Location and parking');
    const sealants = searchKnowledge(t.db, 'sealants');
    expect(sealants.map((p) => [p.title, p.heading])).toEqual([
      ['Front desk', 'Sealants'],
      ['Office notes', null],
    ]);
    // The hit words are marked with U+0002 and U+0003 in the body.
    expect(sealants[1]?.marked).toContain('\u0002sealants\u0003');
    expect(sealants[1]?.body).not.toContain('\u0002');
  });

  it('accents and case fold: cancelación finds cancelacion', () => {
    const t = setup();
    add(t, { title: 'Cancellation and late arrivals', body: 'POLITICA DE CANCELACION: avísenos un día antes.' });
    add(t, { title: 'Después de una extracción', body: 'Muerda la gasa con suavidad.' });
    expect(titles(t, 'cancelación')).toEqual(['Cancellation and late arrivals']);
    expect(titles(t, 'CANCELACION')).toEqual(['Cancellation and late arrivals']);
    expect(titles(t, 'avisenos')).toEqual(['Cancellation and late arrivals']);
    expect(titles(t, 'despues extraccion')).toEqual(['Después de una extracción']);
    // FTS syntax in a question is only words: none of these throws.
    for (const q of ['"parking" OR NEAR(', 'cancel* AND -', 'title:x', '((("', '^', 'NOT', '']) expect(() => searchKnowledge(t.db, q), q).not.toThrow();
    expect(titles(t, '"cancelacion" OR NEAR(')).toEqual(['Cancellation and late arrivals']);
    expect(searchKnowledge(t.db, 'the a of')).toEqual([]);
  });

  it('a disabled document never answers; an out-of-date one does, flagged', () => {
    const t = setup();
    const off = add(t, { title: 'Old fluoride notes', body: 'Fluoride varnish for children.', enabled: false });
    const stale = add(t, { title: 'Fluoride', body: 'Fluoride varnish after a cleaning.', review_every_days: 90 });
    expect(titles(t, 'fluoride')).toEqual(['Fluoride']);
    expect(searchKnowledge(t.db, 'fluoride')[0]?.out_of_date).toBe(false);
    expect(listDocs(t.db).map((d) => [d.id, d.enabled, d.status])).toEqual([
      [stale, true, 'synced'],
      [off, false, 'synced'],
    ]);

    // Ninety days on it is still in date; past that it reads out of date, and still answers.
    clockMs = T0 + 90 * DAY;
    expect(getDoc(t.db, stale)?.doc.status).toBe('synced');
    clockMs = T0 + 90 * DAY + 1;
    expect(getDoc(t.db, stale)?.doc.status).toBe('out_of_date');
    expect(searchKnowledge(t.db, 'fluoride').map((p) => [p.doc_id, p.out_of_date])).toEqual([[stale, true]]);
    // The one on 180 days is not.
    expect(getDoc(t.db, off)?.doc.status).toBe('synced');

    // Mark reviewed resets it.
    expect(markReviewed(t.db, stale)?.status).toBe('synced');
    expect(getDoc(t.db, stale)?.doc.reviewed_at).toBe(new Date(clockMs).toISOString());
    expect(searchKnowledge(t.db, 'fluoride')[0]?.out_of_date).toBe(false);
    expect(markReviewed(t.db, 9999)).toBeNull();

    // Switching the other back on makes it answer.
    const back = updateDoc(t.db, off, { ...input({ title: 'Old fluoride notes', body: 'Fluoride varnish for children.' }), enabled: true });
    expect(back).not.toBe('full');
    expect(titles(t, 'fluoride').sort()).toEqual(['Fluoride', 'Old fluoride notes']);
  });

  it('editing re-chunks and the index follows; deleting removes its passages', () => {
    const t = setup();
    const id = add(t, { title: 'After-care: extractions', body: 'Bite on the gauze for thirty minutes.\n\n# Swelling\n\nUse a cold pack.' });
    const other = add(t, { title: 'Hours', body: 'We open early on weekdays.' });
    expect(getDoc(t.db, id)?.chunks).toEqual([
      { seq: 1, heading: null, chars: 37 },
      { seq: 2, heading: 'Swelling', chars: 16 },
    ]);
    expect(titles(t, 'gauze')).toEqual(['After-care: extractions']);

    clockMs = T0 + DAY;
    const edited = updateDoc(t.db, id, input({ title: 'After-care: extractions', body: 'Rinse gently with warm salt water.' }));
    if (edited === 'full' || edited === 'not_found') throw new Error(String(edited));
    expect(edited.fields).toEqual(['body']);
    expect(edited.doc).toMatchObject({ chunks: 1, chars: 34, status: 'synced', read_at: new Date(clockMs).toISOString() });
    expect(searchKnowledge(t.db, 'gauze')).toEqual([]);
    expect(ftsRows(t, '"gauze"')).toBe(0);
    expect(titles(t, 'rinse')).toEqual(['After-care: extractions']);

    // A change to enabled or review_every_days alone keeps the chunks (and their ids).
    const ids = () => t.db.prepare('SELECT id FROM knowledge_chunks WHERE doc_id = ? ORDER BY seq').pluck().all(id);
    const before = ids();
    const toggled = updateDoc(t.db, id, input({ title: 'After-care: extractions', body: 'Rinse gently with warm salt water.', enabled: false, review_every_days: 365 }));
    expect(toggled !== 'full' && toggled !== 'not_found' && toggled.fields).toEqual(['enabled', 'review_every_days']);
    expect(ids()).toEqual(before);
    expect(searchKnowledge(t.db, 'rinse')).toEqual([]);

    expect(deleteDoc(t.db, id)).toBe(true);
    expect(deleteDoc(t.db, id)).toBe(false);
    expect(getDoc(t.db, id)).toBeNull();
    expect(updateDoc(t.db, id, input())).toBe('not_found');
    expect(ftsRows(t, '"rinse"')).toBe(0);
    expect(titles(t, 'weekdays')).toEqual(['Hours']);
    expect(getDoc(t.db, other)?.doc.chunks).toBe(1);
  });

  it('a title change re-chunks and the index finds the new title, not the old', () => {
    const t = setup();
    const id = add(t, { title: 'Parking garage', body: 'Level two is reserved for visitors.' });
    expect(titles(t, 'garage')).toEqual(['Parking garage']);
    const renamed = updateDoc(t.db, id, input({ title: 'Visitor lot', body: 'Level two is reserved for visitors.' }));
    expect(renamed !== 'full' && renamed !== 'not_found' && renamed.fields).toEqual(['title']);
    expect(searchKnowledge(t.db, 'garage')).toEqual([]);
    expect(ftsRows(t, 'title:"garage"')).toBe(0);
    expect(titles(t, 'lot')).toEqual(['Visitor lot']);
    expect(ftsRows(t, 'title:"lot"')).toBe(1);
  });

  it('deleting a document removes its chunks and their index rows through the cascade', () => {
    const t = setup();
    const keep = add(t, { title: 'Kept', body: 'Kept words stay.' });
    const gone = add(t, { title: 'Gone', body: 'First block.\n\n# Second\n\nSecond block.\n\n# Third\n\nThird block.' });
    expect(count(t, 'SELECT count(*) FROM knowledge_chunks WHERE doc_id = ?', gone)).toBe(3);
    expect(count(t, 'SELECT count(*) FROM knowledge_fts')).toBe(4);
    // Deleted by SQL, as the cascade does it: nothing in the store's own code runs.
    t.db.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(gone);
    expect(count(t, 'SELECT count(*) FROM knowledge_chunks WHERE doc_id = ?', gone)).toBe(0);
    expect(count(t, 'SELECT count(*) FROM knowledge_fts')).toBe(1);
    expect(ftsRows(t, '"block"')).toBe(0);
    expect(count(t, 'SELECT rowid FROM knowledge_fts')).toBe(count(t, 'SELECT id FROM knowledge_chunks WHERE doc_id = ?', keep));
  });

  it('at most three passages', () => {
    const t = setup();
    for (const n of ['one', 'two', 'three', 'four', 'five', 'six']) add(t, { title: `Floss ${n}`, body: `Floss once a day, ${n}.` });
    expect(searchKnowledge(t.db, 'floss')).toHaveLength(3);
    expect(searchKnowledge(t.db, 'floss', { limit: 1 })).toHaveLength(1);
  });

  it('a question touching two documents gets passages from both', () => {
    const t = setup();
    // Whitening ranks first in each of its three equal chunks (the title carries the word); the payment document holds
    // the second topic once, in a long chunk, so it ranks below all three. Three passages from the first document alone
    // would hide the second.
    const filler = 'The front desk can walk you through every option we offer for paying a bill over time. '.repeat(5);
    add(t, { title: 'Whitening trays', body: '## Fitting\n\nWhitening is step one.\n\n## Wear\n\nWhitening is step two.\n\n## Care\n\nWhitening is step six.' });
    add(t, { title: 'Payment plans', body: `${filler}Ask about financing today. ${filler}` });
    // Many rows without either word, so each word is rare enough to score (bm25 gives a word in most rows no weight).
    for (const n of ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']) add(t, { title: `Notes ${n}`, body: `Nothing about the topic here, ${n}.` });
    const hits = searchKnowledge(t.db, 'whitening financing');
    expect(hits.map((p) => [p.title, p.heading])).toEqual([
      ['Whitening trays', 'Fitting'],
      ['Whitening trays', 'Wear'],
      ['Payment plans', null],
    ]);
    expect(hits[2]?.marked).toContain('\u0002financing\u0003');
  });

  it('one matching document still answers three, in rank order', () => {
    const t = setup();
    add(t, { title: 'Whitening trays', body: '## Fitting\n\nWhitening is step one.\n\n## Wear\n\nWhitening is step two.\n\n## Care\n\nWhitening is step six.\n\n## Last\n\nWhitening is step ten.' });
    for (const n of ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']) add(t, { title: `Notes ${n}`, body: `Nothing about the topic here, ${n}.` });
    expect(searchKnowledge(t.db, 'whitening').map((p) => p.heading)).toEqual(['Fitting', 'Wear', 'Care']);
    expect(searchKnowledge(t.db, 'whitening', { limit: 2 })).toHaveLength(2);
    expect(searchKnowledge(t.db, 'whitening', { limit: 4 })).toHaveLength(4);
  });

  it('limits on size and count are enforced', () => {
    const t = setup();
    const ok = input();
    expect(knowledgeInput.safeParse(ok).success).toBe(true);
    const bad: [string, unknown][] = [
      ['title', { ...ok, title: 'x'.repeat(121) }],
      ['title', { ...ok, title: '   ' }],
      ['source_name', { ...ok, source_name: 'x'.repeat(201) }],
      ['body', { ...ok, body: 'x'.repeat(100_001) }],
      ['body', { ...ok, body: '\n \u0002 ' }],
      ['source', { ...ok, source: 'website' }],
      ['review_every_days', { ...ok, review_every_days: 30 }],
      ['url', { ...ok, url: 'https://example.com' }],
    ];
    for (const [field, body] of bad) expect(knowledgeInput.safeParse(body).success, field).toBe(false);
    expect(knowledgeInput.safeParse({ ...ok, title: 'x'.repeat(120), source_name: 'y'.repeat(200), body: 'z'.repeat(100_000) }).success).toBe(true);
    // Line endings count as stored.
    expect(knowledgeInput.parse({ ...ok, title: '  Hours  ', body: 'a\r\nb' })).toMatchObject({ title: 'Hours', body: 'a\nb' });

    // 2 000 000 characters in all.
    const raw = t.db.prepare(
      `INSERT INTO knowledge_docs (title, source, body, body_sha, status, reviewed_at, created_at, updated_at)
       VALUES ('Filler', 'text', ?, 'x', 'synced', '2026-11-10T17:00:00.000Z', '2026-11-10T17:00:00.000Z', '2026-11-10T17:00:00.000Z')`,
    );
    raw.run('w'.repeat(1_999_990));
    expect(createDoc(t.db, input({ body: 'x'.repeat(11) }), null)).toBe('full');
    const fits = createDoc(t.db, input({ body: 'x'.repeat(10) }), null);
    expect(fits).not.toBe('full');
    if (fits === 'full') return;
    expect(updateDoc(t.db, fits.id, input({ body: 'x'.repeat(11) }))).toBe('full');
    expect(updateDoc(t.db, fits.id, input({ title: 'Renamed', body: 'x'.repeat(10) }))).not.toBe('full');
    t.db.prepare('DELETE FROM knowledge_docs').run();

    // 200 documents.
    for (let i = 0; i < 199; i += 1) raw.run('w');
    expect(createDoc(t.db, input(), null)).not.toBe('full');
    expect(createDoc(t.db, input(), null)).toBe('full');
    expect(count(t, 'SELECT count(*) FROM knowledge_docs')).toBe(200);
  });

  it('the title weighs three and a heading two against the body', () => {
    const t = setup();
    // FTS5's bm25 multiplies each column's hits by its weight, over the row's whole length. Each pair has rows of equal
    // length: one hit in the title against two in a body, and one hit in a heading against one in a shorter row. With
    // equal weights the body rows win; with title 3, heading 2, body 1, the title and the heading do.
    add(t, { title: 'Sealants', body: 'A thin coating on the back teeth.' });
    add(t, { title: 'Office', body: 'Sealants sealants on the molars for kids.' });
    add(t, { title: 'Front desk', body: '## Mouthguards\n\nMade to fit in one visit.' });
    add(t, { title: 'Clinic', body: 'Mouthguards for sports and for the night.' });
    for (const n of ['one', 'two', 'three', 'four']) add(t, { title: `Filler ${n}`, body: `Nothing about the topic here at all, ${n}.` });
    expect(titles(t, 'sealants')).toEqual(['Sealants', 'Office']);
    expect(titles(t, 'mouthguards')).toEqual(['Front desk', 'Clinic']);
  });

  it('a document gives two passages while two others match once each: the second passage of the first beats the third document', () => {
    const t = setup();
    // Whitening ranks first in each of its three chunks (the title carries the word). Payment plans and Insurance hold the
    // second topic once each, in the same long chunk, so they rank below all three and Payment plans first (chunk id).
    const filler = 'The front desk can walk you through every option we offer for paying a bill over time. '.repeat(5);
    add(t, { title: 'Whitening trays', body: '## Fitting\n\nWhitening is step one.\n\n## Wear\n\nWhitening is step two.\n\n## Care\n\nWhitening is step six.' });
    add(t, { title: 'Payment plans', body: `${filler}Ask about financing today. ${filler}` });
    add(t, { title: 'Insurance forms', body: `${filler}Ask about financing today. ${filler}` });
    for (const n of ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']) add(t, { title: `Notes ${n}`, body: `Nothing about the topic here, ${n}.` });
    // Two from the first document and one from the second; a cap of one per document would answer one each from three.
    expect(searchKnowledge(t.db, 'whitening financing').map((p) => [p.title, p.heading])).toEqual([
      ['Whitening trays', 'Fitting'],
      ['Whitening trays', 'Wear'],
      ['Payment plans', null],
    ]);
  });
});
