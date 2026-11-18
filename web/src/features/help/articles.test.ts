import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKLIST_ITEM_IDS } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ADMIN_ROUTES, STAFF_ROUTES } from '../../app/routes';
import { ARTICLE_GROUPS, ARTICLES, parseArticle } from './articles';
import { linkTarget, parseMarkdown, type Inline } from './markdown';
import { RECIPE } from './recipe';

const FOLDER = join(dirname(fileURLToPath(import.meta.url)), 'articles');
// The folder is missing from a checkout until its first article is committed, so an absent one reads as empty.
const FILES = existsSync(FOLDER) ? readdirSync(FOLDER).filter((f) => f.endsWith('.md')).sort() : [];
const rawOf = (slug: string): string => readFileSync(join(FOLDER, `${slug}.md`), 'utf8');

// The plan's table, written out: slug, title, group and checklist items of each seeded article. The 21 of FD-82 come first;
// FD-158 added the rest, from the Help Centre guide.
const SEEDED: { slug: string; title: string; group: string; items: string[] }[] = [
  { slug: 'texts-and-email', title: 'Connect texts and email', group: 'channels', items: ['sms', 'email', 'whatsapp'] },
  { slug: 'website-chat', title: 'Put chat on your website', group: 'channels', items: ['webchat'] },
  { slug: 'phone-line', title: 'Answer the phone', group: 'channels', items: ['voice'] },
  { slug: 'practice-details', title: 'Practice details and hours', group: 'teach', items: ['practice'] },
  { slug: 'name-and-greetings', title: 'Name your assistant and write its greetings', group: 'teach', items: ['persona', 'greetings'] },
  { slug: 'guardrails', title: 'The rules it never breaks', group: 'teach', items: ['guardrails'] },
  { slug: 'practice-documents', title: 'Teach it from your documents', group: 'teach', items: ['knowledge'] },
  { slug: 'connect-dentrix', title: 'Connect Dentrix and the other practice systems', group: 'scenarios', items: ['dentrix', 'systems'] },
  { slug: 'write-a-scenario', title: 'Write a scenario with the @action picker', group: 'scenarios', items: ['scenarios'] },
  { slug: 'auto-draft-human', title: 'Auto, draft or a person: choosing the policy', group: 'scenarios', items: [] },
  { slug: 'playground', title: 'Try it in the Playground', group: 'scenarios', items: ['playground'] },
  { slug: 'teams-and-handoffs', title: 'Teams and handoffs', group: 'route', items: ['teams'] },
  { slug: 'reply-time-promises', title: 'Reply-time promises', group: 'route', items: ['promises'] },
  { slug: 'callback-hours', title: 'Callback hours', group: 'route', items: ['callbacks'] },
  { slug: 'labels-and-macros', title: 'Labels and macros', group: 'route', items: [] },
  { slug: 'inbox-day-to-day', title: 'The inbox, day to day', group: 'route', items: [] },
  { slug: 'recall', title: 'Recall and the other workflows', group: 'reach', items: ['recall'] },
  { slug: 'website-bubbles', title: 'Website bubbles', group: 'reach', items: ['bubble'] },
  { slug: 'review-link', title: 'Your review link, with no gating', group: 'reach', items: ['reviews'] },
  { slug: 'test-suites', title: 'Prove it with a test suite', group: 'prove', items: ['prove'] },
  { slug: 'reports', title: 'Read your reports and the morning huddle', group: 'prove', items: [] },
  { slug: 'find-your-way-around', title: 'Find your way around', group: 'start', items: [] },
  { slug: 'roles-and-signing-in', title: 'Roles and signing in', group: 'start', items: [] },
  { slug: 'five-ideas-and-learning-path', title: 'Five ideas behind the app, and where to start', group: 'start', items: [] },
  { slug: 'setup-checklist', title: 'The setup checklist', group: 'start', items: [] },
  { slug: 'setup-and-settings', title: 'Setup and settings: this device, WhatsApp and the survey', group: 'start', items: [] },
  { slug: 'integrations', title: 'Integrations: models, channels and practice systems', group: 'channels', items: [] },
  { slug: 'schedule', title: 'Schedule: the visits the assistant may offer', group: 'scenarios', items: [] },
  { slug: 'team-accounts', title: 'Team accounts: adding people and signing them in', group: 'route', items: [] },
  { slug: 'website', title: 'The Website page: pages, search listing and booking', group: 'reach', items: [] },
  { slug: 'reputation', title: 'Reputation: reviews and replies', group: 'reach', items: [] },
  { slug: 'content', title: 'Content: drafts, calendar and automations', group: 'reach', items: [] },
  { slug: 'campaigns', title: 'Campaigns: texts, live chat, ads and search', group: 'reach', items: [] },
  { slug: 'audit-log', title: 'The audit log: who did what, and when', group: 'prove', items: [] },
  { slug: 'today', title: 'Today: start every morning here', group: 'day', items: [] },
  { slug: 'calls', title: 'Calls: every call, answered', group: 'day', items: [] },
  { slug: 'workflows-overview', title: 'The Workflows page: lifecycle, outreach and reports', group: 'day', items: [] },
  { slug: 'patients', title: 'The Patients page: lists, chips and the record', group: 'day', items: [] },
  { slug: 'ask-ai', title: 'Ask AI: questions and actions for staff', group: 'day', items: [] },
  { slug: 'on-your-phone', title: 'The app on your phone', group: 'day', items: [] },
  { slug: 'glossary', title: 'Glossary', group: 'more', items: [] },
  { slug: 'troubleshooting-and-faq', title: 'When something looks wrong', group: 'more', items: [] },
];
const SEEDED_COUNT = 42;

// "Each article holds 120–900 words": the body, without its front matter.
const wordsIn = (body: string): number => body.split(/\s+/).filter((w) => w !== '').length;

/** Every link in an article's body, from its parsed blocks. */
function linksOf(body: string): { text: string; href: string }[] {
  const out: { text: string; href: string }[] = [];
  const take = (parts: Inline[]): void => {
    for (const p of parts) if (p.kind === 'link') out.push({ text: p.text, href: p.href });
  };
  for (const b of parseMarkdown(body)) {
    if ('items' in b) b.items.forEach(take);
    else take(b.inline);
  }
  return out;
}

// The patterns of the plan's rule and PM consult 64 decision 10.
const RAW_HTML = /<[A-Za-z/!]/;
const FORBIDDEN = ['QualiBot', 'Bright Smile', 'Ashtiani', 'Erika', 'Benita'];
const PHONE = /(?:\d[\s.\-()[\]]*){7,}/;
const EMAIL = /\S+@\S+/g;
const realEmail = (text: string): boolean => (text.match(EMAIL) ?? []).some((e) => !e.endsWith('@example.com'));
const forbiddenIn = (text: string): string[] => FORBIDDEN.filter((n) => text.toLowerCase().includes(n.toLowerCase()));

// The sections of the screens an article may link into, from the code that draws them: Integrations' categories,
// Inbox settings' sections and the assistant setup's sections.
const ANCHORS: Record<string, string[]> = {
  '/settings/integrations': ['ig-channels', 'ig-practice', 'ig-ai', 'ig-growth'],
  '/settings/inbox': ['teams', 'who-handles-what', 'reply-time-promises', 'callback-hours', 'labels', 'macros'],
  '/assistant/setup': ['who', 'greetings', 'languages', 'practice'],
};

const GOOD = ['---', 'title: Connect texts and email', 'group: channels', 'order: 10', 'items: sms, email', '---', '', '## Start', '', 'Open **Settings** and go on.'].join('\n');
/** The same file with one front-matter line replaced (or, with null, removed). */
const withLine = (from: string, to: string | null): string => GOOD.split('\n').flatMap((l) => (l === from ? (to === null ? [] : [to]) : [l])).join('\n');

describe('help articles', () => {
  it('parseArticle refuses an unknown key, a missing title or group, a bad order and an unknown group', () => {
    const ok = parseArticle('texts-and-email', GOOD);
    expect(ok).toMatchObject({ slug: 'texts-and-email', title: 'Connect texts and email', group: 'channels', order: 10, items: ['sms', 'email'] });
    expect(ok.body).toBe('## Start\n\nOpen **Settings** and go on.');
    // `text` is plain: no markup characters, headings and paragraphs joined, for search.
    expect(ok.text).toBe('Start Open Settings and go on.');
    // items are optional; CRLF files read the same.
    expect(parseArticle('plain-one', withLine('items: sms, email', null)).items).toEqual([]);
    expect(parseArticle('texts-and-email', GOOD.replace(/\n/g, '\r\n'))).toEqual(ok);

    const bad: [string, string][] = [
      ['an unknown key', withLine('order: 10', 'order: 10\nauthor: someone')],
      ['a repeated key', withLine('order: 10', 'order: 10\norder: 11')],
      ['a missing title', withLine('title: Connect texts and email', null)],
      ['a missing group', withLine('group: channels', null)],
      ['a missing order', withLine('order: 10', null)],
      ['an unknown group', withLine('group: channels', 'group: measure')],
      ['a bad order', withLine('order: 10', 'order: ten')],
      ['a decimal order', withLine('order: 10', 'order: 10.5')],
      ['an empty order', withLine('order: 10', 'order:')],
      ['a title of 3 characters', withLine('title: Connect texts and email', 'title: Hey')],
      ['a title of 71 characters', withLine('title: Connect texts and email', `title: ${'x'.repeat(71)}`)],
      ['an empty item', withLine('items: sms, email', 'items: sms,, email')],
      ['a repeated item', withLine('items: sms, email', 'items: sms, sms')],
      ['no front matter', '## Start\n\nBody.'],
      ['an unclosed front matter', GOOD.replace('---\n\n## Start', '\n## Start')],
      ['an empty body', GOOD.split('\n').slice(0, 6).join('\n')],
    ];
    for (const [name, raw] of bad) expect(() => parseArticle('texts-and-email', raw), name).toThrow();
    // The title bounds are 4 and 70 characters.
    expect(parseArticle('texts-and-email', withLine('title: Connect texts and email', 'title: Four')).title).toBe('Four');
    expect(parseArticle('texts-and-email', withLine('title: Connect texts and email', `title: ${'x'.repeat(70)}`)).title).toHaveLength(70);
    // A slug is the file name: 3 to 60 of a-z, 0-9 and hyphen.
    for (const slug of ['ab', 'Upper-case', 'has space', 'under_score', 'x'.repeat(61), '']) expect(() => parseArticle(slug, GOOD), slug).toThrow();
    expect(parseArticle('x'.repeat(60), GOOD).slug).toHaveLength(60);
    // The error names the rule, never the file's text.
    expect(() => parseArticle('texts-and-email', withLine('order: 10', 'order: SECRET-WORDS'))).toThrow(/order/);
    try {
      parseArticle('texts-and-email', withLine('order: 10', 'order: SECRET-WORDS'));
    } catch (e) {
      expect(String(e)).not.toContain('SECRET-WORDS');
    }
  });

  it('the nine groups: FD-81\'s six step titles in order, between Start here and the two day-to-day groups', () => {
    expect(ARTICLE_GROUPS).toEqual([
      { id: 'start', title: 'Start here', tag: 'START' },
      { id: 'channels', title: 'Connect channels', tag: '01' },
      { id: 'teach', title: 'Teach your assistant', tag: '02' },
      { id: 'scenarios', title: 'Build scenarios', tag: '03' },
      { id: 'route', title: 'Route and track', tag: '04' },
      { id: 'reach', title: 'Reach out', tag: '05' },
      { id: 'prove', title: 'Prove it', tag: '06' },
      { id: 'day', title: 'Run the day', tag: 'DAILY' },
      { id: 'more', title: 'Look things up', tag: 'LOOKUP' },
    ]);
    // A card's number is the checklist's step number, so the six steps keep 01 to 06 wherever the new groups sit.
    expect(ARTICLE_GROUPS.filter((g) => /^\d+$/.test(g.tag)).map((g) => g.tag)).toEqual(['01', '02', '03', '04', '05', '06']);
    expect(new Set(ARTICLE_GROUPS.map((g) => g.title)).size).toBe(ARTICLE_GROUPS.length);
  });

  it('the recipe is six moves, each opening one of the plan\'s articles', () => {
    expect(RECIPE.map((m) => [m.n, m.title, m.slug])).toEqual([
      [1, 'How does it start?', 'write-a-scenario'],
      [2, 'Name the situation', 'write-a-scenario'],
      [3, 'Write the steps', 'write-a-scenario'],
      [4, 'Check the limits', 'guardrails'],
      [5, 'Route the exceptions', 'teams-and-handoffs'],
      [6, 'Test, then go live', 'test-suites'],
    ]);
    for (const m of RECIPE) {
      expect(m.line.length, m.title).toBeGreaterThan(10);
      expect(m.line, m.title).not.toContain('\n');
    }
  });

  it('every seeded article parses, with unique slugs and orders', () => {
    // One file per seeded article, and no other.
    expect(FILES).toEqual(SEEDED.map((a) => `${a.slug}.md`).sort());
    expect(ARTICLES).toHaveLength(SEEDED_COUNT);
    expect(new Set(ARTICLES.map((a) => a.slug)).size).toBe(SEEDED_COUNT);
    // An order is unique across the whole help centre, so a tie can never reorder a group.
    expect(new Set(ARTICLES.map((a) => a.order)).size).toBe(SEEDED_COUNT);
    // Each file's own front matter says what the plan's table says.
    for (const want of SEEDED) {
      const got = ARTICLES.find((a) => a.slug === want.slug);
      expect(got, want.slug).toMatchObject({ title: want.title, group: want.group, items: want.items });
      // The file parses on its own, and holds 120 to 900 words.
      expect(parseArticle(want.slug, rawOf(want.slug)), want.slug).toEqual(got);
      const words = wordsIn(got?.body ?? '');
      expect(words, `${want.slug} has ${words} words`).toBeGreaterThanOrEqual(120);
      expect(words, `${want.slug} has ${words} words`).toBeLessThanOrEqual(900);
    }
    // Listed in group order, then by order.
    const rank = (g: string): number => ARTICLE_GROUPS.findIndex((x) => x.id === g);
    const sorted = [...ARTICLES].sort((a, b) => rank(a.group) - rank(b.group) || a.order - b.order);
    expect(ARTICLES.map((a) => a.slug)).toEqual(sorted.map((a) => a.slug));
  });

  it('group counts are 5, 4, 4, 5, 6, 7, 3, 6, 2', () => {
    expect(ARTICLE_GROUPS.map((g) => ARTICLES.filter((a) => a.group === g.id).length)).toEqual([5, 4, 4, 5, 6, 7, 3, 6, 2]);
  });

  it('every items id is an FD-81 checklist id', () => {
    const claimed = ARTICLES.flatMap((a) => a.items);
    for (const id of claimed) expect(CHECKLIST_ITEM_IDS as readonly string[], id).toContain(id);
    // Each id names at most one article, so articleForItem has one answer.
    expect(new Set(claimed).size).toBe(claimed.length);
    // The plan gives 21 checklist items an article; the other articles name none.
    expect(claimed).toHaveLength(21);
  });

  it('no raw HTML, no forbidden names, no real contact data', () => {
    // The patterns catch what they are for, and let the allowed through.
    expect(RAW_HTML.test('a <b>bold</b> word')).toBe(true);
    expect(RAW_HTML.test('<!-- note -->')).toBe(true);
    expect(RAW_HTML.test('2 < 3 and 5 > 4')).toBe(false);
    expect(PHONE.test('call 602 555 0100 now')).toBe(true);
    expect(PHONE.test('call (602) 555-0100')).toBe(true);
    expect(PHONE.test('call 602.555.0100')).toBe(true);
    expect(PHONE.test('up to 100,000 characters in 4096 bytes')).toBe(false);
    expect(realEmail('write to someone@practice.com')).toBe(true);
    expect(realEmail('write to help@example.com.')).toBe(true);
    expect(realEmail('write to help@example.com')).toBe(false);
    expect(forbiddenIn('Dr ASHTIANI and bright smile')).toEqual(['Bright Smile', 'Ashtiani']);

    expect(ARTICLES).toHaveLength(SEEDED_COUNT);
    for (const a of ARTICLES) {
      const raw = rawOf(a.slug);
      expect(RAW_HTML.test(raw), `${a.slug}: raw HTML`).toBe(false);
      expect(forbiddenIn(raw), `${a.slug}: forbidden name`).toEqual([]);
      expect(PHONE.test(raw), `${a.slug}: a phone number`).toBe(false);
      expect(realEmail(raw), `${a.slug}: an email other than @example.com`).toBe(false);
    }
  });

  it('links: app paths some role can open, or https', () => {
    const patterns = [...ADMIN_ROUTES, ...STAFF_ROUTES].map((r) => r.pattern);
    const slugs = new Set(ARTICLES.map((a) => a.slug));
    let seen = 0;
    for (const a of ARTICLES) {
      const links = linksOf(a.body);
      // Every `](` in the body is a link the renderer reads, so none is left as raw text.
      expect(links.length, `${a.slug}: a link the renderer would not read`).toBe(a.body.split('](').length - 1);
      for (const { text, href } of links) {
        seen += 1;
        const where = `${a.slug}: [${text}](${href})`;
        expect(text.trim(), where).not.toBe('');
        if (href.startsWith('/')) {
          const [path = '', ...rest] = href.split('#');
          const fragment = rest.join('#');
          // A query does not change which article a help link names, so it is cut off before the slug is read.
          const route = path.split('?')[0] ?? '';
          if (/^\/help\/[^/#?]+$/.test(route)) {
            expect(slugs.has(route.slice('/help/'.length)), `${where}: no such article`).toBe(true);
          } else {
            expect(linkTarget(href, patterns), `${where}: no role has this page`).toEqual({ kind: 'app', path: href });
          }
          // A section link names a section the screen has.
          if (fragment !== '') expect(ANCHORS[route] ?? [], where).toContain(fragment);
        } else {
          expect(linkTarget(href, patterns), `${where}: not https`).toEqual({ kind: 'web', url: href });
        }
      }
    }
    expect(seen, 'the articles link somewhere').toBeGreaterThan(SEEDED_COUNT);
  });

  it('total raw size ≤ 120 KB', () => {
    expect(FILES).toHaveLength(SEEDED_COUNT);
    const bytes = FILES.reduce((sum, f) => sum + readFileSync(join(FOLDER, f)).byteLength, 0);
    expect(bytes).toBeGreaterThan(0);
    expect(bytes, `${bytes} bytes`).toBeLessThanOrEqual(120 * 1024);
  });
});
