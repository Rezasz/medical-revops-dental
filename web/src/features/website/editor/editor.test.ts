import type { FieldIssue, PageContent, PageDetail, SectionKind, SiteSection } from '@contracts';
import { SECTION_KINDS } from '@contracts';
import { describe, expect, it } from 'vitest';
// The server's schema is the oracle for every limit and shape the editor draws.
import { PageContentSchema } from '../../../../../server/src/site/sections';
import { themeCss } from '../../../../../server/src/site/theme';
import {
  addableKinds,
  blankSection,
  contrastRatio,
  counter,
  editorStatus,
  fieldProblems,
  hasChanges,
  initSession,
  issueText,
  issuesAt,
  newestFirst,
  nextSectionId,
  reduceContent,
  reduceSession,
  rewriteFailure,
  searchResult,
  SECTION_FIELDS,
  slugOf,
  STALE_NOTICE,
  textOnColour,
  type EditorAction,
  type FieldDef,
  type Session,
} from './editor';

const hero = (id: string): Extract<SiteSection, { kind: 'hero' }> => ({ id, kind: 'hero', headline: 'Hello', text: 'We are here.', button_label: 'Book', button_action: 'book', art: 'smile' });
const page = (...ids: string[]): PageContent => ({ sections: ids.map(hero), seo: { title: 'Title', description: 'Description' } });
const ids = (c: PageContent): string[] => c.sections.map((s) => s.id);

const SAMPLE_SERVICES = { name: 'Cleaning', text: 'A gentle cleaning.' };

describe('editor reducer', () => {
  it('add, remove and move keep ids unique and order right', () => {
    let c = page('s1', 's2', 's3');
    c = reduceContent(c, { type: 'section.remove', id: 's2' });
    expect(ids(c)).toEqual(['s1', 's3']);
    // The next id never collides with one in the page, and a removed middle id is not handed out again.
    c = reduceContent(c, { type: 'section.add', kind: 'faq' });
    expect(ids(c)).toEqual(['s1', 's3', 's4']);
    expect(c.sections[2]?.kind).toBe('faq');
    c = reduceContent(c, { type: 'section.move', id: 's4', dir: -1 });
    expect(ids(c)).toEqual(['s1', 's4', 's3']);
    c = reduceContent(c, { type: 'section.move', id: 's1', dir: -1 });
    expect(ids(c)).toEqual(['s1', 's4', 's3']);
    c = reduceContent(c, { type: 'section.move', id: 's3', dir: 1 });
    expect(ids(c)).toEqual(['s1', 's4', 's3']);
    c = reduceContent(c, { type: 'section.move', id: 's1', dir: 1 });
    expect(ids(c)).toEqual(['s4', 's1', 's3']);
    // Never the last section, never past twelve.
    expect(ids(reduceContent(page('s1'), { type: 'section.remove', id: 's1' }))).toEqual(['s1']);
    const full = page(...Array.from({ length: 12 }, (_, i) => `s${i + 1}`));
    expect(ids(reduceContent(full, { type: 'section.add', kind: 'contact' }))).toHaveLength(12);
    expect(new Set(ids(c)).size).toBe(ids(c).length);
    expect(nextSectionId(page('s1', 's7'))).toBe('s8');
    expect(nextSectionId({ sections: [], seo: page().seo })).toBe('s1');
  });

  it('sets a field by its path, edits lists within their caps and never touches the other sections', () => {
    const c: PageContent = { sections: [hero('s1'), { id: 's2', kind: 'services', title: 'Services', items: [SAMPLE_SERVICES] }], seo: { title: 'T', description: 'D' } };
    const a = reduceContent(c, { type: 'field.set', id: 's1', field: 'headline', value: 'New headline' });
    expect(a.sections[0]).toMatchObject({ headline: 'New headline', text: 'We are here.' });
    expect(a.sections[1]).toBe(c.sections[1]);
    const b = reduceContent(c, { type: 'field.set', id: 's2', field: 'items.0.text', value: 'Changed' });
    expect(b.sections[1]).toMatchObject({ items: [{ name: 'Cleaning', text: 'Changed' }] });
    expect(c.sections[1]).toMatchObject({ items: [SAMPLE_SERVICES] });
    let d = c;
    for (let i = 0; i < 12; i++) d = reduceContent(d, { type: 'list.add', id: 's2', list: 'items' });
    expect((d.sections[1] as { items: unknown[] }).items).toHaveLength(8);
    expect(PageContentSchema.safeParse(d).success).toBe(true);
    const e = reduceContent(d, { type: 'list.remove', id: 's2', list: 'items', index: 0 });
    expect((e.sections[1] as { items: unknown[] }).items).toHaveLength(7);
    let f = e;
    for (let i = 0; i < 10; i++) f = reduceContent(f, { type: 'list.remove', id: 's2', list: 'items', index: 0 });
    expect((f.sections[1] as { items: unknown[] }).items).toHaveLength(1);
    expect(reduceContent(c, { type: 'seo.set', field: 'title', value: 'Hi' }).seo).toEqual({ title: 'Hi', description: 'D' });
    expect(reduceContent(c, { type: 'reset', to: page('s9') })).toEqual(page('s9'));
  });

  it('adds carriers one at a time up to twenty, and an empty list is allowed', () => {
    const ins: SiteSection = { id: 's1', kind: 'insurance', title: 'Insurance', text: 'We take most plans.', carriers: [], ask_in_chat: true };
    let c: PageContent = { sections: [ins], seo: page().seo };
    for (let i = 0; i < 25; i++) c = reduceContent(c, { type: 'list.add', id: 's1', list: 'carriers' });
    expect((c.sections[0] as { carriers: string[] }).carriers).toHaveLength(20);
    expect(PageContentSchema.safeParse(c).success).toBe(true);
    for (let i = 0; i < 25; i++) c = reduceContent(c, { type: 'list.remove', id: 's1', list: 'carriers', index: 0 });
    expect((c.sections[0] as { carriers: string[] }).carriers).toHaveLength(0);
  });
});

describe('counter', () => {
  it('counter tones at 90 % and over', () => {
    expect(counter('', 60)).toEqual({ text: '0/60', tone: 'ok' });
    expect(counter('x'.repeat(53), 60)).toEqual({ text: '53/60', tone: 'ok' });
    expect(counter('x'.repeat(54), 60)).toEqual({ text: '54/60', tone: 'near' });
    expect(counter('x'.repeat(60), 60)).toEqual({ text: '60/60', tone: 'near' });
    expect(counter('x'.repeat(61), 60)).toEqual({ text: '61/60', tone: 'over' });
    expect(counter('x'.repeat(139), 155)).toEqual({ text: '139/155', tone: 'ok' });
    expect(counter('x'.repeat(140), 155)).toEqual({ text: '140/155', tone: 'near' });
    // The server trims before it counts, so the counter does too.
    expect(counter('  hello \n', 10)).toEqual({ text: '5/10', tone: 'ok' });
  });
});

describe('blankSection', () => {
  it("blankSection parses with FD-67's schema for every kind", () => {
    for (const kind of SECTION_KINDS) {
      const s = blankSection(kind, 's5');
      expect(s).toMatchObject({ id: 's5', kind });
      const parsed = PageContentSchema.safeParse({ sections: [s], seo: { title: 'T', description: 'D' } });
      expect(parsed.success, kind).toBe(true);
    }
  });

  it('every kind but form can be added; none when the page is full', () => {
    const kinds = addableKinds(page('s1'));
    expect([...kinds].sort()).toEqual(SECTION_KINDS.filter((k) => k !== 'form').sort());
    expect(addableKinds(page(...Array.from({ length: 12 }, (_, i) => `s${i + 1}`)))).toEqual([]);
  });
});

/** A value of `n` characters that the schema must take or refuse. */
const text = (n: number): string => 'x'.repeat(n);

function setIn(section: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const copy = structuredClone(section);
  const parts = path.split('.');
  let at = copy as Record<string, unknown>;
  for (const p of parts.slice(0, -1)) at = at[p] as Record<string, unknown>;
  at[parts.at(-1) as string] = value;
  return copy;
}

describe('the field table matches the schema', () => {
  it("each text field's cap is the schema's cap, and each list's bounds are the schema's", () => {
    for (const kind of SECTION_KINDS) {
      const blank = blankSection(kind, 's1') as unknown as Record<string, unknown>;
      const parse = (s: Record<string, unknown>) => PageContentSchema.safeParse({ sections: [s], seo: { title: 'T', description: 'D' } }).success;
      const walk = (defs: FieldDef[], prefix: string, base: Record<string, unknown>) => {
        for (const d of defs) {
          const path = prefix + d.name;
          if (d.type === 'text') {
            expect(parse(setIn(base, path, text(d.max))), `${kind}.${path} at its cap`).toBe(true);
            expect(parse(setIn(base, path, text(d.max + 1))), `${kind}.${path} over its cap`).toBe(false);
            expect(parse(setIn(base, path, '')), `${kind}.${path} empty`).toBe(false);
            expect(parse(setIn(base, path, 'a\nb')), `${kind}.${path} two lines`).toBe(d.multiline);
          } else if (d.type === 'list') {
            // Add up to the cap through the reducer, then more does nothing; remove down to the floor.
            let c: PageContent = { sections: [blank as unknown as SiteSection], seo: { title: 'T', description: 'D' } };
            for (let i = 0; i < d.max + 3; i++) c = reduceContent(c, { type: 'list.add', id: 's1', list: d.name });
            expect(((c.sections[0] as unknown as Record<string, unknown[]>)[d.name] ?? []).length, `${kind}.${d.name} cap`).toBe(d.max);
            expect(PageContentSchema.safeParse(c).success, `${kind}.${d.name} full list parses`).toBe(true);
            for (let i = 0; i < d.max + 3; i++) c = reduceContent(c, { type: 'list.remove', id: 's1', list: d.name, index: 0 });
            expect(((c.sections[0] as unknown as Record<string, unknown[]>)[d.name] ?? []).length, `${kind}.${d.name} floor`).toBe(d.min);
            if (d.item.type === 'fields') {
              const item = ((reduceContent({ sections: [blank as unknown as SiteSection], seo: { title: 'T', description: 'D' } }, { type: 'list.add', id: 's1', list: d.name }).sections[0] as unknown as Record<string, unknown[]>)[d.name] ?? []).at(-1) as Record<string, unknown>;
              const withItem = { ...blank, [d.name]: [item] };
              walk(d.item.fields, `${d.name}.0.`, withItem);
            } else {
              const withItem = (v: string) => parse({ ...blank, [d.name]: [v] });
              expect(withItem(text(d.item.max)), `${kind}.${d.name} item at its cap`).toBe(true);
              expect(withItem(text(d.item.max + 1)), `${kind}.${d.name} item over its cap`).toBe(false);
            }
          }
        }
      };
      walk(SECTION_FIELDS[kind], '', blank);
    }
  });
});

describe('field problems and issues', () => {
  it('names the fields the server would refuse, without their text', () => {
    const c = page('s1');
    expect(fieldProblems(c)).toEqual([]);
    const bad: PageContent = {
      sections: [{ ...hero('s1'), headline: text(81), text: '  ', button_label: 'a<b' }],
      seo: { title: text(61), description: 'one\ntwo' },
    };
    expect(fieldProblems(bad)).toEqual([
      { section_id: 's1', field: 'headline', problem: 'over' },
      { section_id: 's1', field: 'text', problem: 'empty' },
      { section_id: 's1', field: 'button_label', problem: 'angle' },
      { section_id: 'seo', field: 'title', problem: 'over' },
      { section_id: 'seo', field: 'description', problem: 'newline' },
    ]);
  });

  it('says what each outbound key means and finds a field its issues', () => {
    expect(issueText('amount')).toBe('Mentions a price — the assistant will never repeat it');
    for (const k of ['amount', 'diagnosis', 'necessity', 'guarantee', 'impersonation'] as const) expect(issueText(k)).toMatch(/ — /);
    const issues: FieldIssue[] = [
      { section_id: 's2', field: 'items.0.a', key: 'amount' },
      { section_id: 's2', field: 'items.0.a', key: 'guarantee' },
      { section_id: 'seo', field: 'description', key: 'amount' },
    ];
    expect(issuesAt(issues, 's2', 'items.0.a').map((i) => i.key)).toEqual(['amount', 'guarantee']);
    expect(issuesAt(issues, 's2', 'items.1.a')).toEqual([]);
    expect(issuesAt(issues, 'seo', 'description')).toHaveLength(1);
  });
});

const detail = (over: Partial<PageDetail> = {}): PageDetail => ({
  page: { id: 4, key: 'home', path: '/', nav_label: 'Home', in_nav: true, state: 'published', published_at: '2026-11-10T17:00:00.000Z', published_by: 'Oriel Quast', views_30d: 0, visitors_30d: 0, conversions_30d: 0, conversion_rate: null },
  draft: page('s1', 's2'),
  draft_version: 3,
  published: page('s1', 's2'),
  published_version: 3,
  issues: [],
  ...over,
});

const edit = (s: Session, action: EditorAction): Session => reduceSession(s, { type: 'edit', action });

describe('the editing session', () => {
  it('a stale save shows the reload notice and keeps the local draft', () => {
    let s = initSession(detail());
    s = edit(s, { type: 'field.set', id: 's1', field: 'headline', value: 'My words' });
    s = reduceSession(s, { type: 'save.start' });
    expect(s.status).toBe('saving');
    const mine = s.content;
    s = reduceSession(s, { type: 'save.fail', code: 'stale' });
    expect(s.status).toBe('stale');
    expect(s.notice).toBe('Someone else changed this page. Reload to see their changes.');
    expect(STALE_NOTICE).toBe('Someone else changed this page. Reload to see their changes.');
    // The local draft is kept, still unsaved, and the version held is the old one.
    expect(s.content).toBe(mine);
    expect(s.version).toBe(3);
    expect(s.rev).not.toBe(s.savedRev);
    // Nothing more is sent, even after another edit: the person reloads first.
    s = edit(s, { type: 'field.set', id: 's1', field: 'headline', value: 'More words' });
    expect(s.status).toBe('stale');
    expect(s.autosave).toBe(false);
    // Reloading takes the server's page and clears the notice.
    s = reduceSession(s, { type: 'load', detail: detail({ draft_version: 5, draft: page('s1') }) });
    expect(s).toMatchObject({ status: 'idle', notice: null, version: 5, autosave: false });
    expect(ids(s.content)).toEqual(['s1']);
  });

  it('a save moves the held version, keeps edits made while it was in flight and takes the new issues', () => {
    let s = initSession(detail());
    expect(s.autosave).toBe(false);
    s = edit(s, { type: 'field.set', id: 's1', field: 'headline', value: 'One' });
    expect(s.autosave).toBe(true);
    s = reduceSession(s, { type: 'save.start' });
    expect(s.autosave).toBe(false);
    s = edit(s, { type: 'field.set', id: 's1', field: 'headline', value: 'Two' });
    const issues: FieldIssue[] = [{ section_id: 's1', field: 'headline', key: 'amount' }];
    s = reduceSession(s, { type: 'save.ok', version: 4, issues });
    expect(s).toMatchObject({ version: 4, status: 'idle', issues, notice: null });
    expect(s.autosave).toBe(true);
    s = reduceSession(s, { type: 'save.start' });
    s = reduceSession(s, { type: 'save.ok', version: 5, issues: [] });
    expect(s).toMatchObject({ version: 5, autosave: false });
  });

  it('another failure keeps the draft, says so, and tries again only after the next edit', () => {
    let s = initSession(detail());
    s = edit(s, { type: 'field.set', id: 's1', field: 'headline', value: 'One' });
    s = reduceSession(s, { type: 'save.start' });
    s = reduceSession(s, { type: 'save.fail', code: 'network' });
    expect(s.status).toBe('error');
    expect(s.notice).toBe("Couldn't save your changes. They are kept here.");
    expect(s.autosave).toBe(false);
    s = edit(s, { type: 'field.set', id: 's1', field: 'headline', value: 'Two' });
    expect(s).toMatchObject({ status: 'idle', notice: null, autosave: true });
  });

  it('an invalid page is not sent', () => {
    let s = initSession(detail());
    s = edit(s, { type: 'field.set', id: 's1', field: 'headline', value: text(81) });
    expect(s.autosave).toBe(false);
    s = edit(s, { type: 'field.set', id: 's1', field: 'headline', value: text(80) });
    expect(s.autosave).toBe(true);
  });

  it('has changes comes from the draft against the published page, never from the list state', () => {
    const same = initSession(detail({ page: { ...detail().page, state: 'draft_changes' } }));
    expect(hasChanges(same)).toBe(false);
    expect(hasChanges(initSession(detail({ draft: page('s1') })))).toBe(true);
    expect(hasChanges(initSession(detail({ published: null, published_version: null })))).toBe(true);
    // A stray space at the end is not a change: the server trims.
    const spaced = edit(initSession(detail()), { type: 'field.set', id: 's1', field: 'headline', value: 'Hello  ' });
    expect(hasChanges(spaced)).toBe(false);
    expect(hasChanges(edit(initSession(detail()), { type: 'field.set', id: 's1', field: 'headline', value: 'Hello again' }))).toBe(true);
  });

  it('a rewrite is an unsaved change with one step of undo, and any other edit ends the undo', () => {
    let s = initSession(detail());
    s = reduceSession(s, { type: 'rewrite', id: 's1', field: 'headline', value: 'Warm hello' });
    expect(s.content.sections[0]).toMatchObject({ headline: 'Warm hello' });
    expect(s.undo).not.toBeNull();
    expect(s.autosave).toBe(true);
    const undone = reduceSession(s, { type: 'undo' });
    expect(undone.content.sections[0]).toMatchObject({ headline: 'Hello' });
    expect(undone.undo).toBeNull();
    expect(hasChanges(undone)).toBe(false);
    const typed = edit(s, { type: 'field.set', id: 's1', field: 'text', value: 'Typed' });
    expect(typed.undo).toBeNull();
    expect(reduceSession(typed, { type: 'undo' })).toBe(typed);
  });

  it('the menu label and the nav switch are part of the draft', () => {
    let s = initSession(detail());
    s = reduceSession(s, { type: 'meta', nav_label: 'Start', in_nav: false });
    expect(s).toMatchObject({ nav_label: 'Start', in_nav: false, autosave: true });
    s = reduceSession(s, { type: 'meta', nav_label: '' });
    expect(s.autosave).toBe(false);
  });
});

describe('words', () => {
  it('draws the search result from the draft', () => {
    expect(searchResult({ title: 'Atlantic Dental', description: 'Gentle care.' }, 'dental.example.com', '/new-patients')).toEqual({
      title: 'Atlantic Dental',
      url: 'dental.example.com › new-patients',
      description: 'Gentle care.',
    });
    expect(searchResult({ title: 'T', description: 'D' }, 'dental.example.com', '/').url).toBe('dental.example.com');
    expect(searchResult({ title: 'T', description: 'D' }, null, '/team').url).toBe('team');
  });

  it('tells the status in the editor header', () => {
    const base = { published_at: '2026-11-13T17:00:00.000Z', published_by: null };
    const now = Date.parse('2026-11-13T19:00:00.000Z');
    expect(editorStatus({ published: true, changes: false, dirty: false, saving: false, savedNow: false, page: base }, now)).toBe('Published today');
    expect(editorStatus({ published: true, changes: true, dirty: false, saving: false, savedNow: true, page: base }, now)).toBe('Draft changes · saved just now');
    expect(editorStatus({ published: true, changes: true, dirty: false, saving: false, savedNow: false, page: base }, now)).toBe('Draft changes');
    expect(editorStatus({ published: true, changes: true, dirty: true, saving: false, savedNow: true, page: base }, now)).toBe('Draft changes · not saved yet');
    expect(editorStatus({ published: true, changes: true, dirty: true, saving: true, savedNow: false, page: base }, now)).toBe('Draft changes · saving…');
    expect(editorStatus({ published: false, changes: true, dirty: false, saving: false, savedNow: true, page: { published_at: null, published_by: null } }, now)).toBe('Not published yet · saved just now');
  });

  it('turns a refused rewrite into a sentence that names no text', () => {
    expect(rewriteFailure({ status: 422, code: 'guardrail', keys: ['amount'] })).toBe("Couldn't rewrite this within your guardrails — no prices or clinical promises.");
    expect(rewriteFailure({ status: 422, code: 'too_long', keys: [] })).toBe("Couldn't rewrite this within your guardrails — no prices or clinical promises.");
    expect(rewriteFailure({ status: 503, code: 'no_model', keys: [] })).toBe('Add an AI key in Integrations');
    expect(rewriteFailure({ status: 429, code: 'rewrite_limit', keys: [] })).toBe('Too many rewrites for now. Try again later.');
    expect(rewriteFailure({ status: 429, code: 'error', keys: [] })).toBe('Too many rewrites for now. Try again later.');
    expect(rewriteFailure({ status: 502, code: 'model_error', keys: [] })).toBe("The AI couldn't answer. Try again.");
    expect(rewriteFailure({ status: 0, code: 'network', keys: [] })).toBe("The AI couldn't answer. Try again.");
    expect(rewriteFailure({ status: 409, code: 'whatever', keys: [] })).toBe("The AI couldn't answer. Try again.");
  });
});

describe('slugOf', () => {
  it('turns a page name into a key the server takes: lowercase, digits and hyphens, 2 to 40', () => {
    expect(slugOf('Meet the team')).toBe('meet-the-team');
    expect(slugOf('  Kids & Teens!  ')).toBe('kids-teens');
    expect(slugOf('Café Menü')).toBe('caf-men');
    expect(slugOf('x')).toBe('');
    expect(slugOf('!!')).toBe('');
    expect(slugOf('a'.repeat(60))).toBe('a'.repeat(40));
    expect(slugOf(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
    expect(/^[a-z0-9-]{2,40}$/.test(slugOf('Invisalign 2026 offers'))).toBe(true);
  });
});

describe('the site look preview', () => {
  const cssVar = (css: string, name: string): string => new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`).exec(css)![1]!;
  // textOnColour answers with the CSS keyword (the app's code holds no colour literal); themeCss writes the hex.
  const HEX_OF = { black: '#000000', white: '#ffffff' } as const;

  it('the contrast ratio is WCAG 2, as the server computes it', () => {
    // The cases of the server's theme.test.ts.
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(4.5);
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
  });

  it('each colour gets black or white text, the same pick as themeCss, and never below 4.5:1', () => {
    // The seed's colours, the greys around the crossover, and a spread of hues (theme.test.ts's list).
    const colours = ['#0F766E', '#F59E0B', '#777777', '#767676', '#808080', '#595959', '#ffffff', '#000000', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff'];
    for (let i = 0; i < 64; i += 1) colours.push(`#${((i * 0x3f1d27 + 0x1234) & 0xffffff).toString(16).padStart(6, '0')}`);
    for (const c of colours) {
      const css = themeCss({ primary: c, accent: c, font: 'sans', mark: 'none' });
      const text = HEX_OF[textOnColour(c)];
      expect(text, c).toBe(cssVar(css, 'on-primary'));
      expect(contrastRatio(c, text), c).toBeGreaterThanOrEqual(4.5);
    }
    // The seed's teal takes white text, its amber black; the grey that is hard to read still gets the better of the two.
    expect([textOnColour('#0F766E'), textOnColour('#F59E0B')]).toEqual(['white', 'black']);
    expect(textOnColour('#777777')).toBe('black');
  });

  it('the versions list is newest first, by the stored number, which may skip', () => {
    const rows = [{ version: 3 }, { version: 16 }, { version: 1 }, { version: 10 }];
    expect(newestFirst(rows).map((v) => v.version)).toEqual([16, 10, 3, 1]);
    // The input is not changed, and the numbers are never renumbered.
    expect(rows.map((v) => v.version)).toEqual([3, 16, 1, 10]);
    expect(newestFirst([])).toEqual([]);
  });
});

// A reminder that the kinds list is what the blank sections cover.
export const _kinds: readonly SectionKind[] = SECTION_KINDS;
