// The website's section schemas (FD-67), pure. A page is typed sections and its SEO pair, never HTML or Markdown: every
// field is plain text, trimmed, and refuses < and > outright, so the renderer's escaping is a second wall rather than
// the only one. One-line fields (headings, labels, names) take no line break; longer texts keep blank lines as
// paragraph breaks. Strict objects: an unknown field or kind is refused, not dropped.

import { z } from 'zod';
import type { PageContent, SiteSection } from '../contracts.js';

// C0 controls other than tab and newline, DEL, and the line and paragraph separators.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/;

/** Plain text, trimmed, 1–max characters; no angle bracket or control character; one line unless `multiline`. */
function plain(max: number, o: { multiline?: boolean } = {}) {
  return z
    .string()
    .transform((s) => s.replace(/\r\n?/g, '\n').trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .refine((s) => !/[<>]/.test(s), 'must not hold < or >')
        .refine((s) => !CONTROL.test(s), 'must not hold control characters')
        .refine((s) => o.multiline === true || !s.includes('\n'), 'must be one line'),
    );
}

const TITLE = 60;
const id = z.string().regex(/^s\d{1,3}$/);
const art = z.enum(['smile', 'chair', 'sunrise', 'tooth']);
const action = z.enum(['book', 'chat', 'call']);
/** FD-69's form key: what goes into /forms/<key>. */
const formKey = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/);

const SectionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ id, kind: z.literal('hero'), headline: plain(80), text: plain(240, { multiline: true }), button_label: plain(24), button_action: action, art }),
  z.strictObject({
    id,
    kind: z.literal('services'),
    title: plain(TITLE),
    items: z.array(z.strictObject({ name: plain(40), text: plain(140, { multiline: true }) })).min(1).max(8),
  }),
  z.strictObject({
    id,
    kind: z.literal('insurance'),
    title: plain(TITLE),
    text: plain(240, { multiline: true }),
    carriers: z.array(plain(40)).max(20),
    ask_in_chat: z.boolean(),
  }),
  z.strictObject({ id, kind: z.literal('reviews_quote'), quote: plain(280, { multiline: true }), attribution: plain(60), rating_line: plain(60) }),
  z.strictObject({ id, kind: z.literal('booking_band'), title: plain(TITLE), text: plain(160, { multiline: true }), button_label: plain(24) }),
  z.strictObject({
    id,
    kind: z.literal('faq'),
    title: plain(TITLE),
    items: z.array(z.strictObject({ q: plain(120), a: plain(600, { multiline: true }) })).min(1).max(12),
  }),
  z.strictObject({
    id,
    kind: z.literal('team'),
    title: plain(TITLE),
    members: z.array(z.strictObject({ name: plain(60), role: plain(60), bio: plain(240, { multiline: true }) })).min(1).max(12),
  }),
  z.strictObject({
    id,
    kind: z.literal('contact'),
    title: plain(TITLE),
    text: plain(240, { multiline: true }),
    show_hours: z.boolean(),
    show_directions: z.boolean(),
  }),
  z.strictObject({ id, kind: z.literal('form'), form_key: formKey, title: plain(TITLE), text: plain(240, { multiline: true }), button_label: plain(24) }),
]);

export const PageContentSchema: z.ZodType<PageContent> = z.strictObject({
  sections: z
    .array(SectionSchema)
    .min(1)
    .max(12)
    .refine((s) => new Set(s.map((x) => x.id)).size === s.length, 'section ids must differ'),
  seo: z.strictObject({ title: plain(60), description: plain(155) }),
}) as unknown as z.ZodType<PageContent>;

/** The section's own heading, for the knowledge text and the staff list. */
function headingOf(s: SiteSection): string {
  switch (s.kind) {
    case 'hero':
      return s.headline;
    case 'reviews_quote':
      return s.attribution;
    default:
      return s.title;
  }
}

/** The section's body lines, as plain text. */
function bodyOf(s: SiteSection): string[] {
  switch (s.kind) {
    case 'hero':
      return [s.text];
    case 'services':
      return s.items.map((i) => `${i.name}: ${i.text}`);
    case 'insurance':
      return [s.text, ...(s.carriers.length > 0 ? [`Plans we work with: ${s.carriers.join(', ')}.`] : [])];
    case 'reviews_quote':
      return [`"${s.quote}"`, s.rating_line];
    case 'booking_band':
      return [s.text];
    case 'faq':
      return s.items.flatMap((i) => [`Q: ${i.q}`, `A: ${i.a}`]);
    case 'team':
      return s.members.map((m) => `${m.name}, ${m.role}. ${m.bio}`);
    case 'contact':
      return [s.text];
    case 'form':
      return [s.text];
  }
}

/** The page as Markdown-headed text for FD-39's chunker: the SEO title as `#`, each section as `##`. */
export function plainText(c: PageContent): string {
  const parts = [`# ${c.seo.title}`, c.seo.description];
  for (const s of c.sections) parts.push(`## ${headingOf(s)}`, bodyOf(s).join('\n\n'));
  return `${parts.join('\n\n')}\n`;
}
