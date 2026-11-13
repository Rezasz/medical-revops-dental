import { describe, expect, it } from 'vitest';
import type { PageContent, PracticeProfile, SiteSection } from '../contracts.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { DIRECTIONS_PREFIX, escapeAttr, escapeText, jsonForScript, renderNotFoundPage, renderPage, renderSection } from './html.js';
import type { SitePageRow } from './store.js';
import { DEFAULT_SITE_THEME } from './theme.js';

// A payload that closes a tag, opens a script and breaks out of either kind of quoted attribute.
const P = `</p><script>alert("x'y")</script>&`;
const ESCAPED = '&lt;/p&gt;&lt;script&gt;alert(&quot;x&#39;y&quot;)&lt;/script&gt;&amp;';
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const ORIGIN = 'https://site.prima.example.test';

/** One section of each kind with every text field the payload; the schema would refuse them, the renderer must not trust that. */
function everyKind(p: string): SiteSection[] {
  return [
    { id: 's1', kind: 'hero', headline: p, text: p, button_label: p, button_action: 'book', art: 'smile' },
    { id: 's2', kind: 'services', title: p, items: [{ name: p, text: p }] },
    { id: 's3', kind: 'insurance', title: p, text: p, carriers: [p], ask_in_chat: true },
    { id: 's4', kind: 'reviews_quote', quote: p, attribution: p, rating_line: p },
    { id: 's5', kind: 'booking_band', title: p, text: p, button_label: p },
    { id: 's6', kind: 'faq', title: p, items: [{ q: p, a: p }] },
    { id: 's7', kind: 'team', title: p, members: [{ name: p, role: p, bio: p }] },
    { id: 's8', kind: 'contact', title: p, text: p, show_hours: true, show_directions: true },
    { id: 's9', kind: 'form', form_key: 'new_patient', title: p, text: p, button_label: p },
  ];
}
/** How many text fields each kind above carries. */
const FIELDS: Record<SiteSection['kind'], number> = { hero: 3, services: 3, insurance: 3, reviews_quote: 3, booking_band: 3, faq: 3, team: 4, contact: 2, form: 3 };

const profile = (over: Partial<PracticeProfile> = {}): PracticeProfile => ({ ...structuredClone(DEFAULT_PRACTICE_PROFILE), ...over });

function row(content: PageContent, over: Partial<SitePageRow> = {}): SitePageRow {
  return { id: 1, key: 'home', path: '/', nav_label: 'Home', position: 1, in_nav: true, draft: content, draft_version: 1, published: content, published_version: 1, archived: false, ...over };
}

function page(content: PageContent, o: { nav?: { label: string; path: string }[]; profile?: PracticeProfile; mode?: 'live' | 'preview'; fictional?: boolean } = {}): string {
  return renderPage({
    page: row(content),
    content,
    nav: o.nav ?? [{ label: 'Home', path: '/' }],
    profile: o.profile ?? profile(),
    theme: DEFAULT_SITE_THEME,
    assetsVersion: 'abc123',
    mode: o.mode ?? 'live',
    fictional: o.fictional ?? true,
    origin: ORIGIN,
  });
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;

describe('escaping', () => {
  it('every text and attribute is escaped', () => {
    expect(escapeText(P)).toBe(ESCAPED);
    expect(escapeAttr(P)).toBe(ESCAPED);
    expect(escapeAttr(`" onmouseover="x`)).toBe('&quot; onmouseover=&quot;x');
    expect(escapeAttr(`' onmouseover='x`)).toBe('&#39; onmouseover=&#39;x');

    for (const mode of ['live', 'preview'] as const) {
      for (const s of everyKind(P)) {
        const html = renderSection(s, { profile: profile(), mode });
        expect(html, `${s.kind} ${mode}`).not.toContain('<script');
        expect(html, `${s.kind} ${mode}`).not.toContain('alert("');
        expect(html, `${s.kind} ${mode}`).not.toContain("x'y");
        expect(count(html, ESCAPED), `${s.kind} ${mode}`).toBeGreaterThanOrEqual(FIELDS[s.kind]);
      }
    }

    // The whole page: the SEO pair (in the title, the description and Open Graph attributes), a nav label, and the
    // practice's own name and address (the profile allows any text there).
    const evil = profile({ name: P, address: { line1: P, city: P, state: 'AZ', zip: '85004' } });
    const html = page({ sections: everyKind(P), seo: { title: P, description: P } }, { nav: [{ label: P, path: '/' }], profile: evil });
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('alert("');
    // Outside the JSON-LD block (jsonForScript's own test): the JSON keeps the apostrophe, which cannot end a data block.
    expect(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '')).not.toContain("x'y");
    // Every script tag is the JSON-LD data block or the page's own script from 'self'.
    for (const tag of html.match(/<script\b[^>]*>/g) ?? []) expect(tag).toMatch(/^<script (type="application\/ld\+json"|src="\/assets\/site\/site\.js\?v=abc123" defer)>$/);
    expect(html).toContain(`<title>${ESCAPED}</title>`);
    expect(html).toContain(`<meta name="description" content="${ESCAPED}">`);
    expect(html).toContain(`<meta property="og:title" content="${ESCAPED}">`);
    // No inline style or handler anywhere.
    expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i);
  });

  it('jsonForScript cannot close the script', () => {
    const value = { a: '</script><script>alert(1)</script>', b: `${LS}${PS}`, c: '<!-- -->', d: 'x & y > z' };
    const out = jsonForScript(value);
    expect(out).not.toMatch(/[<>&]/);
    expect(out).not.toContain(LS);
    expect(out).not.toContain(PS);
    expect(JSON.parse(out)).toEqual(value);

    // In the page: the JSON-LD block holds the practice's name and still ends where it should.
    const html = page({ sections: everyKind('Plain'), seo: { title: 'Home', description: 'Welcome' } }, { profile: profile({ name: `Atlantic</script><script>alert(1)</script>${LS}` }) });
    const block = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    expect(block).not.toMatch(/[<>]/);
    expect(JSON.parse(block)).toMatchObject({ '@type': 'Dentist', name: `Atlantic</script><script>alert(1)</script>${LS}`, url: `${ORIGIN}/` });
    expect(count(html, '</script>')).toBe(count(html, '<script'));
  });
});

describe('links', () => {
  it('only internal, tel, mailto and the directions link appear as hrefs', () => {
    const p = profile();
    const sections: SiteSection[] = [
      { id: 's1', kind: 'hero', headline: 'Hi', text: 'Hello', button_label: 'Call', button_action: 'call', art: 'sunrise' },
      { id: 's2', kind: 'hero', headline: 'Hi', text: 'Hello', button_label: 'Chat', button_action: 'chat', art: 'chair' },
      ...everyKind('Plain'),
    ];
    const nav = [
      { label: 'Home', path: '/' },
      { label: 'Team', path: '/team' },
      { label: 'Evil 1', path: 'javascript:alert(1)' },
      { label: 'Evil 2', path: '//evil.example/x' },
      { label: 'Evil 3', path: 'https://evil.example/' },
      { label: 'Evil 4', path: ' javascript:alert(1)' },
      { label: 'Evil 5', path: '/\\evil.example' },
      { label: 'Evil 6', path: 'data:text/html,hi' },
    ];
    const allowed = [
      /^#main$/,
      /^\/$/,
      /^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/,
      /^\/(book|widget)$/,
      /^\/forms\/[a-z0-9_-]+$/,
      /^tel:\+1\d{10}$/,
      /^mailto:[a-z0-9.]+@example\.com$/,
      new RegExp(`^${DIRECTIONS_PREFIX.replaceAll('?', '\\?').replaceAll('&', '&amp;')}[A-Za-z0-9%._~-]+$`),
      /^\/assets\/site\/[a-z0-9./_-]+\?v=[a-z0-9]+$/,
      new RegExp(`^${ORIGIN}/$`),
    ];
    for (const mode of ['live', 'preview'] as const) {
      // A broken profile would not save (profile.ts), but the renderer checks its own links anyway.
      for (const prof of [p, profile({ phone: 'javascript:alert(1)', email: 'x" onmouseover="y@example.com' })]) {
        const html = page({ sections, seo: { title: 'Home', description: 'Welcome' } }, { nav, profile: prof, mode });
        const hrefs = [...html.matchAll(/\shref="([^"]*)"/g)].map((m) => m[1] as string);
        expect(hrefs.length, mode).toBeGreaterThan(8);
        for (const h of hrefs) expect(allowed.some((r) => r.test(h)), `${mode} href ${h}`).toBe(true);
        // The nav's bad paths leave no trace; a broken profile's text still shows as text, never as a link.
        if (prof === p) expect(html).not.toMatch(/javascript:|evil\.example|data:text/);
        else expect(html).not.toMatch(/href="javascript:|onmouseover="/);
        for (const src of [...html.matchAll(/\ssrc="([^"]*)"/g)].map((m) => m[1] as string)) expect(src).toMatch(/^\/assets\/site\//);
      }
      const html = page({ sections, seo: { title: 'Home', description: 'Welcome' } }, { nav, mode });
      expect(html).toContain(`href="tel:${p.phone}"`);
      expect(html).toContain(`href="mailto:${p.email}"`);
      expect(html).toMatch(/<a href="https:\/\/www\.google\.com\/maps\/search\/\?api=1&amp;query=100%20N%20Example%20Ave%2C%20Phoenix%2C%20AZ%2085004" rel="noopener noreferrer">/);
      expect(html).toContain('href="/forms/new_patient"');
      expect(html).toContain('href="/team"');
    }
  });
});

// FD-67's review, m2 and m4 (FD-69 Part 2).
describe("the 404 page and the directions link", () => {
  it('the 404 page carries no page key, so it counts no view', () => {
    const html = renderNotFoundPage({ nav: [{ label: 'Home', path: '/' }], profile: profile(), theme: DEFAULT_SITE_THEME, assetsVersion: 'abc123', fictional: true, origin: ORIGIN });
    // site.js sends a view beacon only for a page key; the 404 page names none, though its chat bubble still opens.
    expect(html).toMatch(/<body class="site"[^>]*>/);
    expect(html).not.toMatch(/data-page=/);
    expect(html).toContain('class="chat-bubble" data-chat');
  });

  it('an address with an apostrophe and brackets keeps its directions link', () => {
    const address = { line1: "1 O'Brien Plaza (Suite 2)!*", city: 'Phoenix', state: 'AZ', zip: '85004' };
    const html = renderSection({ id: 'c', kind: 'contact', title: 'Visit', text: 'Come by', show_hours: false, show_directions: true }, { profile: profile({ address }), mode: 'live' });
    const href = /<a href="([^"]*)" rel="noopener noreferrer">Get directions<\/a>/.exec(html)?.[1];
    expect(href, 'Get directions has its link').toBeDefined();
    const query = (href as string).replaceAll('&amp;', '&').slice(DIRECTIONS_PREFIX.length);
    expect(query).toMatch(/^[A-Za-z0-9%._~-]+$/);
    expect(decodeURIComponent(query)).toBe("1 O'Brien Plaza (Suite 2)!*, Phoenix, AZ 85004");
  });
});
