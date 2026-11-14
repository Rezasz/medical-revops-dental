import { describe, expect, it } from 'vitest';
import { ARTICLE_GROUPS, type HelpArticle } from './articles';
import { searchArticles } from './search';

const [G0, G1] = [ARTICLE_GROUPS[0]!.id, ARTICLE_GROUPS[1]!.id];
// Invented articles; `text` is what the parser would make of a body.
const art = (slug: string, title: string, text: string, over: Partial<HelpArticle> = {}): HelpArticle => ({
  slug,
  title,
  group: G0,
  order: 10,
  items: [],
  body: text,
  text,
  ...over,
});

describe('help search', () => {
  it('every token must match', () => {
    const list = [
      art('aaa', 'Opening hours', 'Set the hours your front office is open.'),
      art('bbb', 'Greetings', 'Write what the assistant says at the start.'),
      art('ccc', 'Callback hours', 'Choose when someone calls a patient back.'),
    ];
    expect(searchArticles(list, 'hours').map((r) => r.article.slug).sort()).toEqual(['aaa', 'ccc']);
    expect(searchArticles(list, 'hours callback').map((r) => r.article.slug)).toEqual(['ccc']);
    expect(searchArticles(list, 'hours zebra')).toEqual([]);
    // One-character tokens are dropped, so "a" never narrows or widens; a query of only those finds nothing.
    expect(searchArticles(list, 'hours a').map((r) => r.article.slug).sort()).toEqual(['aaa', 'ccc']);
    expect(searchArticles(list, 'a')).toEqual([]);
    expect(searchArticles(list, '   ')).toEqual([]);
    // The query is cut to 80 characters: a token that starts past the cut never counts.
    expect(searchArticles(list, `hours ${' '.repeat(80)}zebra`).map((r) => r.article.slug).sort()).toEqual(['aaa', 'ccc']);
  });

  it('title hits rank first', () => {
    const list = [
      art('text-only', 'Greetings', 'The callback is explained here, and callback again.'),
      art('title-hit', 'Callback hours', 'Pick the days.'),
    ];
    const r = searchArticles(list, 'callback');
    expect(r.map((x) => x.article.slug)).toEqual(['title-hit', 'text-only']);
    // A title hit (3) plus a text hit (1) outscores two text hits (1 + 1).
    const two = searchArticles([art('t1', 'One', 'alpha beta'), art('t2', 'Alpha', 'beta')], 'alpha beta');
    expect(two.map((x) => x.article.slug)).toEqual(['t2', 't1']);
    // Ties go by group order, then by `order`.
    const tied = [
      art('g1-a', 'Same', 'word', { group: G1, order: 1 }),
      art('g0-b', 'Same', 'word', { group: G0, order: 20 }),
      art('g0-a', 'Same', 'word', { group: G0, order: 5 }),
    ];
    expect(searchArticles(tied, 'word').map((x) => x.article.slug)).toEqual(['g0-a', 'g0-b', 'g1-a']);
  });

  it('diacritics and case fold', () => {
    const list = [art('cafe', 'Café hours', 'The Crème brûlée corner is OPEN.')];
    for (const q of ['cafe', 'CAFÉ', 'creme brulee', 'crème BRÛLÉE', 'open']) expect(searchArticles(list, q).map((r) => r.article.slug), q).toEqual(['cafe']);
    // The snippet keeps the article's own spelling.
    expect(searchArticles(list, 'creme')[0]?.snippet.hit).toBe('Crème');
    expect(searchArticles(list, 'zzz')).toEqual([]);
  });

  it('at most 20', () => {
    const list = Array.from({ length: 30 }, (_, i) => art(`item-${String(i).padStart(2, '0')}`, `Item ${i}`, 'shared words here', { order: i + 1 }));
    const r = searchArticles(list, 'shared');
    expect(r).toHaveLength(20);
    // The first twenty by order, since all tie.
    expect(r.map((x) => x.article.slug)).toEqual(list.slice(0, 20).map((a) => a.slug));
  });

  it('snippet around the first hit', () => {
    const lead = 'a'.repeat(100);
    const tail = 'z'.repeat(100);
    const list = [art('snip', 'Nothing', `${lead} Needle ${tail} needle again`)];
    const [r] = searchArticles(list, 'needle');
    // 60 characters on each side of the first hit, the hit in the article's own case.
    expect(r?.snippet).toEqual({ before: `${'a'.repeat(59)} `, hit: 'Needle', after: ` ${'z'.repeat(59)}` });
    expect(r?.snippet.before).toHaveLength(60);
    expect(r?.snippet.after).toHaveLength(60);
    // Near the start or the end, the sides are shorter; with two tokens the earlier hit wins.
    const short = searchArticles([art('sh', 'Nothing', 'start middle end')], 'end middle')[0]?.snippet;
    expect(short).toEqual({ before: 'start ', hit: 'middle', after: ' end' });
    // A title-only hit has no hit in the text: the snippet opens the text and marks nothing.
    const titleOnly = searchArticles([art('to', 'Needle', 'b'.repeat(200))], 'needle')[0]?.snippet;
    expect(titleOnly).toEqual({ before: '', hit: '', after: 'b'.repeat(120) });
  });
});
