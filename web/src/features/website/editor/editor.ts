import type { FieldIssue, PageContent, PageDetail, SectionKind, SiteSection } from '@contracts';
import { SECTION_KINDS } from '@contracts';
import { publishedLine } from '../model';

// The website editor's logic (FD-68), pure: the section forms' field table, the content reducer, the editing session
// (what is saved, in flight, stale), the counters, the problems the server would refuse, and the sentences the editor
// shows. No component, no clock, no fetch: "now" is passed in. Every limit below is FD-67's `PageContentSchema`; the
// test file checks each one against the schema itself, so a cap drawn here can never differ from the server's.

// ───────────── the field table ─────────────

export type FieldDef =
  | { type: 'text'; name: string; label: string; max: number; multiline: boolean }
  | { type: 'select'; name: string; label: string; options: { value: string; label: string }[] }
  | { type: 'toggle'; name: string; label: string }
  /** shown, never edited (FD-69's form key) */
  | { type: 'readonly'; name: string; label: string }
  | {
      type: 'list';
      name: string;
      label: string;
      /** "service": the add button reads "Add service" */
      noun: string;
      min: number;
      max: number;
      item: { type: 'fields'; fields: FieldDef[]; blank: Record<string, string> } | { type: 'string'; max: number; blank: string };
    };

const text = (name: string, label: string, max: number, multiline = false): FieldDef => ({ type: 'text', name, label, max, multiline });

const ACTIONS = [
  { value: 'book', label: 'Opens online booking' },
  { value: 'chat', label: 'Opens the chat' },
  { value: 'call', label: 'Calls the practice' },
];
const ARTS = [
  { value: 'smile', label: 'Smile' },
  { value: 'chair', label: 'Dental chair' },
  { value: 'sunrise', label: 'Sunrise' },
  { value: 'tooth', label: 'Tooth' },
];

/** Each kind's fields, in the order of the form. */
export const SECTION_FIELDS: Record<SectionKind, FieldDef[]> = {
  hero: [
    text('headline', 'Headline', 80),
    text('text', 'Text', 240, true),
    text('button_label', 'Button', 24),
    { type: 'select', name: 'button_action', label: 'Button does', options: ACTIONS },
    { type: 'select', name: 'art', label: 'Picture', options: ARTS },
  ],
  services: [
    text('title', 'Title', 60),
    { type: 'list', name: 'items', label: 'Services', noun: 'service', min: 1, max: 8, item: { type: 'fields', fields: [text('name', 'Name', 40), text('text', 'Text', 140, true)], blank: { name: 'New service', text: 'Describe this service.' } } },
  ],
  insurance: [
    text('title', 'Title', 60),
    text('text', 'Text', 240, true),
    { type: 'list', name: 'carriers', label: 'Plans', noun: 'plan', min: 0, max: 20, item: { type: 'string', max: 40, blank: 'New plan' } },
    { type: 'toggle', name: 'ask_in_chat', label: 'Offer "Check my insurance" in the chat' },
  ],
  reviews_quote: [text('quote', 'Quote', 280, true), text('attribution', 'Attribution', 60), text('rating_line', 'Rating line', 60)],
  booking_band: [text('title', 'Title', 60), text('text', 'Text', 160, true), text('button_label', 'Button', 24)],
  faq: [
    text('title', 'Title', 60),
    { type: 'list', name: 'items', label: 'Questions', noun: 'question', min: 1, max: 12, item: { type: 'fields', fields: [text('q', 'Question', 120), text('a', 'Answer', 600, true)], blank: { q: 'New question', a: 'Write the answer here.' } } },
  ],
  team: [
    text('title', 'Title', 60),
    { type: 'list', name: 'members', label: 'People', noun: 'person', min: 1, max: 12, item: { type: 'fields', fields: [text('name', 'Name', 60), text('role', 'Role', 60), text('bio', 'Bio', 240, true)], blank: { name: 'Name', role: 'Role', bio: 'A short bio.' } } },
  ],
  contact: [text('title', 'Title', 60), text('text', 'Text', 240, true), { type: 'toggle', name: 'show_hours', label: 'Show opening hours' }, { type: 'toggle', name: 'show_directions', label: 'Show a directions link' }],
  form: [{ type: 'readonly', name: 'form_key', label: 'Form' }, text('title', 'Title', 60), text('text', 'Text', 240, true), text('button_label', 'Button', 24)],
};

export const SEO_LIMITS = { title: 60, description: 155 } as const;
export const MAX_SECTIONS = 12;
export const NAV_LABEL_MAX = 30;
/** The AI rewrite sits beside a text field with a cap above this. */
export const REWRITE_MIN_CAP = 20;

export const SECTION_LABEL: Record<SectionKind, string> = {
  hero: 'Hero',
  services: 'Services',
  insurance: 'Insurance',
  reviews_quote: 'Reviews',
  booking_band: 'Booking band',
  faq: 'FAQ',
  team: 'Team',
  contact: 'Contact',
  form: 'Form',
};
/** The small mono tag in each row of the list. */
export const SECTION_TAG: Record<SectionKind, string> = { hero: 'hero', services: 'list', insurance: 'list', reviews_quote: 'quote', booking_band: 'cta', faq: 'list', team: 'list', contact: 'info', form: 'form' };

/** A section's name in the list: its kind's label, numbered when the page holds the kind twice ("FAQ 2"). */
export function sectionName(c: PageContent, id: string): string {
  const at = c.sections.findIndex((s) => s.id === id);
  const s = c.sections[at];
  if (!s) return '';
  const same = c.sections.filter((x) => x.kind === s.kind);
  return same.length > 1 ? `${SECTION_LABEL[s.kind]} ${same.indexOf(s) + 1}` : SECTION_LABEL[s.kind];
}

// ───────────── sections ─────────────

/** `s<n>`, one above the highest on the page, so an id freed in the middle is never handed out again. */
export function nextSectionId(c: PageContent): string {
  const used = new Set(c.sections.map((s) => s.id));
  const top = Math.max(0, ...c.sections.map((s) => Number(/^s(\d+)$/.exec(s.id)?.[1] ?? 0)));
  if (top < 999) return `s${top + 1}`;
  let n = 1;
  while (used.has(`s${n}`)) n += 1;
  return `s${n}`;
}

/** A new section of `kind` on placeholder words that pass FD-67's schema. */
export function blankSection(kind: SectionKind, id: string): SiteSection {
  switch (kind) {
    case 'hero':
      return { id, kind, headline: 'New headline', text: 'Say something helpful here.', button_label: 'Book a visit', button_action: 'book', art: 'smile' };
    case 'services':
      return { id, kind, title: 'Our services', items: [{ name: 'New service', text: 'Describe this service.' }] };
    case 'insurance':
      return { id, kind, title: 'Insurance', text: 'Tell patients which plans you accept.', carriers: [], ask_in_chat: true };
    case 'reviews_quote':
      return { id, kind, quote: 'Add a real patient quote here.', attribution: 'Patient name', rating_line: 'Rating line' };
    case 'booking_band':
      return { id, kind, title: 'Book in under a minute', text: 'Pick a time online or text us.', button_label: 'Book online' };
    case 'faq':
      return { id, kind, title: 'Questions', items: [{ q: 'New question', a: 'Write the answer here.' }] };
    case 'team':
      return { id, kind, title: 'Our team', members: [{ name: 'Name', role: 'Role', bio: 'A short bio.' }] };
    case 'contact':
      return { id, kind, title: 'Contact us', text: 'How to reach us.', show_hours: true, show_directions: true };
    case 'form':
      return { id, kind, form_key: 'contact', title: 'Get in touch', text: 'Tell us how we can help.', button_label: 'Send' };
  }
}

/** The kinds "Add section" offers: all but `form` (it waits for FD-69's form list), and none on a full page. */
export function addableKinds(c: PageContent): SectionKind[] {
  return c.sections.length >= MAX_SECTIONS ? [] : SECTION_KINDS.filter((k) => k !== 'form');
}

// ───────────── the content reducer ─────────────

export type EditorAction =
  | { type: 'section.add'; kind: SectionKind }
  | { type: 'section.remove'; id: string }
  | { type: 'section.move'; id: string; dir: -1 | 1 }
  /** `field` is a path: 'headline', 'items.2.text', 'carriers.1' */
  | { type: 'field.set'; id: string; field: string; value: unknown }
  | { type: 'list.add'; id: string; list: string }
  | { type: 'list.remove'; id: string; list: string; index: number }
  | { type: 'seo.set'; field: 'title' | 'description'; value: string }
  | { type: 'reset'; to: PageContent };

/** A copy of `root` with the value at `parts` replaced; objects and arrays on the way are copied, the rest shared. */
function setAt(root: unknown, parts: readonly string[], value: unknown): unknown {
  const [head, ...rest] = parts;
  if (head === undefined) return value;
  if (Array.isArray(root)) {
    const i = Number(head);
    if (!Number.isInteger(i) || i < 0 || i >= root.length) return root;
    return root.map((v: unknown, at) => (at === i ? setAt(v, rest, value) : v));
  }
  if (root !== null && typeof root === 'object' && Object.hasOwn(root, head)) {
    return { ...(root as Record<string, unknown>), [head]: setAt((root as Record<string, unknown>)[head], rest, value) };
  }
  return root;
}

/** The value at a dotted path of a section, or undefined. */
export function valueAt(section: SiteSection, path: string): unknown {
  let at: unknown = section;
  for (const part of path.split('.')) {
    if (Array.isArray(at)) at = at[Number(part)];
    else if (at !== null && typeof at === 'object') at = (at as Record<string, unknown>)[part];
    else return undefined;
  }
  return at;
}

function listDef(kind: SectionKind, list: string): Extract<FieldDef, { type: 'list' }> | undefined {
  return SECTION_FIELDS[kind].find((d): d is Extract<FieldDef, { type: 'list' }> => d.type === 'list' && d.name === list);
}

const withSection = (c: PageContent, id: string, f: (s: SiteSection) => SiteSection): PageContent => ({ ...c, sections: c.sections.map((s) => (s.id === id ? f(s) : s)) });

export function reduceContent(c: PageContent, a: EditorAction): PageContent {
  switch (a.type) {
    case 'section.add':
      return c.sections.length >= MAX_SECTIONS ? c : { ...c, sections: [...c.sections, blankSection(a.kind, nextSectionId(c))] };
    case 'section.remove':
      return c.sections.length <= 1 ? c : { ...c, sections: c.sections.filter((s) => s.id !== a.id) };
    case 'section.move': {
      const at = c.sections.findIndex((s) => s.id === a.id);
      const to = at + a.dir;
      if (at < 0 || to < 0 || to >= c.sections.length) return c;
      const sections = [...c.sections];
      [sections[at], sections[to]] = [sections[to] as SiteSection, sections[at] as SiteSection];
      return { ...c, sections };
    }
    case 'field.set':
      return withSection(c, a.id, (s) => setAt(s, a.field.split('.'), a.value) as SiteSection);
    case 'list.add':
      return withSection(c, a.id, (s) => {
        const def = listDef(s.kind, a.list);
        const items = valueAt(s, a.list);
        if (!def || !Array.isArray(items) || items.length >= def.max) return s;
        return { ...s, [a.list]: [...items, def.item.type === 'string' ? def.item.blank : { ...def.item.blank }] } as SiteSection;
      });
    case 'list.remove':
      return withSection(c, a.id, (s) => {
        const def = listDef(s.kind, a.list);
        const items = valueAt(s, a.list);
        if (!def || !Array.isArray(items) || items.length <= def.min || a.index < 0 || a.index >= items.length) return s;
        return { ...s, [a.list]: items.filter((_: unknown, i: number) => i !== a.index) } as SiteSection;
      });
    case 'seo.set':
      return { ...c, seo: { ...c.seo, [a.field]: a.value } };
    case 'reset':
      return a.to;
  }
}

// ───────────── counters and problems ─────────────

/** What the server counts: the text with its ends trimmed and line breaks as one character. */
const measured = (s: string): string => s.replace(/\r\n?/g, '\n').trim();

/** "54/60" and its tone: amber ("near") from 90 % of the cap, red ("over") past it. */
export function counter(value: string, max: number): { text: string; tone: 'ok' | 'near' | 'over' } {
  const n = measured(value).length;
  return { text: `${n}/${max}`, tone: n > max ? 'over' : n * 10 >= max * 9 ? 'near' : 'ok' };
}

export interface FieldProblem {
  section_id: string | 'seo';
  field: string;
  problem: 'empty' | 'over' | 'angle' | 'newline';
}

function problemOf(value: string, max: number, multiline: boolean): FieldProblem['problem'] | null {
  const v = measured(value);
  if (v.length === 0) return 'empty';
  if (v.length > max) return 'over';
  if (/[<>]/.test(v)) return 'angle';
  if (!multiline && v.includes('\n')) return 'newline';
  return null;
}

function* sectionProblems(s: SiteSection, defs: FieldDef[], prefix: string): Generator<FieldProblem> {
  for (const d of defs) {
    if (d.type === 'text') {
      const v = valueAt(s, prefix + d.name);
      const p = typeof v === 'string' ? problemOf(v, d.max, d.multiline) : null;
      if (p) yield { section_id: s.id, field: prefix + d.name, problem: p };
    } else if (d.type === 'list') {
      const items = valueAt(s, prefix + d.name);
      if (!Array.isArray(items)) continue;
      for (const [i, item] of items.entries()) {
        if (d.item.type === 'fields') yield* sectionProblems(s, d.item.fields, `${prefix}${d.name}.${i}.`);
        else if (typeof item === 'string') {
          const p = problemOf(item, d.item.max, false);
          if (p) yield { section_id: s.id, field: `${prefix}${d.name}.${i}`, problem: p };
        }
      }
    }
  }
}

/** The fields the server would refuse on a save, in page order, with why. Never the text itself. */
export function fieldProblems(c: PageContent): FieldProblem[] {
  const out: FieldProblem[] = [];
  for (const s of c.sections) out.push(...sectionProblems(s, SECTION_FIELDS[s.kind], ''));
  for (const name of ['title', 'description'] as const) {
    const p = problemOf(c.seo[name], SEO_LIMITS[name], false);
    if (p) out.push({ section_id: 'seo', field: name, problem: p });
  }
  return out;
}

const PROBLEM_TEXT: Record<FieldProblem['problem'], string> = {
  empty: 'This can’t be empty.',
  over: 'Too long: the page can’t be saved until it fits.',
  angle: 'Remove the < and > characters.',
  newline: 'Keep this on one line.',
};
export const problemText = (p: FieldProblem['problem']): string => PROBLEM_TEXT[p];

/** The problem of one field, if any. */
export const problemAt = (problems: readonly FieldProblem[], sectionId: string, field: string): FieldProblem | undefined =>
  problems.find((p) => p.section_id === sectionId && p.field === field);

// ───────────── the server's issues ─────────────

type OutboundKey = FieldIssue['key'];

const ISSUE_TEXT: Record<OutboundKey, string> = {
  amount: 'Mentions a price — the assistant will never repeat it',
  diagnosis: 'Sounds like a diagnosis — the assistant will never repeat it',
  necessity: 'Says a treatment is needed — the assistant will never repeat it',
  guarantee: 'Promises coverage or a result — the assistant will never repeat it',
  impersonation: 'Speaks as a person — the assistant will never repeat it',
};
export const issueText = (k: OutboundKey): string => ISSUE_TEXT[k];

export const issuesAt = (issues: readonly FieldIssue[], sectionId: string, field: string): FieldIssue[] => issues.filter((i) => i.section_id === sectionId && i.field === field);

// ───────────── the editing session ─────────────

export const STALE_NOTICE = 'Someone else changed this page. Reload to see their changes.';
const SAVE_FAILED_NOTICE = "Couldn't save your changes. They are kept here.";

export interface Session {
  content: PageContent;
  nav_label: string;
  in_nav: boolean;
  /** the `draft_version` held: every save sends it, and the server's answer moves it */
  version: number;
  /** edits made so far, and the count the server has */
  rev: number;
  savedRev: number;
  /** the edit count a save in flight carries */
  inflight: number | null;
  status: 'idle' | 'saving' | 'stale' | 'error';
  notice: string | null;
  /** the outbound issues of the last saved draft */
  issues: FieldIssue[];
  published: PageContent | null;
  publishedVersion: number | null;
  /** the content before the last AI rewrite, until the next edit */
  undo: PageContent | null;
  /** an unsaved edit waits and nothing blocks sending it */
  autosave: boolean;
}

export type SessionAction =
  | { type: 'load'; detail: PageDetail }
  | { type: 'edit'; action: EditorAction }
  | { type: 'meta'; nav_label?: string; in_nav?: boolean }
  | { type: 'rewrite'; id: string; field: string; value: string }
  | { type: 'undo' }
  | { type: 'save.start' }
  | { type: 'save.ok'; version: number; issues: FieldIssue[] }
  | { type: 'save.fail'; code: string };

const navLabelOk = (s: string): boolean => {
  const v = s.trim();
  return v.length >= 1 && v.length <= NAV_LABEL_MAX && !/[<>\u0000-\u001f\u007f\u2028\u2029]/.test(v);
};

/** Whether the person has changes the server has not yet. */
export const isDirty = (s: Session): boolean => s.rev !== s.savedRev;

/** Whether a send would be accepted by the server's schema, as far as the form can tell. */
export const isValid = (s: Pick<Session, 'content' | 'nav_label'>): boolean => navLabelOk(s.nav_label) && fieldProblems(s.content).length === 0;

/** `autosave` is the one derived field: dirty, nothing in flight, not stale or failed, and fit to send. */
function settle(s: Session): Session {
  const autosave = isDirty(s) && s.inflight === null && s.status === 'idle' && isValid(s);
  return autosave === s.autosave ? s : { ...s, autosave };
}

export function initSession(d: PageDetail): Session {
  return {
    content: d.draft,
    nav_label: d.page.nav_label,
    in_nav: d.page.in_nav,
    version: d.draft_version,
    rev: 0,
    savedRev: 0,
    inflight: null,
    status: 'idle',
    notice: null,
    issues: d.issues,
    published: d.published,
    publishedVersion: d.published_version,
    undo: null,
    autosave: false,
  };
}

/** An edit: one more revision, the failure notice cleared, the way open to save again (but never past a stale page). */
function edited(s: Session, patch: Partial<Session>): Session {
  const status = s.status === 'error' ? 'idle' : s.status;
  return settle({ ...s, ...patch, rev: s.rev + 1, status, notice: s.status === 'error' ? null : s.notice });
}

export function reduceSession(s: Session, a: SessionAction): Session {
  switch (a.type) {
    case 'load':
      return initSession(a.detail);
    case 'edit':
      return edited(s, { content: reduceContent(s.content, a.action), undo: null });
    case 'meta':
      return edited(s, { nav_label: a.nav_label ?? s.nav_label, in_nav: a.in_nav ?? s.in_nav, undo: null });
    case 'rewrite':
      return edited(s, { content: reduceContent(s.content, { type: 'field.set', id: a.id, field: a.field, value: a.value }), undo: s.content });
    case 'undo':
      return s.undo === null ? s : edited(s, { content: s.undo, undo: null });
    case 'save.start':
      return s.status === 'saving' || s.status === 'stale' ? s : settle({ ...s, status: 'saving', inflight: s.rev });
    case 'save.ok':
      return settle({ ...s, status: 'idle', notice: null, version: a.version, issues: a.issues, savedRev: s.inflight ?? s.savedRev, inflight: null });
    case 'save.fail': {
      const stale = a.code === 'stale';
      return settle({ ...s, inflight: null, status: stale ? 'stale' : 'error', notice: stale ? STALE_NOTICE : SAVE_FAILED_NOTICE });
    }
  }
}

/** Two contents are the same page as far as the server is concerned: it trims every string. */
function canonical(v: unknown): unknown {
  if (typeof v === 'string') return measured(v);
  if (Array.isArray(v)) return v.map(canonical);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, canonical(x)]));
  return v;
}
export const sameContent = (a: PageContent, b: PageContent): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * Whether the draft differs from the published page, or there is no published page. From the content, never from the
 * list's `state`: after a discard or a restore the server's list still says "draft changes" until the next publish.
 */
export const hasChanges = (s: Pick<Session, 'content' | 'published'>): boolean => s.published === null || !sameContent(s.content, s.published);

// ───────────── words ─────────────

/** The search result a page would show: its title, `host › path` and its description, from the draft. */
export function searchResult(seo: { title: string; description: string }, host: string | null, path: string): { title: string; url: string; description: string } {
  const rest = path.replace(/^\/+/, '');
  const url = host === null ? rest : rest === '' ? host : `${host} › ${rest}`;
  return { title: seo.title, url, description: seo.description };
}

export interface StatusInput {
  /** the page has been published at least once */
  published: boolean;
  changes: boolean;
  dirty: boolean;
  saving: boolean;
  /** a save finished in this session and nothing has changed since */
  savedNow: boolean;
  page: { published_at: string | null; published_by: string | null };
}

/** "Published today", "Draft changes · saved just now", "Not published yet · saving…": the editor header's second line. */
export function editorStatus(i: StatusInput, nowMs: number): string {
  const base = i.published && i.changes ? 'Draft changes' : publishedLine(i.page, nowMs);
  const suffix = i.saving ? 'saving…' : i.dirty ? 'not saved yet' : i.savedNow ? 'saved just now' : null;
  return suffix === null ? base : `${base} · ${suffix}`;
}

const GUARDRAIL_TEXT = "Couldn't rewrite this within your guardrails — no prices or clinical promises.";

/** The sentence for a failed rewrite. `code` and `keys` are the server's; nothing here can carry the text. */
export function rewriteFailure(f: { status: number; code: string; keys: readonly OutboundKey[] }): string {
  if (f.status === 422) return GUARDRAIL_TEXT;
  if (f.status === 503) return 'Add an AI key in Integrations';
  if (f.status === 429) return 'Too many rewrites for now. Try again later.';
  return "The AI couldn't answer. Try again.";
}

/** A page name as a key the server accepts (`^[a-z0-9-]{2,40}$`), or '' when nothing usable is left. */
export function slugOf(label: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug.length >= 2 ? slug : '';
}

// ───────────── the site look ─────────────

const channel = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 0xff) + 0.7152 * channel((n >> 8) & 0xff) + 0.0722 * channel(n & 0xff);
}

/** WCAG 2's contrast ratio of two #rrggbb colours: a web copy of the server's (site/theme.ts), pinned by its cases. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The CSS keyword black or white, whichever contrasts more with the colour: the pick the site's stylesheet makes (never below 4.58:1). */
export function textOnColour(hex: string): 'black' | 'white' {
  // Against black (luminance 0) the ratio is (L + 0.05) / 0.05, against white (luminance 1) it is 1.05 / (L + 0.05):
  // the same two numbers contrastRatio gives, written out so no colour literal is needed to ask for them.
  const l = luminance(hex);
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? 'black' : 'white';
}

/** Versions as the server stores them, newest first. The numbers share one counter with the drafts, so they skip. */
export function newestFirst<T extends { version: number }>(versions: readonly T[]): T[] {
  return [...versions].sort((a, b) => b.version - a.version);
}
