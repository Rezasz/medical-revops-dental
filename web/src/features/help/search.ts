// The help search (plan FD-82): runs in the browser over the bundled articles. The query is never sent or logged.

import { ARTICLE_GROUPS, type HelpArticle } from './articles';

const MAX_QUERY = 80;
const MAX_RESULTS = 20;
const SIDE = 60;
const NO_HIT_LENGTH = 120;

/** Lower-cased, diacritics stripped, one character at a time so `map[i]` is the original index of folded character i. */
function fold(s: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  let i = 0;
  for (const ch of s) {
    const f = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    for (let k = 0; k < f.length; k++) map.push(i);
    folded += f;
    i += ch.length;
  }
  return { folded, map };
}
const plain = (s: string): string => fold(s).folded;

export interface SearchResult {
  article: HelpArticle;
  snippet: { before: string; hit: string; after: string };
}

export function searchArticles(articles: readonly HelpArticle[], q: string): SearchResult[] {
  const tokens = plain(q.slice(0, MAX_QUERY))
    .split(/\s+/)
    .filter((t) => t.length > 1);
  if (tokens.length === 0) return [];
  const groupRank = new Map(ARTICLE_GROUPS.map((g, i) => [g.id, i]));
  const scored: { article: HelpArticle; score: number; text: ReturnType<typeof fold> }[] = [];
  for (const article of articles) {
    const title = plain(article.title);
    const text = fold(article.text);
    let score = 0;
    let all = true;
    for (const t of tokens) {
      const inTitle = title.includes(t);
      const inText = text.folded.includes(t);
      if (!inTitle && !inText) {
        all = false;
        break;
      }
      score += (inTitle ? 3 : 0) + (inText ? 1 : 0);
    }
    if (all) scored.push({ article, score, text });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (groupRank.get(a.article.group) ?? 99) - (groupRank.get(b.article.group) ?? 99) ||
      a.article.order - b.article.order,
  );
  return scored.slice(0, MAX_RESULTS).map(({ article, text }) => ({ article, snippet: snippetOf(article.text, text, tokens) }));
}

function snippetOf(original: string, text: ReturnType<typeof fold>, tokens: string[]): SearchResult['snippet'] {
  let first = -1;
  let length = 0;
  for (const t of tokens) {
    const at = text.folded.indexOf(t);
    if (at !== -1 && (first === -1 || at < first || (at === first && t.length > length))) {
      first = at;
      length = t.length;
    }
  }
  // Only the title matched: open the text, and mark nothing.
  if (first === -1) return { before: '', hit: '', after: original.slice(0, NO_HIT_LENGTH) };
  const start = text.map[first] ?? 0;
  const end = Math.max(text.map[first + length] ?? original.length, start + 1);
  return { before: original.slice(Math.max(0, start - SIDE), start), hit: original.slice(start, end), after: original.slice(end, end + SIDE) };
}
