import type { ActionField, ChecklistLine, LineState } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import { ANNOTATE, ANNOTATE_FIELDS, FROB_RESOLVED, FROB_VIEW, NOW, POLISH, SIGN, TWIDDLE } from './fixtures';
import {
  canConfirm, createStore, doneLine, editField, exceptionRow, fieldError, fillField, formErrors, initialInput, isExceptionItem, lineIcon, orderedActions, orderedChecklist,
  pressPlan, promiseOf, reloads, requestBody, visitLine, widgetOf, type FormState,
} from './model';

// A demo jump: the browser says Mon Nov 9, 10:00 in Phoenix; the server is on Wed Nov 11, 10:00.
const serverTwoDaysAhead = (): void => {
  const browser = Date.parse('2026-11-09T17:00:00.000Z');
  vi.useFakeTimers();
  vi.setSystemTime(browser);
  noteServerTime('2026-11-11T17:00:00.000Z', browser);
};
afterEach(() => {
  vi.useRealTimers();
  resetServerTime();
});

const line = (id: string, state: LineState): ChecklistLine => ({ id, label: id, state, detail: null });
const field = (name: string): ActionField => ANNOTATE_FIELDS.find((f) => f.name === name) as ActionField;

describe('line icons and order', () => {
  it('failed lines first, then pending, todo, ok and na, each group in its own order', () => {
    const lines = [line('a_na', 'na'), line('b_ok', 'ok'), line('c_todo', 'todo'), line('d_failed', 'failed'), line('e_pending', 'pending'), line('f_ok', 'ok'), line('g_failed', 'failed')];
    expect(orderedChecklist(lines).map((l) => l.id)).toEqual(['d_failed', 'g_failed', 'e_pending', 'c_todo', 'b_ok', 'f_ok', 'a_na']);
    expect(lines.map((l) => l.id)[0]).toBe('a_na'); // the view's own array is not reordered
    // The invented check's view: the failing line moves above the ok one and the todo one.
    expect(orderedChecklist(FROB_VIEW.checklist).map((l) => l.id)).toEqual(['l_bad', 'l_todo', 'l_ok']);
  });

  it('a green check, red cross, amber clock or grey dash, each with a word for a screen reader', () => {
    expect(lineIcon('ok')).toEqual({ icon: 'check', tone: 'success', label: 'Passed' });
    expect(lineIcon('failed')).toEqual({ icon: 'cross', tone: 'danger', label: 'Failed' });
    expect(lineIcon('pending')).toEqual({ icon: 'clock', tone: 'warning', label: 'Pending' });
    expect(lineIcon('todo')).toEqual({ icon: 'clock', tone: 'warning', label: 'To do' });
    expect(lineIcon('na')).toEqual({ icon: 'dash', tone: 'muted', label: 'Not applicable' });
  });
});

describe('the primary is one-click only without fields', () => {
  it('runs in one click only with no fields and no confirm sentence', () => {
    expect(pressPlan(TWIDDLE)).toBe('run');
    expect(pressPlan(POLISH)).toBe('confirm');
    expect(pressPlan(ANNOTATE)).toBe('form');
    // Fields win over a confirm sentence: the form shows the sentence itself.
    expect(pressPlan(SIGN)).toBe('form');
  });

  it('puts the primary first and keeps the rest in the view\'s order', () => {
    expect(orderedActions(FROB_VIEW.actions).map((a) => a.name)).toEqual(['twiddle', 'polish', 'annotate']);
  });
});

describe('a check this app has never heard of renders from its view alone', () => {
  it('the form takes its widgets from the field types', () => {
    expect(widgetOf(field('note'))).toBe('textarea');
    expect(widgetOf(field('other'))).toBe('text');
    expect(widgetOf(field('tone'))).toBe('segmented');
    expect(widgetOf(field('queue'))).toBe('select');
    expect(widgetOf(field('tags'))).toBe('multi');
    expect(widgetOf(field('due'))).toBe('date');
  });

  it('every field starts at its default, and an empty one at nothing', () => {
    expect(initialInput(ANNOTATE_FIELDS)).toEqual({ note: '', other: '', tone: 'warm', queue: '', tags: ['y'], due: '2026-11-20' });
  });

  it('a request carries what was typed, leaves empty fields out, and a dry run says so', () => {
    const input = { ...initialInput(ANNOTATE_FIELDS), note: 'Call back' };
    expect(requestBody(ANNOTATE_FIELDS, input, true)).toEqual({ input: { note: 'Call back', tone: 'warm', tags: ['y'], due: '2026-11-20' }, dry_run: true });
    const real = requestBody(ANNOTATE_FIELDS, input, false);
    expect(real).toEqual({ input: { note: 'Call back', tone: 'warm', tags: ['y'], due: '2026-11-20' } });
    expect('dry_run' in real).toBe(false);
  });

  it('text lengths, options and dates are checked before anything is sent', () => {
    expect(fieldError(field('note'), 'ab')).toBe('At least 3 characters');
    expect(fieldError(field('note'), '')).toBe('At least 3 characters');
    expect(fieldError(field('note'), 'abc')).toBeNull();
    expect(fieldError(field('other'), '')).toBeNull();
    expect(fieldError(field('other'), 'x'.repeat(51))).toBe('At most 50 characters');
    expect(fieldError(field('tone'), 'loud')).toBe('Choose one of the options');
    expect(fieldError(field('tags'), ['x', 'z'])).toBe('Choose from the options');
    expect(fieldError(field('due'), 'next week')).toBe('Use a date');
    expect(formErrors(ANNOTATE_FIELDS, initialInput(ANNOTATE_FIELDS))).toEqual({ note: 'At least 3 characters' });
  });
});

describe('the form state', () => {
  const start = (): FormState => ({ input: initialInput(ANNOTATE_FIELDS), preview: [{ label: 'The item', value: 'Closes' }] });

  it('editing a field clears the preview, so Confirm needs a fresh one', () => {
    const s = start();
    expect(canConfirm(s)).toBe(true);
    const edited = editField(s, 'note', 'new words');
    expect(edited.input.note).toBe('new words');
    expect(edited.preview).toBeNull();
    expect(canConfirm(edited)).toBe(false);
    expect(canConfirm({ input: {}, preview: null })).toBe(false);
  });

  it('a draft fills its own field and no other, and clears the preview', () => {
    const s = start();
    const filled = fillField(s, field('note'), { note: 'Drafted text', other: 'NOT HERE', tone: 'brisk' });
    expect(filled).not.toBeNull();
    expect(filled?.input).toEqual({ ...s.input, note: 'Drafted text' });
    expect(filled?.preview).toBeNull();
  });

  it('a draft with nothing for its field leaves the form as it was', () => {
    expect(fillField(start(), field('note'), null)).toBeNull();
    expect(fillField(start(), field('note'), { other: 'x' })).toBeNull();
  });
});

describe('words and rules the card reads', () => {
  it('busy and state reload the view; the other refusals do not', () => {
    expect(['busy', 'state'].map(reloads)).toEqual([true, true]);
    expect(['invalid', 'unavailable', 'conflict', 'still_listed', 'not_found', 'network'].map(reloads)).toEqual([false, false, false, false, false, false]);
  });

  it('only an operations type that starts exc_ is an exception item', () => {
    expect(isExceptionItem('exc_frobnicate')).toBe(true);
    expect(isExceptionItem('manual')).toBe(false);
    expect(isExceptionItem('xexc_')).toBe(false);
    expect(isExceptionItem(null)).toBe(false);
  });

  it('a resolved view reads Done with its state, an open one reads nothing', () => {
    expect(doneLine(FROB_RESOLVED)).toBe('Done · Polished');
    expect(doneLine(FROB_VIEW)).toBeNull();
    expect(visitLine(FROB_VIEW)).toBe('Visit Thu 8:00 AM');
    expect(visitLine({ ...FROB_VIEW, visit: null })).toBeNull();
  });

  it('the promise chip counts down as the thread header does', () => {
    expect(promiseOf(null, NOW)).toBeNull();
    expect(promiseOf({ due_at: '2026-11-12T19:00:00.000Z', state: 'on_track', business_minutes_left: 120 }, NOW)).toEqual({ text: '2h left', tone: 'muted' });
    expect(promiseOf({ due_at: '2026-11-12T19:00:00.000Z', state: 'at_risk', business_minutes_left: 25 }, NOW)).toEqual({ text: '25m left', tone: 'danger' });
    expect(promiseOf({ due_at: '2026-11-12T15:00:00.000Z', state: 'breached', business_minutes_left: null }, NOW)).toEqual({ text: 'Overdue', tone: 'danger' });
  });

  it('a store tells its listeners and keeps the latest state', () => {
    const s = createStore({ a: 1, b: 2 });
    let heard = 0;
    const off = s.subscribe(() => (heard += 1));
    s.set({ a: 5 });
    expect(s.get()).toEqual({ a: 5, b: 2 });
    off();
    s.set({ b: 9 });
    expect(heard).toBe(1);
  });
});

describe('an open item as a drawer row', () => {
  const item = { conversation_id: 12, check: 'frobnicate', check_label: 'Frobnicate', reason: 'Doohickey is crooked', patient_name: 'Zephyra Quill', visit_label: 'Thu 8:00 AM', promise: { due_at: '2026-11-12T19:00:00.000Z', state: 'at_risk' as const, business_minutes_left: 25 }, created_at: '2026-11-12T10:00:00.000Z', primary: null };

  it('names the patient, links the item, and says why, when the visit is and how long is left', () => {
    expect(exceptionRow(item, NOW)).toEqual({ name: 'Zephyra Quill', href: '/inbox/12', text: 'Doohickey is crooked · visit Thu 8:00 AM', when: '25m left' });
  });

  it('an item with no patient is named by its reason, and one with no promise has no time', () => {
    expect(exceptionRow({ ...item, patient_name: null, visit_label: null, promise: null }, NOW)).toEqual({ name: 'Doohickey is crooked', href: '/inbox/12', text: '', when: '' });
  });
});

describe('the server clock in an exception card', () => {
  it("the card's due chip and the drawer rows read the server's day", () => {
    serverTwoDaysAhead();
    // Due at 3:00 PM on the server's today: a bare clock, where the browser's Monday would say a weekday.
    const promise = { due_at: '2026-11-11T22:00:00.000Z', state: 'on_track' as const, business_minutes_left: null };
    expect(promiseOf(promise)).toEqual({ text: 'Due 3:00 PM', tone: 'muted' });
    const row = { conversation_id: 12, check: 'frobnicate', check_label: 'Frobnicate', reason: 'Doohickey is crooked', patient_name: 'Zephyra Quill', visit_label: null, promise, created_at: '2026-11-11T10:00:00.000Z', primary: null };
    expect(exceptionRow(row).when).toBe('Due 3:00 PM');
  });
});
