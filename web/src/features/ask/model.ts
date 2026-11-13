// The ⌘K palette and the Assistant page, as pure rules (plan FD-59): which rows show and in what order, what the keys do,
// when a search runs, what the chat remembers. The components only draw what these return, so each rule is tested in
// node with no DOM.

import { ASK_HISTORY_MAX, ASK_SUGGESTIONS, ASK_TURN_MAX, SEARCH_QUERY_MAX, type AskAnswer, type AskTurn, type HuddleBody, type SearchGroup, type SearchKind } from '@contracts';
import { navFor, type NavRole } from '../../app/nav';
import { ApiError } from '../../lib/api';

/** How long typing must pause before a search goes out. */
export const PALETTE_DEBOUNCE_MS = 120;
/** The eyebrow over the Assistant page's title (the design's). */
export const ASK_EYEBROW = 'TAKES ACTIONS · ASKS FIRST';
const PAGES_MAX = 5;

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** A search goes out for 1 to 100 characters once trimmed (the server's rule). */
export function searchable(q: string): boolean {
  const n = q.trim().length;
  return n >= 1 && n <= SEARCH_QUERY_MAX;
}

// ───────────── rows ─────────────

export type RowKind = 'ask' | SearchKind | 'page';
export interface PaletteRow {
  /** unique across the list */
  key: string;
  kind: RowKind;
  title: string;
  sub: string | null;
  /** where Enter goes; null for an Ask row */
  href: string | null;
  /** what an Ask row asks; null for the others */
  question: string | null;
}
export interface PaletteSection {
  key: RowKind;
  label: string | null;
  rows: PaletteRow[];
}

/** The role's pages (the nav's own list, so a page a role cannot open is never offered): all of them for no query, else at most 5 that match. */
export function pageHits(role: NavRole, q: string): { title: string; href: string }[] {
  const items = navFor(role).flatMap((g) => g.items);
  const needle = fold(q);
  const shown = needle === '' ? items : items.filter((i) => fold(i.label).includes(needle)).slice(0, PAGES_MAX);
  return shown.map((i) => ({ title: i.label, href: i.path }));
}

/** The sections in keyboard order (Ask, the search groups as the server sent them, Pages) and the same rows end to end. */
export function buildRows(query: string, groups: SearchGroup[], role: NavRole): { sections: PaletteSection[]; flat: PaletteRow[] } {
  const q = query.trim();
  const sections: PaletteSection[] = [];
  const ask: PaletteRow[] =
    q === ''
      ? ASK_SUGGESTIONS.map((s, i) => ({ key: `ask:${i}`, kind: 'ask' as const, title: s.label, sub: null, href: null, question: s.question }))
      : [{ key: 'ask:q', kind: 'ask', title: `Ask AI: ${q}`, sub: null, href: null, question: q }];
  sections.push({ key: 'ask', label: q === '' ? 'Ask' : null, rows: ask });
  for (const g of groups) {
    if (g.hits.length === 0) continue;
    sections.push({ key: g.kind, label: g.label, rows: g.hits.map((h) => ({ key: `${g.kind}:${h.id}`, kind: g.kind, title: h.title, sub: h.sub, href: h.href, question: null })) });
  }
  const pages = pageHits(role, q);
  if (pages.length > 0) sections.push({ key: 'page', label: 'Pages', rows: pages.map((p) => ({ key: `page:${p.href}`, kind: 'page', title: p.title, sub: null, href: p.href, question: null })) });
  return { sections, flat: sections.flatMap((s) => s.rows) };
}

// ───────────── keys ─────────────

export interface PaletteState {
  open: boolean;
  query: string;
  active: number;
}
export type PaletteEffect = { type: 'none' } | { type: 'focus_opener' } | { type: 'choose'; index: number };
export interface PaletteKey {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
}

export const CLOSED: PaletteState = { open: false, query: '', active: 0 };

/** Typing: the query changes and the first row is active again. */
export const typed = (state: PaletteState, query: string): PaletteState => ({ ...state, query, active: 0 });

/**
 * What a key does. ⌘K or Ctrl+K toggles from anywhere; while open, Escape closes and gives focus back to whatever opened
 * it, the arrows wrap through `count` rows, and Enter chooses the active one. `prevent` says whether the page's own
 * handling of the key (typing a "k", a form's Enter) is stopped.
 */
export function stepPalette(state: PaletteState, count: number, ev: PaletteKey): { state: PaletteState; effect: PaletteEffect; prevent: boolean } {
  const shortcut = ev.key.toLowerCase() === 'k' && (ev.metaKey === true || ev.ctrlKey === true);
  if (!state.open) {
    return shortcut ? { state: { ...CLOSED, open: true }, effect: { type: 'none' }, prevent: true } : { state, effect: { type: 'none' }, prevent: false };
  }
  if (shortcut || ev.key === 'Escape') return { state: CLOSED, effect: { type: 'focus_opener' }, prevent: true };
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    if (count <= 0) return { state, effect: { type: 'none' }, prevent: true };
    const step = ev.key === 'ArrowDown' ? 1 : -1;
    return { state: { ...state, active: (state.active + step + count) % count }, effect: { type: 'none' }, prevent: true };
  }
  if (ev.key === 'Enter') {
    const chosen = state.active >= 0 && state.active < count;
    return { state, effect: chosen ? { type: 'choose', index: state.active } : { type: 'none' }, prevent: true };
  }
  return { state, effect: { type: 'none' }, prevent: false };
}

// ───────────── timing ─────────────

/** Runs only the last function given, after `ms` without another. */
export function createDebouncer(ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    call(fn: () => void): void {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        fn();
      }, ms);
    },
    cancel,
  };
}

/** Numbers each request; only the newest one's answer may be shown. */
export function latestOnly() {
  let n = 0;
  return {
    next: (): number => (n += 1),
    isCurrent: (seq: number): boolean => seq === n,
    cancel: (): void => {
      n += 1;
    },
  };
}

// ───────────── the chat ─────────────

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  /** what is remembered of it: the question, or the answer's prose as plain text */
  text: string;
  answer: AskAnswer | null;
}

// One POST answers whole, so the page cannot see tools as they run. A chip or its plain phrasing is known to run one
// read, and the shimmer names it; the answer's own `tools` line says what actually ran.
const READS: Record<string, string> = {
  'Summarize today': 'Read today',
  'Who is waiting?': 'Read who is waiting',
  "What's in the huddle?": 'Read the huddle',
  'Find a patient': 'Find patients',
  'Text the waitlist': 'Read open time and the waitlist',
};
const READING_UNKNOWN = 'Reading your data…';

export function readingFor(question: string): string {
  const q = fold(question);
  const chip = ASK_SUGGESTIONS.find((s) => fold(s.question) === q);
  return (chip && READS[chip.label]) ?? READING_UNKNOWN;
}

export const toolsLine = (a: AskAnswer): string | null => (a.tools.length > 0 ? a.tools.join(' · ') : null);

/** The line under an answer that explains a missing or short summary. */
export function answerNotes(a: AskAnswer): string | null {
  if (a.model === 'no_key') return 'Ask AI is off until an LLM key is set. Here are the facts.';
  if (a.model === 'failed') return 'The AI could not put this into words just now. Here are the facts it found.';
  if (a.guarded) return "Some wording was hidden because it didn't match the data.";
  return null;
}

export const answerText = (a: AskAnswer): string => a.segments.map((s) => ('text' in s ? s.text : s.cite.label)).join('');

/** The earlier turns sent with a question: text only, the last 6 that have any, never a card or a tool's data. */
export function historyFor(messages: ChatMessage[]): AskTurn[] {
  return messages
    .filter((m) => m.text.trim() !== '')
    .slice(-ASK_HISTORY_MAX)
    .map((m) => ({ role: m.role, text: m.text.slice(0, ASK_TURN_MAX) }));
}

/** What a failed ask says: what to do, never what the server answered. */
export function askErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 429) return 'You have asked a lot in the last 10 minutes. Try again in a few minutes.';
  if (err instanceof ApiError && err.status === 400) return 'That question could not be sent. Try shorter wording.';
  return 'Ask AI could not answer just now. Search still works.';
}

export function greetingText(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return `Hi${first ? ` ${first}` : ''} — ask me anything, or tell me what to do. I'll always show you before anything is sent.`;
}

// ───────────── the huddle card ─────────────

/** "13:05" as "1:05 PM". */
function clock12(hhmm: string): string {
  const [h = '0', m = '00'] = hhmm.split(':');
  const hour = Number(h);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${m} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** The huddle's lines for a card: counts from `totals` (before the list cap), and the open time to fill. */
export function huddleLines(b: HuddleBody): { figures: { label: string; value: string }[]; gaps: { label: string; detail: string }[] } {
  return {
    figures: [
      { label: 'Patients today', value: String(b.patients_today) },
      { label: 'To confirm', value: String(b.totals.unconfirmed) },
      { label: 'Insurance to verify', value: String(b.totals.insurance_unverified) },
      { label: 'High value', value: String(b.totals.high_value) },
      { label: 'Treatment not scheduled', value: String(b.totals.unscheduled_treatment) },
      { label: 'Balances', value: String(b.balances) },
      { label: 'Medical alerts', value: String(b.medical_alerts) },
      { label: 'Open doctor minutes', value: String(b.open_doctor_minutes) },
      { label: 'Waitlist matches', value: String(b.waitlist_matches) },
      { label: 'Prior auth open', value: String(b.prior_auth_outstanding) },
      { label: 'Referrals open', value: String(b.referrals_outstanding) },
      { label: 'Notes to finish', value: String(b.incomplete_notes.total) },
    ],
    gaps: b.fill_the_open_time.map((g) => ({ label: `${clock12(g.start)} – ${clock12(g.end)} · ${g.provider_name ?? 'Open chair'}`, detail: `${g.minutes} min` })),
  };
}

/** Where the thread scrolls when it changes: a new answer to its own top (its cards lead), anything else to the end. */
export function scrollTarget(messages: ChatMessage[], reading: string | null, error: string | null): 'answer' | 'end' {
  if (reading !== null || error !== null) return 'end';
  const last = messages[messages.length - 1];
  return last?.role === 'assistant' && last.answer !== null ? 'answer' : 'end';
}
