// The help articles (plan FD-82): markdown files in the web bundle, read with Vite's glob and parsed by hand. Editing an
// article is a code change. A bad file throws a message that names the rule and the slug, never the file's text.

import type { ChecklistStepId } from '@contracts';
import { parseMarkdown, type Inline } from './markdown';

/** FD-81's step ids: the six groups are the checklist's six steps. */
export type ArticleGroup = ChecklistStepId;

export interface HelpArticle {
  /** the file name without `.md`: 3 to 60 of a-z, 0-9 and hyphen */
  slug: string;
  title: string;
  group: ArticleGroup;
  order: number;
  /** FD-81 item ids, in the file's order */
  items: string[];
  /** markdown without its front matter */
  body: string;
  /** the body as plain words, for search */
  text: string;
}

// The titles are FD-81's step titles, word for word.
export const ARTICLE_GROUPS: readonly { id: ArticleGroup; title: string }[] = [
  { id: 'channels', title: 'Connect channels' },
  { id: 'teach', title: 'Teach your assistant' },
  { id: 'scenarios', title: 'Build scenarios' },
  { id: 'route', title: 'Route and track' },
  { id: 'reach', title: 'Reach out' },
  { id: 'prove', title: 'Prove it' },
];

const SLUG = /^[a-z0-9-]{3,60}$/;
const ITEM_ID = /^[a-z0-9_-]+$/;
const KEYS = ['title', 'group', 'order', 'items'];

const inlineText = (parts: Inline[]): string => parts.map((p) => p.text).join('');

/** The body as plain words: blocks and list items joined by a space, markup dropped, link texts kept. */
function plainText(body: string): string {
  return parseMarkdown(body)
    .map((b) => ('items' in b ? b.items.map(inlineText).join(' ') : inlineText(b.inline)))
    .join(' ');
}

/** Throws on bad front matter: an unknown or repeated key, a missing title, group or order, an unknown group, a title outside 4-70 characters, a bad item list or an empty body. */
export function parseArticle(slug: string, raw: string): HelpArticle {
  function fail(why: string): never {
    throw new Error(`article ${slug}: ${why}`);
  }
  if (!SLUG.test(slug)) fail('the slug must be 3 to 60 of a-z, 0-9 and hyphen');
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  if (lines[0]?.trimEnd() !== '---') return fail('front matter is missing');
  const close = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  if (close === -1) return fail('front matter is not closed');
  const fields = new Map<string, string>();
  for (const line of lines.slice(1, close)) {
    if (line.trim() === '') continue;
    const colon = line.indexOf(':');
    const key = colon === -1 ? '' : line.slice(0, colon).trim();
    if (!KEYS.includes(key)) return fail('front matter has an unknown key or a line that is not key: value');
    if (fields.has(key)) return fail(`front matter repeats ${key}`);
    fields.set(key, line.slice(colon + 1).trim());
  }
  const title = fields.get('title') ?? '';
  if (title.length < 4 || title.length > 70) fail('title must be 4 to 70 characters');
  const group = ARTICLE_GROUPS.find((g) => g.id === fields.get('group'));
  if (!group) fail('group is missing or not one of the six groups');
  const orderText = fields.get('order') ?? '';
  const order = Number(orderText);
  if (!/^-?\d+$/.test(orderText) || !Number.isSafeInteger(order)) fail('order must be an integer');
  const itemsText = fields.get('items');
  const items = itemsText === undefined || itemsText === '' ? [] : itemsText.split(',').map((s) => s.trim());
  if (items.some((id) => !ITEM_ID.test(id))) fail('items must be a comma list of item ids');
  if (new Set(items).size !== items.length) fail('items repeats an id');
  const body = lines
    .slice(close + 1)
    .join('\n')
    .trim();
  if (body === '') fail('the body is empty');
  return { slug, title, group: group.id, order, items, body, text: plainText(body) };
}

const FILES = import.meta.glob('./articles/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const groupRank = (g: ArticleGroup): number => ARTICLE_GROUPS.findIndex((x) => x.id === g);

/** Every seeded article, in group order and then `order`. Empty until the files exist. */
export const ARTICLES: readonly HelpArticle[] = Object.entries(FILES)
  .map(([path, raw]) => parseArticle(/([^/]+)\.md$/.exec(path)?.[1] ?? '', raw))
  .sort((a, b) => groupRank(a.group) - groupRank(b.group) || a.order - b.order);

/** The article that explains a setup item, or null. Each item names at most one. */
export function articleForItem(itemId: string): HelpArticle | null {
  return ARTICLES.find((a) => a.items.includes(itemId)) ?? null;
}
