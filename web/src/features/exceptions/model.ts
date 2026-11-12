// What the exception card and its form decide, pure (FD-118). It reads only the fields of FD-54's `ExceptionView`: no
// check key, operations type, line id, action name or field name is written here, so a check added later needs no
// web code. Every value it returns is text for React to escape; nothing here is HTML.

import { serverNow } from '../../lib/clock';
import type { ActionField, ChecklistLine, ExceptionActionInfo, ExceptionSummary, ExceptionView, ItemPromise, LineState } from '@contracts';
import { promiseChip } from '../inbox/model';
import type { RunLine } from '../workflows/model';

// ───────── the checklist ─────────

/** Failed lines first, then those still being found out, then what is left to do, then what passed, then what does not apply. */
export const LINE_ORDER: readonly LineState[] = ['failed', 'pending', 'todo', 'ok', 'na'];

/** The lines in `LINE_ORDER`, each state in the order the view gave it. The array it is given is not changed. */
export function orderedChecklist(lines: readonly ChecklistLine[]): ChecklistLine[] {
  return LINE_ORDER.flatMap((state) => lines.filter((l) => l.state === state));
}

export type IconName = 'check' | 'cross' | 'clock' | 'dash';

/** A line's icon, its colour and the words a screen reader hears for it. `todo` is the amber clock with "To do". */
export function lineIcon(state: LineState): { icon: IconName; tone: 'success' | 'danger' | 'warning' | 'muted'; label: string } {
  switch (state) {
    case 'ok':
      return { icon: 'check', tone: 'success', label: 'Passed' };
    case 'failed':
      return { icon: 'cross', tone: 'danger', label: 'Failed' };
    case 'pending':
      return { icon: 'clock', tone: 'warning', label: 'Pending' };
    case 'todo':
      return { icon: 'clock', tone: 'warning', label: 'To do' };
    case 'na':
      return { icon: 'dash', tone: 'muted', label: 'Not applicable' };
  }
}

// ───────── the actions ─────────

/** The primary first; the others keep the view's order. */
export function orderedActions(actions: readonly ExceptionActionInfo[]): ExceptionActionInfo[] {
  return [...actions.filter((a) => a.primary), ...actions.filter((a) => !a.primary)];
}

export type Press = 'run' | 'confirm' | 'form';

/** What a click on an action does: runs it only when it takes no fields and has no confirm sentence; with fields it opens the form (which shows the sentence itself); with a sentence only, it asks first. */
export function pressPlan(a: Pick<ExceptionActionInfo, 'fields' | 'confirm'>): Press {
  if (a.fields.length > 0) return 'form';
  return a.confirm !== null ? 'confirm' : 'run';
}

// ───────── the form ─────────

export type Widget = 'text' | 'textarea' | 'select' | 'segmented' | 'multi' | 'date';
export type FormInput = Record<string, string | string[]>;
export interface PreviewRow {
  label: string;
  value: string;
}
export interface FormState {
  input: FormInput;
  /** the dry run's rows; null until one has run, and again after any edit */
  preview: PreviewRow[] | null;
}

/** An enum with up to this many options is a segmented control; more is a select. */
export const SEGMENTED_MAX = 4;
/** A text field that can hold more than this, or that can be drafted by the assistant, is a text area. */
const LONG_TEXT = 120;

export function widgetOf(f: ActionField): Widget {
  switch (f.type) {
    case 'text':
      return (f.max ?? 0) > LONG_TEXT || f.draft_action !== undefined ? 'textarea' : 'text';
    case 'enum':
      return (f.options?.length ?? 0) <= SEGMENTED_MAX ? 'segmented' : 'select';
    case 'multi':
      return 'multi';
    case 'date':
      return 'date';
  }
}

/** Every field at its default, or at nothing. */
export function initialInput(fields: readonly ActionField[]): FormInput {
  return Object.fromEntries(
    fields.map((f): [string, string | string[]] => {
      if (f.type === 'multi') return [f.name, Array.isArray(f.default) ? [...f.default] : []];
      return [f.name, typeof f.default === 'string' ? f.default : ''];
    }),
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What is wrong with one field's value, in words; null when nothing is. Empty optional fields are fine: they are left out of the request. */
export function fieldError(f: ActionField, value: string | string[]): string | null {
  const text = typeof value === 'string' ? value : '';
  const values = Array.isArray(value) ? value : text === '' ? [] : [text];
  const allowed = new Set((f.options ?? []).map((o) => o.value));
  switch (f.type) {
    case 'text':
      if (f.min !== undefined && f.min > 0 && text.length < f.min) return `At least ${f.min} characters`;
      if (f.max !== undefined && text.length > f.max) return `At most ${f.max} characters`;
      return null;
    case 'enum':
      return text !== '' && !allowed.has(text) ? 'Choose one of the options' : null;
    case 'multi':
      return values.some((v) => !allowed.has(v)) ? 'Choose from the options' : null;
    case 'date':
      return text !== '' && !DATE.test(text) ? 'Use a date' : null;
  }
}

export function formErrors(fields: readonly ActionField[], input: FormInput): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const e = fieldError(f, input[f.name] ?? (f.type === 'multi' ? [] : ''));
    if (e) errors[f.name] = e;
  }
  return errors;
}

/** The request for a dry run (Preview, Draft with AI) or the real one (Confirm: no `dry_run` at all). Empty fields are left out. */
export function requestBody(fields: readonly ActionField[], input: FormInput, dryRun: boolean): { input: Record<string, unknown>; dry_run?: true } {
  const sent: Record<string, unknown> = {};
  for (const f of fields) {
    const v = input[f.name];
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    sent[f.name] = v;
  }
  return dryRun ? { input: sent, dry_run: true } : { input: sent };
}

/** An edit changes the input and throws the preview away: Confirm needs a fresh Preview of exactly what will be sent. */
export function editField(s: FormState, name: string, value: string | string[]): FormState {
  return { input: { ...s.input, [name]: value }, preview: null };
}

/** A draft's text goes into the field whose button was pressed and no other; null when the draft held nothing for it. */
export function fillField(s: FormState, field: ActionField, fill: Record<string, string> | null): FormState | null {
  const text = fill !== null && Object.hasOwn(fill, field.name) ? fill[field.name] : undefined;
  return typeof text === 'string' ? editField(s, field.name, text) : null;
}

export const canConfirm = (s: FormState): boolean => s.preview !== null;

// ───────── answers ─────────

/** A refusal that means the card is out of date: it reloads the item. */
export const reloads = (code: string): boolean => code === 'busy' || code === 'state';

// ───────── the card's words ─────────

/** An operations item of a check starts its type with `exc_`. */
export const isExceptionItem = (opsType: string | null | undefined): boolean => typeof opsType === 'string' && opsType.startsWith('exc_');

export const doneLine = (v: Pick<ExceptionView, 'resolved' | 'state_label'>): string | null => (v.resolved ? `Done · ${v.state_label}` : null);

export const visitLine = (v: Pick<ExceptionView, 'visit'>): string | null => (v.visit ? `Visit ${v.visit.label}` : null);

/** The promise chip, as the thread header reads it. `promiseChip` ignores a promise's kind; an item's is its explicit due time. */
export function promiseOf(p: ItemPromise | null, now: Date = serverNow()): { text: string; tone: 'danger' | 'muted' } | null {
  return promiseChip(p ? { ...p, kind: 'due' } : null, now);
}

/** An open item as the diagram's drawer lists it (FD-45's `RunLine`): who, why and when the visit is, and how long is left. It opens in the inbox, where its card is. */
export function exceptionRow(s: ExceptionSummary, now: Date = serverNow()): RunLine {
  const text = [s.patient_name ? s.reason : null, s.visit_label ? `visit ${s.visit_label}` : null].filter(Boolean).join(' · ');
  return { name: s.patient_name ?? s.reason, href: `/inbox/${s.conversation_id}`, text, when: promiseOf(s.promise, now)?.text ?? '' };
}

// ───────── a tiny store ─────────

/** State a driver owns outside React, so a rule that lives in a click handler can be tested without a DOM. */
export interface Store<S> {
  get(): S;
  set(patch: Partial<S>): void;
  subscribe(fn: () => void): () => void;
}

export function createStore<S>(init: S): Store<S> {
  let state = init;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      listeners.forEach((fn) => fn());
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
