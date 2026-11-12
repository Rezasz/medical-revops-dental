// The cadence editor's logic (spec §11 "Workflow editing", FD-46), pure: the draft's reducer, the SMS counter, the
// caret insert, the server's issues as plain sentences, and what a save sends. No component, no clock, no fetch.

import { serverNow } from '../../lib/clock';
import { relativeTime } from './model';
import { EXIT_CONDITIONS, type CadenceLive, type CadenceSettings, type CadenceStep, type ExitCondition, type ParamField, type SettingsIssue, type StepTiming } from '@contracts';

/** What the form edits: the workflow's name and description beside its settings. */
export interface Draft {
  name: string;
  description: string;
  settings: CadenceSettings;
}

export type DraftAction =
  | { type: 'step.add'; kind: CadenceStep['kind']; /** the assistant step's scenario */ scenario_key?: string; /** the task step's team */ team_key?: string }
  | { type: 'step.remove'; id: string }
  /** swaps timing with its neighbour; ids and texts stay with their steps */
  | { type: 'step.move'; id: string; dir: -1 | 1 }
  | { type: 'step.set'; id: string; patch: Partial<CadenceStep> }
  | { type: 'params.set'; name: string; value: number | string | string[] }
  | { type: 'exit.toggle'; exit: ExitCondition }
  | { type: 'exhausted.set'; value: CadenceSettings['on_exhausted'] }
  | { type: 'cap.set'; value: number }
  | { type: 'meta.set'; name?: string; description?: string }
  | { type: 'reset'; to: Draft };

// FD-44's bounds: 1-12 steps, a day from -365 to 365 or hours from 0 to 720, a cap from 1 to 500.
export const MAX_STEPS = 12;
export const DAY_MAX = 365;
export const HOURS_MAX = 720;
export const CAP_MIN = 1;
export const CAP_MAX = 500;
/** "Add step" makes a step this many days after the last. */
const ADD_GAP_DAYS = 14;
/** The blank text a new step starts with: it carries the STOP line every text needs (the server's blank cadence says the same). */
export const DEFAULT_TEXT = 'Hi {first_name}, this is {practice_name}. Reply to this message, or STOP to opt out.';
const DEFAULT_TASK_TITLE = 'Follow up with the patient';

const offsetOf = (t: StepTiming): number => ('day' in t ? t.day : t.hours);

/** The lowest unused `s<n>`, so an id is never reused while it is in the list. */
export function nextStepId(steps: CadenceStep[]): string {
  const used = new Set(steps.map((s) => s.id));
  let n = 1;
  while (used.has(`s${n}`)) n += 1;
  return `s${n}`;
}

/** The timing 14 days after the last step (hours: 14 days of hours), at its time of day; never past the bound. */
function nextTiming(last: CadenceStep | undefined): StepTiming {
  if (!last) return { day: 0 };
  const t = last.timing;
  if ('hours' in t) return { hours: Math.min(HOURS_MAX, t.hours + ADD_GAP_DAYS * 24) };
  return { day: Math.min(DAY_MAX, t.day + ADD_GAP_DAYS), ...(t.at !== undefined ? { at: t.at } : {}) };
}

/** Whether "Add step" has room: under 12 steps, and an offset after the last that is still inside its bound. */
export function canAddStep(d: Draft): boolean {
  const steps = d.settings.steps;
  if (steps.length >= MAX_STEPS) return false;
  const last = steps[steps.length - 1];
  if (!last) return true;
  return 'hours' in last.timing ? last.timing.hours < HOURS_MAX : last.timing.day < DAY_MAX;
}

type Base = { id: string; timing: StepTiming; label?: string };
type Make = { text: string; es?: string; channel: 'sms' | 'email' | 'preferred'; scenario_key?: string; team_key?: string; title?: string };

/** A step of `kind` on `base`, from the text and settings a step of another kind (or a blank) carries. */
function make(kind: CadenceStep['kind'], base: Base, m: Make): CadenceStep {
  const es = m.es !== undefined && m.es !== '' ? { template_es: m.es } : {};
  switch (kind) {
    case 'message':
      return { ...base, kind, channel: m.channel, template: m.text, ...es };
    case 'assistant':
      return { ...base, kind, channel: m.channel, scenario_key: m.scenario_key ?? '', template: m.text, ...es };
    case 'call':
      return { ...base, kind, fallback: { template: m.text, ...es } };
    case 'task':
      return { ...base, kind, team_key: m.team_key ?? '', title: m.title ?? DEFAULT_TASK_TITLE };
  }
}

/** What a step says now, as the starting point when its kind changes. */
function carry(step: CadenceStep): Make {
  switch (step.kind) {
    case 'message':
      return { text: step.template, ...(step.template_es !== undefined ? { es: step.template_es } : {}), channel: step.channel };
    case 'assistant':
      return { text: step.template, ...(step.template_es !== undefined ? { es: step.template_es } : {}), channel: step.channel, scenario_key: step.scenario_key };
    case 'call':
      return { text: step.fallback.template, ...(step.fallback.template_es !== undefined ? { es: step.fallback.template_es } : {}), channel: 'sms' };
    case 'task':
      return { text: DEFAULT_TEXT, channel: 'sms', team_key: step.team_key, title: step.title };
  }
}

const withSteps = (d: Draft, steps: CadenceStep[]): Draft => ({ ...d, settings: { ...d.settings, steps } });

export function reduceDraft(d: Draft, a: DraftAction): Draft {
  const steps = d.settings.steps;
  switch (a.type) {
    case 'step.add': {
      if (!canAddStep(d)) return d;
      const base: Base = { id: nextStepId(steps), timing: nextTiming(steps[steps.length - 1]) };
      const blank: Make = { text: DEFAULT_TEXT, channel: 'sms', ...(a.scenario_key !== undefined ? { scenario_key: a.scenario_key } : {}), ...(a.team_key !== undefined ? { team_key: a.team_key } : {}) };
      return withSteps(d, [...steps, make(a.kind, base, blank)]);
    }
    case 'step.remove':
      // The last step stays: a cadence has 1 to 12.
      return steps.length <= 1 || !steps.some((s) => s.id === a.id) ? d : withSteps(d, steps.filter((s) => s.id !== a.id));
    case 'step.move': {
      const i = steps.findIndex((s) => s.id === a.id);
      const j = i + a.dir;
      const here = steps[i];
      const there = steps[j];
      if (i < 0 || !here || !there) return d;
      // The steps trade timings and places; each keeps its id and its texts, so the offsets stay in order.
      const next = [...steps];
      next[j] = { ...here, timing: there.timing } as CadenceStep;
      next[i] = { ...there, timing: here.timing } as CadenceStep;
      return withSteps(d, next);
    }
    case 'step.set': {
      const i = steps.findIndex((s) => s.id === a.id);
      const step = steps[i];
      if (!step) return d;
      const { kind, ...rest } = a.patch;
      let current: CadenceStep = step;
      if (kind !== undefined && kind !== step.kind) {
        const base: Base = { id: step.id, timing: step.timing, ...(step.label !== undefined ? { label: step.label } : {}) };
        current = make(kind, base, carry(step));
      }
      const next = [...steps];
      next[i] = { ...current, ...rest } as CadenceStep;
      return withSteps(d, next);
    }
    case 'params.set':
      return { ...d, settings: { ...d.settings, audience: { ...d.settings.audience, params: { ...d.settings.audience.params, [a.name]: a.value } } } };
    case 'exit.toggle': {
      const on = new Set(d.settings.exit_on);
      if (on.has(a.exit)) on.delete(a.exit);
      else on.add(a.exit);
      return { ...d, settings: { ...d.settings, exit_on: EXIT_CONDITIONS.filter((e) => on.has(e)) } };
    }
    case 'exhausted.set':
      return { ...d, settings: { ...d.settings, on_exhausted: a.value } };
    case 'cap.set':
      return { ...d, settings: { ...d.settings, daily_cap: Math.min(CAP_MAX, Math.max(CAP_MIN, Math.round(a.value))) } };
    case 'meta.set':
      return { ...d, ...(a.name !== undefined ? { name: a.name } : {}), ...(a.description !== undefined ? { description: a.description } : {}) };
    case 'reset':
      return a.to;
  }
}

// ───────── texts ─────────

/** GSM-7's extension characters take two places in a text. */
const GSM_EXTENSION = new Set('^{}\\[~]|');

/**
 * How many texts a message takes. Plain text is 160 characters (153 a part when it takes more than one); anything
 * outside printable ASCII (an accent, an emoji) makes it Unicode: 70, then 67. Deliberately cautious: a few accented
 * letters the phone networks keep in the 160 set (é) are counted as Unicode, so the count is never under the real one.
 */
export function smsSegments(text: string): { segments: number; perSegment: 153 | 160 | 67 | 70; unicode: boolean } {
  let unicode = false;
  let plain = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) as number;
    if (c === 10 || c === 13) plain += 1;
    else if (c < 32 || c > 126) unicode = true;
    else plain += GSM_EXTENSION.has(ch) ? 2 : 1;
  }
  const units = unicode ? text.length : plain;
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  const segments = units === 0 ? 0 : units <= single ? 1 : Math.ceil(units / multi);
  return { segments, perSegment: segments <= 1 ? single : multi, unicode };
}

/** "142 · 1 text", "200 · 2 texts": the length the networks count, then the texts it takes. */
export function counterText(text: string): string {
  const { segments, unicode } = smsSegments(text);
  const units = unicode ? text.length : [...text].reduce((n, ch) => n + (GSM_EXTENSION.has(ch) ? 2 : 1), 0);
  return `${units} · ${segments} ${segments === 1 ? 'text' : 'texts'}`;
}

/** `{field}` put into `text` at `caret` (a caret outside the text is the nearest end); the caret lands after it. */
export function insertField(text: string, caret: number, field: string): { text: string; caret: number } {
  const at = Math.min(text.length, Math.max(0, caret));
  const token = `{${field}}`;
  return { text: `${text.slice(0, at)}${token}${text.slice(at)}`, caret: at + token.length };
}

// ───────── time ─────────

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** "30 days before the due date", "On the due date", "14 days after the due date"; hours: "At the enquiry", "2 hours after the enquiry". */
export function timingWords(t: StepTiming, anchor: 'date' | 'instant', anchorLabel: string): string {
  if ('hours' in t) return t.hours === 0 ? `At ${anchorLabel}` : `${plural(t.hours, 'hour')} after ${anchorLabel}`;
  void anchor;
  if (t.day === 0) return `On ${anchorLabel}`;
  return t.day < 0 ? `${plural(-t.day, 'day')} before ${anchorLabel}` : `${plural(t.day, 'day')} after ${anchorLabel}`;
}

/** The practice's send window, 8:00 AM to 7:00 PM; a step set later than 18:45 or earlier than 08:00 waits for it. */
const WINDOW_FROM = '08:00';
const WINDOW_TO = '18:45';
export function windowWarning(at: string | undefined): string | null {
  if (at === undefined) return null;
  return at < WINDOW_FROM || at > WINDOW_TO ? 'Waits for the send window (8:00 AM–7:00 PM)' : null;
}

// ───────── what the server refused ─────────

export interface IssueContext {
  /** a guardrail card's title by id (GET /api/guardrails); the id reads when there is none */
  cardTitles?: Record<string, string>;
  /** the audience's fields and the draft's values, to name the one that is out of range */
  params?: ParamField[];
  values?: Record<string, number | string | string[]>;
  limit?: number;
  empty?: boolean;
  label?: string;
  min?: number;
  max?: number;
}

const GENERIC = 'Check this field.';

/** One issue as a plain sentence. */
export function issueText(i: SettingsIssue, o: IssueContext = {}): string {
  switch (i.code) {
    case 'unknown_placeholder':
      return `${i.field ? `{${i.field}}` : 'That'} isn't a field you can use here. Use the chips above the text.`;
    case 'stop_line_required':
      return "Texts must say how to opt out, e.g. 'Reply STOP to opt out.'";
    case 'template_flagged': {
      const title = i.card ? (o.cardTitles?.[i.card] ?? i.card) : null;
      return `${title ? `The ${title} guardrail` : 'A guardrail'} would hold this text. Remove prices, diagnoses or names of staff speaking.`;
    }
    case 'too_long':
      return o.empty ? 'Write the message.' : o.limit !== undefined ? `Too long: ${o.limit} characters at most.` : 'Too long.';
    case 'offsets_order':
      return 'Steps must be in time order.';
    case 'out_of_range':
      return o.label !== undefined && o.min !== undefined && o.max !== undefined ? `${o.label} must be between ${o.min} and ${o.max}.` : GENERIC;
    default:
      return GENERIC;
  }
}

const TEXT_FIELDS = new Set(['template', 'template_es']);
const SMS_MAX = 480;
const EMAIL_MAX = 4000;
const SUBJECT_MAX = 120;

type Where = { scope: string; field: string; step: CadenceStep | null; rest: string[] };

/** Where an issue's path points: the step it names (by id, not position), the audience, or the form in general. */
function locate(i: SettingsIssue, steps: CadenceStep[]): Where {
  const [head, second, ...tail] = i.path.split('.');
  if (head === 'steps') {
    const step = steps[Number(second)];
    if (step) {
      // A call step keeps its text under `fallback`.
      const parts = tail[0] === 'fallback' ? tail.slice(1) : tail;
      return { scope: step.id, field: parts[0] ?? 'step', step, rest: parts.slice(1) };
    }
    return { scope: 'general', field: 'steps', step: null, rest: [] };
  }
  if (head === 'audience') return { scope: 'audience', field: second ?? 'audience', step: null, rest: tail };
  return { scope: 'general', field: head ?? 'settings', step: null, rest: [] };
}

function textOf(step: CadenceStep, field: string): string {
  if (step.kind === 'task') return '';
  const texts = step.kind === 'call' ? step.fallback : step;
  if (field === 'template_es') return texts.template_es ?? '';
  if (field === 'subject') return 'subject' in step ? (step.subject ?? '') : '';
  return texts.template;
}

/** The sentence for an issue, with the limit and the range its place gives it. */
function sentence(i: SettingsIssue, at: Where, o: IssueContext): string {
  if (i.code === 'too_long' && at.step && (TEXT_FIELDS.has(at.field) || at.field === 'subject')) {
    const limit = at.field === 'subject' ? SUBJECT_MAX : at.step.kind !== 'task' && 'channel' in at.step && at.step.channel === 'email' ? EMAIL_MAX : SMS_MAX;
    return issueText(i, { ...o, limit, empty: textOf(at.step, at.field).length < 1 });
  }
  if (i.code === 'out_of_range') {
    if (at.scope === 'general' && at.field === 'daily_cap') return issueText(i, { ...o, label: 'The daily cap', min: CAP_MIN, max: CAP_MAX });
    if (at.step && at.field === 'timing') {
      const hours = 'hours' in at.step.timing;
      return issueText(i, { ...o, label: hours ? 'The hours' : 'The day', min: hours ? 0 : -DAY_MAX, max: hours ? HOURS_MAX : DAY_MAX });
    }
    if (at.scope === 'audience' && at.field === 'params') {
      const out = (o.params ?? []).filter((p) => {
        const v = o.values?.[p.name];
        return typeof v === 'number' && p.min !== undefined && p.max !== undefined && (v < p.min || v > p.max);
      });
      if (out.length > 0) return out.map((p) => `${p.label} must be between ${p.min} and ${p.max}.`).join(' ');
      return 'Check the audience settings.';
    }
  }
  return issueText(i, o);
}

/** The issues by the step they belong to (its id), `audience` or `general`, each as a plain sentence in the order given. */
export function issuesByStep(issues: SettingsIssue[], steps: CadenceStep[], o: IssueContext = {}): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const i of issues) {
    const at = locate(i, steps);
    (out[at.scope] ??= []).push(sentence(i, at, o));
  }
  return out;
}

/** The same sentences under the field they point at: `s2:template`, `s4:timing`, `audience:params`, `general:daily_cap`. */
export function issuesByField(issues: SettingsIssue[], steps: CadenceStep[], o: IssueContext = {}): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const i of issues) {
    const at = locate(i, steps);
    (out[`${at.scope}:${at.field}`] ??= []).push(sentence(i, at, o));
  }
  return out;
}

/** The order check the form can make as you type: a step whose offset is not after the one before it. */
export function orderIssues(steps: CadenceStep[]): SettingsIssue[] {
  const out: SettingsIssue[] = [];
  steps.forEach((s, i) => {
    const prev = steps[i - 1];
    if (prev && offsetOf(s.timing) <= offsetOf(prev.timing)) out.push({ path: `steps.${i}.timing`, code: 'offsets_order' });
  });
  return out;
}

// ───────── saving ─────────

/** The settings as a save sends them: nothing the form did not show (no subject on an SMS step, no empty Spanish text). */
function cleaned(settings: CadenceSettings): CadenceSettings {
  const steps = settings.steps.map((s): CadenceStep => {
    if (s.kind === 'task' || s.kind === 'call') {
      const { label, ...rest } = s;
      const base = { ...rest, ...(label?.trim() ? { label: label.trim() } : {}) } as CadenceStep;
      if (base.kind !== 'call') return base;
      const { template_es, ...fallback } = base.fallback;
      return { ...base, fallback: template_es ? { ...fallback, template_es } : fallback };
    }
    const { subject, template_es, label, ...rest } = s;
    return { ...rest, ...(label?.trim() ? { label: label.trim() } : {}), ...(template_es ? { template_es } : {}), ...(subject && s.channel !== 'sms' ? { subject } : {}) };
  });
  return { ...settings, steps };
}

/** The PUT body: the cleaned settings; the name and description only when the form changed them; the token when there is one. */
export function saveBody(saved: Draft, draft: Draft, token?: string): { settings: CadenceSettings; name?: string; description?: string; preview_token?: string } {
  return {
    settings: cleaned(draft.settings),
    ...(draft.name !== saved.name ? { name: draft.name } : {}),
    ...(draft.description !== saved.description ? { description: draft.description } : {}),
    ...(token !== undefined ? { preview_token: token } : {}),
  };
}

/** A value with its keys in order, so two drafts that say the same compare equal. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

const forCompare = (d: Draft): unknown => ({ name: d.name, description: d.description, settings: { ...cleaned(d.settings), exit_on: [...d.settings.exit_on].sort() } });

/** Dirty only when a save would change something: the draft against what was saved, compared by content. */
export function isDirty(saved: Draft, draft: Draft): boolean {
  return canon(forCompare(saved)) !== canon(forCompare(draft));
}


// ───────── the form around the draft ─────────

/** The live counts for the draft's diagram: the live answer's own, with the steps cut to ids in both the saved settings and the draft. */
export function liveForDraft(live: CadenceLive | null, saved: CadenceSettings, draft: CadenceSettings): CadenceLive | null {
  if (!live) return null;
  const keep = new Set(saved.steps.map((s) => s.id));
  const now = new Set(draft.steps.map((s) => s.id));
  return { ...live, steps: live.steps.filter((s) => keep.has(s.step_id) && now.has(s.step_id)) };
}

/** The step a `?step=` value names, or null for one that is not in the list (it is ignored). */
export function focusTarget(step: string | null, steps: CadenceStep[]): string | null {
  return step !== null && steps.some((s) => s.id === step) ? step : null;
}

/** The card the first issue belongs to: a step's id, `audience` or `general`; null when there is none. */
export function firstIssueTarget(issues: SettingsIssue[], steps: CadenceStep[]): string | null {
  const first = issues[0];
  return first ? locate(first, steps).scope : null;
}

/** The fields a step card shows; an issue on any other field of the step is listed under `other`. */
export const STEP_FIELDS = ['label', 'timing', 'kind', 'channel', 'template', 'template_es', 'subject', 'scenario_key', 'team_key', 'title'] as const;

/** One step's errors by the field they point at (from `issuesByField`), the unplaced ones under `other`. */
export function stepErrors(byField: Record<string, string[]>, stepId: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, sentences] of Object.entries(byField)) {
    const [scope, field = ''] = key.split(':');
    if (scope !== stepId) continue;
    const at = (STEP_FIELDS as readonly string[]).includes(field) ? field : 'other';
    (out[at] ??= []).push(...sentences);
  }
  return out;
}

/** The issues in a 400 `invalid_settings` body (an ApiError's body), or none for anything else. */
export function issuesOf(body: unknown): SettingsIssue[] {
  if (typeof body !== 'object' || body === null || (body as { error?: unknown }).error !== 'invalid_settings') return [];
  const issues = (body as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return [];
  return issues.filter((i): i is SettingsIssue => typeof i === 'object' && i !== null && typeof (i as { path?: unknown }).path === 'string' && typeof (i as { code?: unknown }).code === 'string');
}

/**
 * The scenario Select's options. A key the list no longer has stays selected as "Missing scenario" (the web neither drops
 * it nor blocks the save: the server decides). Until the list loads nothing is judged missing.
 */
export function scenarioOptions(list: { key: string; title: string }[] | null, current: string): { options: { value: string; label: string }[]; missing: boolean } {
  if (list === null) return { options: current ? [{ value: current, label: current }] : [], missing: false };
  const options = list.map((s) => ({ value: s.key, label: s.title }));
  if (current === '') return { options: [{ value: '', label: 'Pick a scenario' }, ...options], missing: false };
  if (list.some((s) => s.key === current)) return { options, missing: false };
  return { options: [{ value: current, label: 'Missing scenario' }, ...options], missing: true };
}

const FIELD_LABELS: Record<string, string> = { first_name: 'First name', practice_name: 'Practice name', practice_phone: 'Practice phone', human_name: 'Contact first name' };

/** A placeholder chip's words: "First name" for `first_name`. */
export function fieldLabel(field: string): string {
  const words = FIELD_LABELS[field] ?? field.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What leaving asks when the form has unsaved changes; `ask` is the browser's confirm. True means the person may go. */
export function confirmLeave(dirty: boolean, ask: (message: string) => boolean): boolean {
  return !dirty || ask(LEAVE_PROMPT);
}
export const LEAVE_PROMPT = 'Discard your changes?';

/** "Version 3 · saved 2 h ago by Sam Rivera": under the form. */
export function versionLine(version: number, savedAt: string, by: string | null, now: Date = serverNow()): string {
  return `Version ${version} · saved ${relativeTime(savedAt, now)}${by ? ` by ${by}` : ''}`;
}

/** How a save goes: a workflow that is on is previewed first and saved with the preview's token; an off one is saved at once. */
export function savePath(status: 'on' | 'off'): 'review' | 'direct' {
  return status === 'on' ? 'review' : 'direct';
}

/** A direct save the server turned back because the workflow is on now, or because the numbers moved: it goes to the review dialog. */
export function opensReview(code: string): boolean {
  return code === 'preview_required' || code === 'preview_stale';
}

/** The PUT body for a reviewed save: always carries the token of the preview the person read. */
export function confirmBody(saved: Draft, draft: Draft, preview: { token: string }): ReturnType<typeof saveBody> {
  return saveBody(saved, draft, preview.token);
}
