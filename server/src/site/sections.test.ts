import { describe, expect, it } from 'vitest';
import type { PageContent, SiteSection } from '../contracts.js';
import { PageContentSchema, plainText } from './sections.js';

const hero: SiteSection = { id: 's1', kind: 'hero', headline: 'Gentle care', text: 'We see families.', button_label: 'Book a visit', button_action: 'book', art: 'smile' };
const page = (sections: unknown[], seo: unknown = { title: 'Home', description: 'A dental practice.' }): unknown => ({ sections, seo });

// One section of each kind, every field filled, as the seed writes them.
const EVERY_KIND: SiteSection[] = [
  hero,
  { id: 's2', kind: 'services', title: 'Services', items: [{ name: 'Cleanings', text: 'Twice a year.' }] },
  { id: 's3', kind: 'insurance', title: 'Insurance', text: 'We file claims.', carriers: ['Example Dental Plan'], ask_in_chat: true },
  { id: 's4', kind: 'reviews_quote', quote: 'Kind and quick.', attribution: 'Tamsin, a patient', rating_line: 'Five stars' },
  { id: 's5', kind: 'booking_band', title: 'Ready?', text: 'Pick a time online.', button_label: 'Book' },
  { id: 's6', kind: 'faq', title: 'Questions', items: [{ q: 'Do you see children?', a: 'Yes.\n\nFrom age three.' }] },
  { id: 's7', kind: 'team', title: 'Team', members: [{ name: 'Orla Penhale', role: 'Hygienist', bio: 'Cleans teeth.' }] },
  { id: 's8', kind: 'contact', title: 'Visit us', text: 'Parking at the back.', show_hours: true, show_directions: true },
  { id: 's9', kind: 'form', form_key: 'new_patient', title: 'New patient form', text: 'Fill it in before you come.', button_label: 'Open the form' },
];

/** Every string field path of a section, so each one is tried with each bad value. */
function stringPaths(v: unknown, at: (string | number)[] = []): (string | number)[][] {
  if (typeof v === 'string') return [at];
  if (Array.isArray(v)) return v.flatMap((x, i) => stringPaths(x, [...at, i]));
  if (v !== null && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => stringPaths(x, [...at, k]));
  return [];
}
function setAt(v: unknown, path: (string | number)[], value: string): unknown {
  const copy = structuredClone(v) as Record<string | number, unknown>;
  let cur = copy;
  for (const k of path.slice(0, -1)) cur = cur[k] as Record<string | number, unknown>;
  cur[path.at(-1) as string | number] = value;
  return copy;
}

describe('the section schema', () => {
  it('fields refuse angle brackets, over-long text and unknown kinds', () => {
    const ok = PageContentSchema.safeParse(page(EVERY_KIND));
    expect(ok.success, JSON.stringify(ok.error?.issues)).toBe(true);

    // Every string field of every kind, the SEO pair included, refuses < and > anywhere and text past any limit.
    const whole = page(EVERY_KIND) as Record<string, unknown>;
    const paths = stringPaths(whole).filter((p) => !(p[2] === 'kind' || p[2] === 'id' || p[2] === 'button_action' || p[2] === 'art' || p[2] === 'form_key'));
    expect(paths.length).toBeGreaterThan(25);
    for (const p of paths) {
      for (const bad of ['<script>alert(1)</script>', 'a > b', '<b', 'x'.repeat(601)]) {
        expect.soft(PageContentSchema.safeParse(setAt(whole, p, bad)).success, `${p.join('.')} = ${bad.slice(0, 20)}`).toBe(false);
      }
    }
    // The limits, one past each.
    const over: [SiteSection, string, number][] = [
      [hero, 'headline', 81],
      [hero, 'text', 241],
      [hero, 'button_label', 25],
    ];
    for (const [s, field, n] of over) {
      expect(PageContentSchema.safeParse(page([{ ...s, [field]: 'a'.repeat(n) }])).success, field).toBe(false);
      expect(PageContentSchema.safeParse(page([{ ...s, [field]: 'a'.repeat(n - 1) }])).success, field).toBe(true);
    }
    expect(PageContentSchema.safeParse(page([hero], { title: 'a'.repeat(61), description: 'x' })).success).toBe(false);
    expect(PageContentSchema.safeParse(page([hero], { title: 'x', description: 'a'.repeat(156) })).success).toBe(false);

    // Unknown kinds and unknown fields, counts out of range, bad enums and keys, duplicate ids.
    expect(PageContentSchema.safeParse(page([{ id: 's1', kind: 'html', html: '<p>hi</p>' }])).success).toBe(false);
    expect(PageContentSchema.safeParse(page([{ ...hero, html: 'x' }])).success).toBe(false);
    expect(PageContentSchema.safeParse({ ...(page([hero]) as object), script: 'x' }).success).toBe(false);
    expect(PageContentSchema.safeParse(page([])).success).toBe(false);
    expect(PageContentSchema.safeParse(page(Array.from({ length: 13 }, (_, i) => ({ ...hero, id: `s${i + 1}` })))).success).toBe(false);
    expect(PageContentSchema.safeParse(page([{ ...hero, button_action: 'javascript' }])).success).toBe(false);
    expect(PageContentSchema.safeParse(page([{ ...hero, art: '../../etc' }])).success).toBe(false);
    expect(PageContentSchema.safeParse(page([{ ...EVERY_KIND[8], form_key: 'a b"' }])).success).toBe(false);
    expect(PageContentSchema.safeParse(page([hero, { ...hero }])).success).toBe(false);
    expect(PageContentSchema.safeParse(page([{ ...hero, id: 'x"><' }])).success).toBe(false);
    expect(PageContentSchema.safeParse(page([{ ...EVERY_KIND[1], items: [] }])).success).toBe(false);
    // A one-line field takes no line break; a text keeps its blank lines as paragraph breaks.
    expect(PageContentSchema.safeParse(page([{ ...hero, headline: 'One\ntwo' }])).success).toBe(false);
    const trimmed = PageContentSchema.parse(page([{ ...hero, headline: '  Gentle care  ', text: 'One.\n\nTwo.' }]));
    expect(trimmed.sections[0]).toMatchObject({ headline: 'Gentle care', text: 'One.\n\nTwo.' });
  });

  it('plainText gives each section a Markdown heading for the knowledge chunker', () => {
    const c = PageContentSchema.parse(page(EVERY_KIND, { title: 'Home', description: 'A dental practice.' })) as PageContent;
    const text = plainText(c);
    expect(text.startsWith('# Home\n\nA dental practice.')).toBe(true);
    for (const heading of ['## Gentle care', '## Services', '## Insurance', '## Questions', '## Team', '## Visit us']) expect(text).toContain(heading);
    expect(text).toContain('Do you see children?');
    expect(text).toContain('Example Dental Plan');
    expect(text).not.toMatch(/[<>]/);
  });
});
