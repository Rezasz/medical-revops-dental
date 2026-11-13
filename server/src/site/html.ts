// The website's renderer (FD-67, decision D1), pure: HTML strings from typed sections, the practice profile and the
// theme. Every text goes through escapeText and every attribute through escapeAttr, even though the section schema
// already refuses < and >: the renderer never trusts its input. No inline script or style: the page's script is
// /assets/site/site.js, its colours /assets/site/theme.css, and the one script element with content is the JSON-LD
// data block, which jsonForScript keeps from closing. Links are internal paths, tel: and mailto: from the profile, and
// the directions link; anything else renders without an href.

import { createHash } from 'node:crypto';
import type { PageContent, PracticeProfile, SiteSection, SiteTheme } from '../contracts.js';
import { readablePhone } from '../lib/phone.js';
import type { Weekday } from '../lib/time.js';
import type { SitePageRow } from './store.js';
import { themeCss } from './theme.js';

/** The one outside link a page may carry: a map search for the practice's address. */
export const DIRECTIONS_PREFIX = 'https://www.google.com/maps/search/?api=1&query=';
export const FICTIONAL_LINE = "Demo practice with fictional data. Please don't enter real personal or health details.";

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Text between tags: & < > " ' become entities. */
export function escapeText(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ENTITIES[c] as string);
}

/** A double-quoted attribute value: the same five, so neither kind of quote can end it. */
export function escapeAttr(s: string): string {
  return s.replace(/["'&<>]/g, (c) => ENTITIES[c] as string);
}

/** JSON for a <script> data block: < > & and the two line separators as \u escapes, so the text can never close it. */
export function jsonForScript(v: unknown): string {
  return JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// ───────────── links ─────────────

const INTERNAL_PATH = /^\/(?:[a-z0-9_-]+(?:\/[a-z0-9_-]+)*)?$/;
const TEL = /^tel:\+[1-9]\d{6,14}$/;
const MAILTO = /^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const DIRECTIONS_QUERY = /^[A-Za-z0-9%._~-]+$/;

/** The href if it is one a page may carry, else null: the link then renders without one. */
export function safeHref(href: string): string | null {
  if (INTERNAL_PATH.test(href) || TEL.test(href) || MAILTO.test(href)) return href;
  if (href.startsWith(DIRECTIONS_PREFIX) && DIRECTIONS_QUERY.test(href.slice(DIRECTIONS_PREFIX.length))) return href;
  return null;
}

/** An anchor: the href checked and escaped, the label escaped; `attrs` are the caller's own fixed attributes. */
function link(href: string, label: string, attrs = ''): string {
  const safe = safeHref(href);
  const h = safe === null ? '' : ` href="${escapeAttr(safe)}"`;
  return `<a${h}${attrs}>${escapeText(label)}</a>`;
}

/** encodeURIComponent leaves ! ' ( ) * as they are, which DIRECTIONS_QUERY refuses: they are encoded too (FD-67's m4). */
export function directionsHref(p: PracticeProfile): string {
  const a = p.address;
  const query = encodeURIComponent(`${a.line1}, ${a.city}, ${a.state} ${a.zip}`).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${DIRECTIONS_PREFIX}${query}`;
}

// ───────────── text helpers ─────────────

/** Blank lines are paragraph breaks, single ones line breaks. */
function paras(text: string, cls = ''): string {
  const c = cls ? ` class="${cls}"` : '';
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p${c}>${p.split('\n').map(escapeText).join('<br>')}</p>`)
    .join('');
}

function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  const first = (w: string | undefined): string => (w ? (/\p{L}/u.exec(w)?.[0] ?? '') : '');
  const letters = words.length > 1 ? first(words[0]) + first(words.at(-1)) : first(words[0]);
  return letters.toUpperCase();
}

const DAYS: readonly [Weekday, string, string][] = [
  ['mon', 'Mon', 'Monday'],
  ['tue', 'Tue', 'Tuesday'],
  ['wed', 'Wed', 'Wednesday'],
  ['thu', 'Thu', 'Thursday'],
  ['fri', 'Fri', 'Friday'],
  ['sat', 'Sat', 'Saturday'],
  ['sun', 'Sun', 'Sunday'],
];

function clock12(t: string): string {
  const [h, m] = t.split(':').map(Number) as [number, number];
  const suffix = h < 12 ? 'AM' : 'PM';
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** The week as rows: consecutive days with the same hours share one ("Mon–Fri", "7:30 AM – 4:30 PM"). */
export function hoursRows(p: PracticeProfile): { days: string; hours: string }[] {
  const rows: { from: string; to: string; hours: string }[] = [];
  for (const [key, short] of DAYS) {
    const h = p.hours[key];
    const hours = h ? `${clock12(h.open)} – ${clock12(h.close)}` : 'Closed';
    const last = rows.at(-1);
    if (last && last.hours === hours) last.to = short;
    else rows.push({ from: short, to: short, hours });
  }
  return rows.map((r) => ({ days: r.from === r.to ? r.from : `${r.from}–${r.to}`, hours: r.hours }));
}

function hoursTable(p: PracticeProfile): string {
  const rows = hoursRows(p)
    .map((r) => `<tr><th scope="row">${escapeText(r.days)}</th><td>${escapeText(r.hours)}</td></tr>`)
    .join('');
  return `<table class="hours"><caption class="visually-hidden">Opening hours</caption><tbody>${rows}</tbody></table>`;
}

function addressBlock(p: PracticeProfile): string {
  const a = p.address;
  return `<address>${escapeText(a.line1)}<br>${escapeText(a.city)}, ${escapeText(a.state)} ${escapeText(a.zip)}</address>`;
}

// ───────────── sections ─────────────

export interface SectionContext {
  profile: PracticeProfile;
  mode: 'live' | 'preview';
  /** DATA_MODE=fictional: a review quote is labelled as an example (D19) */
  fictional?: boolean;
}

/** A section's button: book goes to FD-69's /book, call to the practice's phone, chat opens the widget (live only). */
function actionButton(action: 'book' | 'chat' | 'call', label: string, ctx: SectionContext, cls: string): string {
  if (action === 'book') return link('/book', label, ` class="btn ${cls}"`);
  if (action === 'call') return link(`tel:${ctx.profile.phone}`, label, ` class="btn ${cls}"`);
  // The widget opens over the page (site.js); without script /widget is a page of its own. The preview has no widget.
  return ctx.mode === 'live' ? link('/widget', label, ` class="btn ${cls}" data-chat`) : `<a class="btn ${cls}">${escapeText(label)}</a>`;
}

const sectionOpen = (s: SiteSection, extra = ''): string => `<section class="s s-${s.kind}${extra}" id="${escapeAttr(s.id)}"><div class="wrap">`;
const SECTION_CLOSE = '</div></section>';

export function renderSection(s: SiteSection, ctx: SectionContext): string {
  switch (s.kind) {
    case 'hero':
      return (
        `${sectionOpen(s)}<div class="hero-grid"><div class="hero-copy"><h1>${escapeText(s.headline)}</h1>${paras(s.text)}` +
        `<div class="actions">${actionButton(s.button_action, s.button_label, ctx, 'btn-primary')}</div></div>` +
        `<img class="hero-art" src="/assets/site/art/${escapeAttr(s.art)}.svg" alt="" width="520" height="390"></div>${SECTION_CLOSE}`
      );
    case 'services':
      return (
        `${sectionOpen(s)}<h2>${escapeText(s.title)}</h2><ul class="cards">` +
        s.items.map((i) => `<li class="card"><h3>${escapeText(i.name)}</h3>${paras(i.text)}</li>`).join('') +
        `</ul>${SECTION_CLOSE}`
      );
    case 'insurance':
      return (
        `${sectionOpen(s)}<h2>${escapeText(s.title)}</h2>${paras(s.text)}` +
        (s.carriers.length > 0 ? `<ul class="chips">${s.carriers.map((c) => `<li class="chip">${escapeText(c)}</li>`).join('')}</ul>` : '') +
        (s.ask_in_chat ? `<div class="actions">${actionButton('chat', 'Ask about your plan', ctx, 'btn-ghost')}</div>` : '') +
        SECTION_CLOSE
      );
    case 'reviews_quote':
      return (
        `${sectionOpen(s)}<figure class="quote">${ctx.fictional === true ? '<p class="quote-label">Example review</p>' : ''}<blockquote>${paras(s.quote)}</blockquote>` +
        `<figcaption>${escapeText(s.attribution)}</figcaption><p class="rating">${escapeText(s.rating_line)}</p></figure>${SECTION_CLOSE}`
      );
    case 'booking_band':
      return (
        `${sectionOpen(s)}<div class="band"><div><h2>${escapeText(s.title)}</h2>${paras(s.text)}</div>` +
        `<div>${actionButton('book', s.button_label, ctx, 'btn-accent')}</div></div>${SECTION_CLOSE}`
      );
    case 'faq':
      return (
        `${sectionOpen(s)}<h2>${escapeText(s.title)}</h2><div class="faq">` +
        s.items.map((i) => `<details><summary>${escapeText(i.q)}</summary><div>${paras(i.a)}</div></details>`).join('') +
        `</div>${SECTION_CLOSE}`
      );
    case 'team':
      return (
        `${sectionOpen(s)}<h2>${escapeText(s.title)}</h2><ul class="team">` +
        s.members
          .map(
            (m, i) =>
              `<li class="member"><span class="avatar avatar-${i % 3}" aria-hidden="true">${escapeText(initials(m.name))}</span>` +
              `<h3>${escapeText(m.name)}</h3><p class="role">${escapeText(m.role)}</p>${paras(m.bio, 'bio')}</li>`,
          )
          .join('') +
        `</ul>${SECTION_CLOSE}`
      );
    case 'contact': {
      const p = ctx.profile;
      const lines = [
        `<li>${link(`tel:${p.phone}`, `Call ${readablePhone(p.phone)}`)}</li>`,
        `<li>${link(`mailto:${p.email}`, p.email)}</li>`,
        ...(s.show_directions ? [`<li>${link(directionsHref(p), 'Get directions', ' rel="noopener noreferrer"')}</li>`] : []),
      ];
      return (
        `${sectionOpen(s)}<div class="contact-grid"><div><h2>${escapeText(s.title)}</h2>${paras(s.text)}${addressBlock(p)}` +
        `<ul class="contact-list">${lines.join('')}</ul></div>` +
        (s.show_hours ? `<div><h3>Opening hours</h3>${hoursTable(p)}</div>` : '') +
        `</div>${SECTION_CLOSE}`
      );
    }
    case 'form':
      return (
        `${sectionOpen(s)}<div class="form-band"><h2>${escapeText(s.title)}</h2>${paras(s.text)}` +
        `<div class="actions">${link(`/forms/${s.form_key}`, s.button_label, ' class="btn btn-primary"')}</div></div>${SECTION_CLOSE}`
      );
  }
}

// ───────────── the page ─────────────

export interface PageInput {
  page: SitePageRow;
  content: PageContent;
  nav: { label: string; path: string }[];
  profile: PracticeProfile;
  theme: SiteTheme;
  assetsVersion: string;
  mode: 'live' | 'preview';
  fictional: boolean;
  /** the site's own origin, for the canonical URL, Open Graph and JSON-LD */
  origin: string;
}

const short = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);

/** The theme stylesheet's cache key: a hash of the CSS it serves. */
export function themeVersion(t: SiteTheme): string {
  return short(themeCss(t));
}

/** schema.org's Dentist, from the profile. */
function jsonLd(p: PracticeProfile, origin: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Dentist',
    name: p.name,
    url: `${origin}/`,
    telephone: p.phone,
    email: p.email,
    address: { '@type': 'PostalAddress', streetAddress: p.address.line1, addressLocality: p.address.city, addressRegion: p.address.state, postalCode: p.address.zip, addressCountry: 'US' },
    openingHoursSpecification: DAYS.flatMap(([key, , long]) => {
      const h = p.hours[key];
      return h ? [{ '@type': 'OpeningHoursSpecification', dayOfWeek: long, opens: h.open, closes: h.close }] : [];
    }),
  };
}

interface Frame {
  title: string;
  description: string | null;
  canonical: string | null;
  profile: PracticeProfile;
  theme: SiteTheme;
  assetsVersion: string;
  mode: 'live' | 'preview';
  fictional: boolean;
  origin: string;
  nav: { label: string; path: string }[];
  current: string | null;
  /** the page's key for site.js's view beacon; the 404 page has none, so it counts no view (FD-67's m2) */
  pageKey: string | null;
  main: string;
  /** a page's own script and stylesheet beside the site's (FD-69's /book and /forms/*) */
  script?: string;
  style?: string;
}

function head(f: Frame): string {
  const meta = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeText(f.title)}</title>`,
    ...(f.description !== null ? [`<meta name="description" content="${escapeAttr(f.description)}">`] : []),
    ...(f.fictional ? ['<meta name="robots" content="noindex, nofollow">'] : []),
    ...(f.canonical !== null
      ? [
          `<link rel="canonical" href="${escapeAttr(f.canonical)}">`,
          '<meta property="og:type" content="website">',
          `<meta property="og:title" content="${escapeAttr(f.title)}">`,
          ...(f.description !== null ? [`<meta property="og:description" content="${escapeAttr(f.description)}">`] : []),
          `<meta property="og:url" content="${escapeAttr(f.canonical)}">`,
          `<meta property="og:site_name" content="${escapeAttr(f.profile.name)}">`,
        ]
      : []),
    `<link rel="stylesheet" href="/assets/site/site.css?v=${escapeAttr(f.assetsVersion)}">`,
    `<link rel="stylesheet" href="/assets/site/theme.css?v=${escapeAttr(themeVersion(f.theme))}">`,
    ...(f.style !== undefined ? [`<link rel="stylesheet" href="${escapeAttr(f.style)}?v=${escapeAttr(f.assetsVersion)}">`] : []),
    `<script type="application/ld+json">${jsonForScript(jsonLd(f.profile, f.origin))}</script>`,
    ...(f.mode === 'live' ? [`<script src="/assets/site/site.js?v=${escapeAttr(f.assetsVersion)}" defer></script>`] : []),
    ...(f.script !== undefined ? [`<script src="${escapeAttr(f.script)}?v=${escapeAttr(f.assetsVersion)}" defer></script>`] : []),
  ];
  return `<head>${meta.join('')}</head>`;
}

function header(f: Frame): string {
  const p = f.profile;
  const mark = f.theme.mark === 'none' ? '' : `<img class="mark" src="/assets/site/mark/${escapeAttr(f.theme.mark)}.svg" alt="" width="34" height="34">`;
  const items = f.nav
    .map((n) => `<li>${link(n.path, n.label, n.path === f.current ? ' aria-current="page"' : '')}</li>`)
    .join('');
  return (
    `<header class="site-header"><div class="wrap"><a class="brand" href="/">${mark}<span>${escapeText(p.name)}</span></a>` +
    `<nav class="site-nav" aria-label="Main"><ul>${items}</ul></nav>${link(`tel:${p.phone}`, `Call ${readablePhone(p.phone)}`, ' class="btn btn-call"')}</div></header>`
  );
}

function footer(f: Frame): string {
  const p = f.profile;
  const rows = hoursRows(p)
    .map((r) => `<li>${escapeText(r.days)}: ${escapeText(r.hours)}</li>`)
    .join('');
  return (
    `<footer class="site-footer"><div class="wrap"><div class="footer-grid">` +
    `<div><h2>${escapeText(p.name)}</h2>${addressBlock(p)}</div>` +
    `<div><h2>Contact</h2><ul class="contact-list"><li>${link(`tel:${p.phone}`, readablePhone(p.phone))}</li><li>${link(`mailto:${p.email}`, p.email)}</li></ul></div>` +
    `<div><h2>Hours</h2><ul class="contact-list">${rows}</ul></div></div>` +
    (f.fictional ? `<p class="demo-line">${escapeText(FICTIONAL_LINE)}</p>` : '') +
    `</div></footer>`
  );
}

function frame(f: Frame): string {
  const bubble = f.mode === 'live' ? link('/widget', 'Chat with us', ' class="chat-bubble" data-chat') : '';
  return (
    `<!doctype html><html lang="en">${head(f)}<body class="site"${f.pageKey === null ? '' : ` data-page="${escapeAttr(f.pageKey)}"`} data-mode="${f.mode}">` +
    `<a class="skip" href="#main">Skip to content</a>${header(f)}<main id="main">${f.main}</main>${footer(f)}${bubble}</body></html>`
  );
}

/** A whole page: head, header and nav, its sections, the footer and, live, the chat bubble. */
export function renderPage(p: PageInput): string {
  const main = p.content.sections.map((s) => renderSection(s, { profile: p.profile, mode: p.mode, fictional: p.fictional })).join('');
  return frame({
      title: p.content.seo.title,
      description: p.content.seo.description,
      canonical: `${p.origin}${p.page.path}`,
      profile: p.profile,
      theme: p.theme,
      assetsVersion: p.assetsVersion,
      mode: p.mode,
      fictional: p.fictional,
      origin: p.origin,
      nav: p.nav,
      current: p.page.path,
    pageKey: p.page.key,
    main,
  });
}

/** The site's own 404 page: the frame with a short message and a way home, never the staff app. */
export function renderNotFoundPage(p: Omit<PageInput, 'page' | 'content' | 'mode'>): string {
  return frame({
    title: `Page not found · ${p.profile.name}`,
    description: null,
    canonical: null,
    profile: p.profile,
    theme: p.theme,
    assetsVersion: p.assetsVersion,
    mode: 'live',
    fictional: p.fictional,
    origin: p.origin,
    nav: p.nav,
    current: null,
    pageKey: null,
    main: `<section class="notfound"><div class="wrap"><h1>We couldn't find that page</h1><p>It may have moved.</p><div class="actions">${link('/', 'Go to the home page', ' class="btn btn-primary"')}</div></div></section>`,
  });
}

/**
 * FD-69's /book and /forms/:key: the site's frame around a tool its own script fills, with no page key (no view
 * beacon). Embedded (`?embed=1`, framed by a listed site) it is the tool alone, and `data-host` names the one origin
 * its script may post its height to.
 */
export function renderToolPage(p: {
  title: string;
  heading: string;
  tool: 'book' | 'form';
  data: Record<string, string>;
  script: string;
  style: string;
  embedded: boolean;
  host: string | null;
  nav: { label: string; path: string }[];
  profile: PracticeProfile;
  theme: SiteTheme;
  assetsVersion: string;
  fictional: boolean;
  origin: string;
}): string {
  const attrs = Object.entries({ ...p.data, ...(p.host !== null ? { host: p.host } : {}) })
    .map(([k, v]) => ` data-${k}="${escapeAttr(v)}"`)
    .join('');
  const tool =
    `<section class="tool"><div class="wrap"><h1>${escapeText(p.heading)}</h1>` +
    (p.fictional ? `<p class="demo-line">${escapeText(FICTIONAL_LINE)}</p>` : '') +
    `<div class="tool-body" data-tool="${p.tool}"${attrs} aria-live="polite"><p class="tool-note">Loading…</p></div>` +
    `<noscript><p>This page needs JavaScript. Please call ${escapeText(readablePhone(p.profile.phone))}.</p></noscript></div></section>`;
  if (!p.embedded) {
    return frame({
      title: `${p.title} · ${p.profile.name}`,
      description: null,
      canonical: null,
      profile: p.profile,
      theme: p.theme,
      assetsVersion: p.assetsVersion,
      mode: 'live',
      fictional: p.fictional,
      origin: p.origin,
      nav: p.nav,
      current: null,
      pageKey: null,
      main: tool,
      script: p.script,
      style: p.style,
    });
  }
  const meta = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeText(p.title)} · ${escapeText(p.profile.name)}</title>`,
    '<meta name="robots" content="noindex, nofollow">',
    `<link rel="stylesheet" href="/assets/site/site.css?v=${escapeAttr(p.assetsVersion)}">`,
    `<link rel="stylesheet" href="/assets/site/theme.css?v=${escapeAttr(themeVersion(p.theme))}">`,
    `<link rel="stylesheet" href="${escapeAttr(p.style)}?v=${escapeAttr(p.assetsVersion)}">`,
    `<script src="${escapeAttr(p.script)}?v=${escapeAttr(p.assetsVersion)}" defer></script>`,
  ];
  return `<!doctype html><html lang="en"><head>${meta.join('')}</head><body class="site embedded"><main id="main">${tool}</main></body></html>`;
}

/** The chat widget's page (/widget): the panel's frame, filled by widget.js. */
export function renderWidgetPage(p: { pageKey: string; profile: PracticeProfile; theme: SiteTheme; assetsVersion: string; fictional: boolean }): string {
  const meta = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Chat · ${escapeText(p.profile.name)}</title>`,
    '<meta name="robots" content="noindex, nofollow">',
    `<link rel="stylesheet" href="/assets/site/site.css?v=${escapeAttr(p.assetsVersion)}">`,
    `<link rel="stylesheet" href="/assets/site/theme.css?v=${escapeAttr(themeVersion(p.theme))}">`,
    `<script src="/assets/site/widget.js?v=${escapeAttr(p.assetsVersion)}" defer></script>`,
  ];
  return (
    `<!doctype html><html lang="en"><head>${meta.join('')}</head>` +
    `<body class="widget" data-page="${escapeAttr(p.pageKey)}" data-fictional="${p.fictional ? '1' : '0'}">` +
    `<div class="w-head"><strong>${escapeText(p.profile.name)}</strong><button type="button" class="w-close" data-close aria-label="Close chat" hidden>×</button></div>` +
    `<div class="w-body" aria-live="polite"><div class="w-copy" data-copy></div>` +
    (p.fictional ? `<p class="w-demo">${escapeText(FICTIONAL_LINE)}</p>` : '') +
    `<ol class="w-log" data-log></ol><p class="w-typing" data-typing hidden>The assistant is typing…</p><p class="w-note" data-note hidden></p></div>` +
    `<form class="w-form" data-form><label class="visually-hidden" for="w-text">Your message</label>` +
    `<textarea id="w-text" name="text" maxlength="1000" rows="1" placeholder="Type your message" required></textarea>` +
    `<button type="submit">Send</button></form>` +
    `<noscript><p class="w-note">Chat needs JavaScript. Please call ${escapeText(readablePhone(p.profile.phone))}.</p></noscript></body></html>`
  );
}
