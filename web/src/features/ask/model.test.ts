import type { AskAnswer, SearchGroup } from '@contracts';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { navFor } from '../../app/nav';
import {
  answerNotes,
  answerText,
  askErrorText,
  buildRows,
  createDebouncer,
  greetingText,
  huddleLines,
  historyFor,
  latestOnly,
  pageHits,
  PALETTE_DEBOUNCE_MS,
  scrollTarget,
  readingFor,
  searchable,
  stepPalette,
  typed,
  toolsLine,
  type ChatMessage,
  type PaletteState,
} from './model';

const hit = (kind: SearchGroup['kind'], id: string, title: string) => ({ kind, id, title, sub: null, href: `/${kind}/${id}` });
const group = (kind: SearchGroup['kind'], label: string, titles: string[]): SearchGroup => ({ kind, label, hits: titles.map((t, i) => hit(kind, String(i + 1), t)) });
const ALL: SearchGroup[] = [
  group('patient', 'Patients', ['Maribel Quenby', 'Maribel Zane']),
  group('conversation', 'Conversations', ['Maribel Quenby']),
  group('item', 'Items', ['Insurance not verified']),
  group('workflow', 'Workflows', ['Recall reminders']),
  group('scenario', 'Scenarios', ['Hours']),
];
const answer = (over: Partial<AskAnswer> = {}): AskAnswer => ({ segments: [], cards: [], tools: [], model: 'used', guarded: false, ...over });
const KEYS = { down: { key: 'ArrowDown' }, up: { key: 'ArrowUp' }, enter: { key: 'Enter' }, esc: { key: 'Escape' }, cmdK: { key: 'k', metaKey: true }, ctrlK: { key: 'k', ctrlKey: true } };
const open = (over: Partial<PaletteState> = {}): PaletteState => ({ open: true, query: '', active: 0, ...over });

describe('the palette rows', () => {
  it('keyboard order is Ask, then every search group in the server order, then Pages: no group is skipped', () => {
    const { sections, flat } = buildRows('in', ALL, 'admin');
    expect(sections.map((s) => s.key)).toEqual(['ask', 'patient', 'conversation', 'item', 'workflow', 'scenario', 'page']);
    // The flat list is the sections' rows end to end: arrow keys walk it, so a row in a section is a row on the keyboard.
    expect(flat.map((r) => r.key)).toEqual(sections.flatMap((s) => s.rows.map((r) => r.key)));
    expect(flat[0]).toMatchObject({ kind: 'ask', title: 'Ask AI: in', question: 'in', href: null });
    const kinds = flat.map((r) => r.kind);
    expect(kinds.slice(1, 6)).toEqual(['patient', 'patient', 'conversation', 'item', 'workflow']);
    expect(kinds).toContain('scenario');
    // Row keys are unique, so two groups with the same id do not collide.
    expect(new Set(flat.map((r) => r.key)).size).toBe(flat.length);
    // A group the server left out leaves no empty section.
    const some = buildRows('in', [ALL[0] as SearchGroup, ALL[3] as SearchGroup], 'staff');
    expect(some.sections.map((s) => s.key)).toEqual(['ask', 'patient', 'workflow', 'page']);
  });

  it('Pages come from the role: staff never see the admin pages, and a query narrows them', () => {
    const adminAll = pageHits('admin', '').map((p) => p.href);
    const staffAll = pageHits('staff', '').map((p) => p.href);
    expect(adminAll).toEqual(navFor('admin').flatMap((g) => g.items.map((i) => i.path)));
    expect(staffAll).toEqual(navFor('staff').flatMap((g) => g.items.map((i) => i.path)));
    for (const adminOnly of ['/staff', '/audit', '/settings/schedule', '/settings/inbox']) {
      expect(adminAll, adminOnly).toContain(adminOnly);
      expect(staffAll, adminOnly).not.toContain(adminOnly);
    }
    // Case and accents are folded, and at most 5 match.
    expect(pageHits('admin', 'AUDIT').map((p) => p.title)).toEqual(['Audit log']);
    expect(pageHits('staff', 'audit')).toEqual([]);
    expect(pageHits('admin', 'e').length).toBeLessThanOrEqual(5);
    // The same in the rows: the pages section of a staff member's palette holds no admin page.
    const pages = buildRows('a', [], 'staff').sections.find((s) => s.key === 'page')?.rows.map((r) => r.href) ?? [];
    expect(pages.length).toBeGreaterThan(0);
    expect(pages).not.toContain('/audit');
  });

  it('with nothing typed it offers the chips, then the role\'s pages', () => {
    const { sections, flat } = buildRows('', [], 'staff');
    expect(sections.map((s) => s.key)).toEqual(['ask', 'page']);
    expect(sections[0]?.rows.map((r) => r.title)).toEqual(['Summarize today', 'Who is waiting?', "What's in the huddle?", 'Find a patient', 'Text the waitlist']);
    expect(sections[0]?.rows.every((r) => r.kind === 'ask' && r.question !== null && r.href === null)).toBe(true);
    expect(flat.at(-1)?.href).toBe(navFor('staff').flatMap((g) => g.items).at(-1)?.path);
  });

  it('a search runs for 1 to 100 characters after trimming', () => {
    expect(searchable('  ')).toBe(false);
    expect(searchable('a')).toBe(true);
    expect(searchable('x'.repeat(100))).toBe(true);
    expect(searchable(' '.repeat(5) + 'x'.repeat(101))).toBe(false);
  });
});

describe('the palette keys', () => {
  it('⌘K and Ctrl+K open it from anywhere and close it again, handing focus back to what opened it', () => {
    for (const ev of [KEYS.cmdK, KEYS.ctrlK]) {
      const opened = stepPalette({ open: false, query: 'old', active: 3 }, 4, ev);
      expect(opened).toEqual({ state: { open: true, query: '', active: 0 }, effect: { type: 'none' }, prevent: true });
      const closed = stepPalette(open({ query: 'x' }), 4, ev);
      expect(closed).toEqual({ state: { open: false, query: '', active: 0 }, effect: { type: 'focus_opener' }, prevent: true });
    }
    // A plain K, or ⌘ with another key, is typing and the browser's own: nothing happens when it is closed.
    for (const ev of [{ key: 'k' }, { key: 'j', metaKey: true }, KEYS.esc, KEYS.down, KEYS.enter]) {
      const idle = stepPalette({ open: false, query: '', active: 0 }, 4, ev);
      expect(idle, ev.key).toEqual({ state: { open: false, query: '', active: 0 }, effect: { type: 'none' }, prevent: false });
    }
  });

  it('arrow keys wrap through the rows, and Enter chooses the active one', () => {
    let s = open();
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) {
      s = stepPalette(s, 4, KEYS.down).state;
      seen.push(s.active);
    }
    expect(seen).toEqual([1, 2, 3, 0, 1]);
    expect(stepPalette(open({ active: 0 }), 4, KEYS.up).state.active).toBe(3);
    expect(stepPalette(open({ active: 2 }), 4, KEYS.up)).toMatchObject({ state: { active: 1 }, prevent: true });
    expect(stepPalette(open({ active: 2 }), 4, KEYS.enter)).toMatchObject({ effect: { type: 'choose', index: 2 }, prevent: true });
    // Nothing to move through or choose: the keys do nothing.
    expect(stepPalette(open(), 0, KEYS.down)).toMatchObject({ state: { active: 0 }, effect: { type: 'none' } });
    expect(stepPalette(open(), 0, KEYS.enter).effect).toEqual({ type: 'none' });
    // A row that no longer exists (the list shrank) is not chosen.
    expect(stepPalette(open({ active: 9 }), 3, KEYS.enter).effect).toEqual({ type: 'none' });
  });

  it('Escape closes it and returns focus; typing goes back to the first row', () => {
    expect(stepPalette(open({ query: 'maribel', active: 2 }), 4, KEYS.esc)).toEqual({ state: { open: false, query: '', active: 0 }, effect: { type: 'focus_opener' }, prevent: true });
    expect(stepPalette(open({ query: 'm', active: 3 }), 4, { key: 'a' })).toMatchObject({ state: { query: 'm', active: 3 }, prevent: false });
    expect(typed(open({ query: 'm', active: 3 }), 'ma')).toEqual({ open: true, query: 'ma', active: 0 });
  });
});

describe('the search timing', () => {
  it('waits for a pause in typing, and only the last keystroke searches', () => {
    // The plan's number: 120 ms.
    expect(PALETTE_DEBOUNCE_MS).toBe(120);
    vi.useFakeTimers();
    try {
      const debounce = createDebouncer(PALETTE_DEBOUNCE_MS);
      const ran: string[] = [];
      debounce.call(() => ran.push('m'));
      vi.advanceTimersByTime(PALETTE_DEBOUNCE_MS - 1);
      debounce.call(() => ran.push('ma'));
      vi.advanceTimersByTime(PALETTE_DEBOUNCE_MS - 1);
      expect(ran).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(ran).toEqual(['ma']);
      // Cancelling (the palette closed) runs nothing.
      debounce.call(() => ran.push('late'));
      debounce.cancel();
      vi.advanceTimersByTime(PALETTE_DEBOUNCE_MS * 2);
      expect(ran).toEqual(['ma']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an answer that arrives after a newer search started is dropped', () => {
    const latest = latestOnly();
    const first = latest.next();
    const second = latest.next();
    expect(latest.isCurrent(first)).toBe(false);
    expect(latest.isCurrent(second)).toBe(true);
    latest.cancel();
    expect(latest.isCurrent(second)).toBe(false);
  });
});

describe('the chat', () => {
  it('the shimmer names the reads a chip will make, and says "Reading your data" for anything else', () => {
    expect(readingFor('Summarize today')).toBe('Read today');
    expect(readingFor('  who is waiting?  ')).toBe('Read who is waiting');
    expect(readingFor("What's in the huddle?")).toBe('Read the huddle');
    expect(readingFor('Find a patient')).toBe('Find patients');
    expect(readingFor('Text the waitlist')).toBe('Read open time and the waitlist');
    expect(readingFor('How is Recall doing?')).toBe('Reading your data…');
  });

  it('the answer line: tools that ran, and why the prose is missing or short', () => {
    expect(toolsLine(answer({ tools: ['Read today', 'Read the huddle'] }))).toBe('Read today · Read the huddle');
    expect(toolsLine(answer())).toBeNull();
    expect(answerNotes(answer())).toBeNull();
    expect(answerNotes(answer({ model: 'no_key' }))).toMatch(/LLM key/);
    expect(answerNotes(answer({ model: 'failed' }))).toMatch(/could not/i);
    // The plan's wording, exactly.
    expect(answerNotes(answer({ guarded: true }))).toBe("Some wording was hidden because it didn't match the data.");
  });

  it('the answer as plain text, for the history: cites read as their labels', () => {
    const cite = { kind: 'patient' as const, id: 'pat_1', label: 'Maribel Quenby', href: '/patients/pat_1' };
    expect(answerText(answer({ segments: [{ text: 'See ' }, { cite }, { text: ' today.' }] }))).toBe('See Maribel Quenby today.');
    expect(answerText(answer())).toBe('');
  });

  it('history is the last 6 turns that have text, cut at 2000 characters, and carries no data', () => {
    const turns: ChatMessage[] = Array.from({ length: 9 }, (_, i) => ({
      id: i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: i === 8 ? 'x'.repeat(2500) : `turn ${i}`,
      answer: i % 2 === 1 ? answer({ cards: [{ type: 'today', figures: [{ label: 'Waiting', value: '3' }] }] }) : null,
    }));
    turns[5] = { id: 5, role: 'assistant', text: '', answer: answer() };
    const history = historyFor(turns);
    expect(history).toHaveLength(6);
    expect(history.map((h) => h.text.slice(0, 6))).toEqual(['turn 2', 'turn 3', 'turn 4', 'turn 6', 'turn 7', 'xxxxxx']);
    expect(history.at(-1)?.text).toHaveLength(2000);
    expect(JSON.stringify(history)).not.toContain('Waiting');
    expect(Object.keys(history[0] ?? {}).sort()).toEqual(['role', 'text']);
    expect(historyFor([])).toEqual([]);
  });

  it('errors say what to do, and carry no detail', () => {
    expect(askErrorText(new ApiError(429, 'rate_limited'))).toMatch(/few minutes/);
    expect(askErrorText(new ApiError(400, 'invalid_request', 'invalid: question'))).toBe('That question could not be sent. Try shorter wording.');
    expect(askErrorText(new ApiError(500, 'boom', 'Maribel Quenby crashed it'))).toBe('Ask AI could not answer just now. Search still works.');
    expect(askErrorText(new Error('network down with a name'))).toBe('Ask AI could not answer just now. Search still works.');
    expect(greetingText('Maya Okafor')).toBe("Hi Maya — ask me anything, or tell me what to do. I'll always show you before anything is sent.");
    expect(greetingText('')).toBe("Hi — ask me anything, or tell me what to do. I'll always show you before anything is sent.");
  });
});

describe('the huddle card', () => {
  const body = {
    patients_today: 14,
    unconfirmed: [],
    insurance_unverified: [],
    high_value: [],
    unscheduled_treatment: [],
    balances: 3,
    medical_alerts: 2,
    open_doctor_minutes: 90,
    waitlist_matches: 1,
    prior_auth_outstanding: 0,
    referrals_outstanding: 4,
    incomplete_notes: { yesterday: 1, total: 5 },
    totals: { unconfirmed: 6, insurance_unverified: 2, high_value: 1, unscheduled_treatment: 7 },
    fill_the_open_time: [
      { provider_id: 'p1', provider_name: 'Dr. Vantor', provider_kind: 'dentist', block_kind: 'open', start: '13:05', end: '14:00', minutes: 55, call_first: null },
      { provider_id: 'p2', provider_name: null, provider_kind: 'hygienist', block_kind: 'open', start: '09:00', end: '10:00', minutes: 60, call_first: null },
    ],
  } as unknown as Parameters<typeof huddleLines>[0];

  it('shows the huddle\'s counts from its totals (before the cap of 20), and the gaps in 12-hour time', () => {
    const { figures, gaps } = huddleLines(body);
    expect(figures).toEqual([
      { label: 'Patients today', value: '14' },
      { label: 'To confirm', value: '6' },
      { label: 'Insurance to verify', value: '2' },
      { label: 'High value', value: '1' },
      { label: 'Treatment not scheduled', value: '7' },
      { label: 'Balances', value: '3' },
      { label: 'Medical alerts', value: '2' },
      { label: 'Open doctor minutes', value: '90' },
      { label: 'Waitlist matches', value: '1' },
      { label: 'Prior auth open', value: '0' },
      { label: 'Referrals open', value: '4' },
      { label: 'Notes to finish', value: '5' },
    ]);
    expect(gaps).toEqual([
      { label: '1:05 PM – 2:00 PM · Dr. Vantor', detail: '55 min' },
      { label: '9:00 AM – 10:00 AM · Open chair', detail: '60 min' },
    ]);
  });
});

describe('where the thread scrolls', () => {
  const msg = (id: number, role: 'user' | 'assistant', withAnswer: boolean): ChatMessage => ({ id, role, text: 'x', answer: withAnswer ? answer() : null });
  it('a new answer scrolls to its own top; a question, the shimmer or an error scrolls to the end', () => {
    expect(scrollTarget([msg(1, 'user', false), msg(2, 'assistant', true)], null, null)).toBe('answer');
    expect(scrollTarget([msg(1, 'user', false)], 'Reading today', null)).toBe('end');
    expect(scrollTarget([msg(1, 'user', false)], null, 'Ask AI could not answer just now.')).toBe('end');
    expect(scrollTarget([msg(1, 'user', false)], null, null)).toBe('end');
    expect(scrollTarget([], null, null)).toBe('end');
  });
});
