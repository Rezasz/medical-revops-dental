// The Playground's trace as the page shows it (FD-34): one line per step, each step's bar on the turn's timeline, and
// the header's facts. Pure: the details are read as FD-30's engine writes them, and anything unexpected still makes a
// line (the step's label) rather than an error.

import type { PlaygroundTurn, TurnStep } from '@contracts';
import { STEP_LABELS } from './labels';

type Detail = Record<string, unknown>;

const REPLY_CHARS = 80;

const detailOf = (s: TurnStep): Detail => (typeof s.detail === 'object' && s.detail !== null && !Array.isArray(s.detail) ? (s.detail as Detail) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const join = (...parts: (string | null | undefined | false)[]): string => parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' · ');

/** front_office → Front office */
export const teamName = (key: string): string => {
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const KNOWLEDGE_LOOKUP = 'knowledge_lookup';

/** The documents a knowledge lookup's answer came from, each once, in the order the model read them (FD-39). */
function docsIn(d: Detail): { id: number; title: string }[] {
  if (d.name !== KNOWLEDGE_LOOKUP) return [];
  const result = typeof d.result === 'object' && d.result !== null ? (d.result as Detail) : {};
  const value = result.ok === true && typeof result.value === 'object' && result.value !== null ? (result.value as Detail) : {};
  const docs: { id: number; title: string }[] = [];
  for (const r of Array.isArray(value.results) ? value.results : []) {
    if (typeof r !== 'object' || r === null) continue;
    const { doc_id: id, title } = r as Detail;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || typeof title !== 'string' || docs.some((x) => x.id === id)) continue;
    docs.push({ id, title });
  }
  return docs;
}

/** The documents a knowledge_lookup step read, each once; none for any other step. */
export function knowledgeDocs(s: TurnStep): { id: number; title: string }[] {
  return s.kind === 'action' ? docsIn(detailOf(s)) : [];
}

function actionLine(d: Detail): string {
  const name = str(d.name) ?? 'action';
  const refused = str(d.refused);
  if (refused) return `${name} · refused (${refused})`;
  const result = typeof d.result === 'object' && d.result !== null ? (d.result as Detail) : {};
  if (result.ok !== true) return `${name} → ${str(result.error) ?? 'failed'}`;
  if (name === KNOWLEDGE_LOOKUP) {
    const docs = docsIn(d);
    return `${name} → ${docs.length > 0 ? docs.map((x) => x.title).join(', ') : 'no passages'}`;
  }
  const value = typeof result.value === 'object' && result.value !== null ? (result.value as Detail) : {};
  if (Array.isArray(value.options)) return `${name} → ${value.options.length} ${value.options.length === 1 ? 'option' : 'options'}`;
  const booked = (value.booked ?? value.moved) as Detail | undefined;
  const label = booked ? str(booked.label) : null;
  if (label) return `${name} → ${value.booked ? 'booked' : 'moved to'} ${label}`;
  // FD-69's hold_slot: { held: { label, expires_at? }, dry_run? }.
  const held = typeof value.held === 'object' && value.held !== null ? str((value.held as Detail).label) : null;
  if (held) return `${name} → held ${held}${value.dry_run === true ? ' · dry run' : ''}`;
  return `${name} → ok`;
}

function replyLine(d: Detail): string {
  if (str(d.dropped)) return 'Dropped · staff wrote first';
  if (d.draft === true) {
    const n = Array.isArray(d.proposed) ? d.proposed.length : 0;
    return `Draft for staff · ${n} proposed ${n === 1 ? 'action' : 'actions'}`;
  }
  const text = oneLine(str(d.text) ?? '');
  const short = text.length > REPLY_CHARS ? `${text.slice(0, REPLY_CHARS - 1)}…` : text;
  return join(str(d.source), short) || STEP_LABELS.reply.label;
}

function flagsOn(flags: unknown): string[] {
  if (typeof flags !== 'object' || flags === null) return [];
  return Object.entries(flags as Detail)
    .filter(([, v]) => v === true)
    .map(([k]) => k);
}

/** One line for a step, e.g. "Identified as Jane Doe · verified", "find_slots → 3 options", "money · Billing · paused". */
export function summarize(s: TurnStep, ctx: { patientName: string | null }): string {
  const d = detailOf(s);
  switch (s.kind) {
    case 'identified': {
      const tier = str(d.tier) ?? 'unknown';
      if (d.identify === false) return 'Not identified · assistant off';
      if (tier === 'verified') return ctx.patientName ? `Identified as ${ctx.patientName} · verified` : 'Identified · verified';
      return `No patient on file · ${tier}`;
    }
    case 'guard_in':
      return join(str(d.key), str(d.via), str(d.lang)) || STEP_LABELS.guard_in.label;
    case 'responder':
      return `${str(d.key) ?? 'A responder'} answered`;
    case 'classified': {
      const error = str(d.error);
      if (error) return `Classifier failed · ${error}`;
      const flags = flagsOn(d.flags);
      return join(str(d.scenario_key) ?? 'No scenario', str(d.confidence), str(d.language), flags.length > 0 && `flags: ${flags.join(', ')}`);
    }
    case 'policy': {
      if (str(d.skipped)) return `Skipped · ${str(d.skipped)}`;
      if (d.opt_out === 'record') return join('Opt-out recorded', str(d.channel));
      if (d.opt_in === 'record') return join('Opt-in recorded', str(d.channel));
      if (d.media_only === true) return 'Media only';
      if (d.via === 'language') return `human · language ${str(d.language) ?? 'other'}`;
      return join(str(d.policy), str(d.scenario_key), str(d.via) && `via ${str(d.via)}`) || STEP_LABELS.policy.label;
    }
    case 'action':
      return actionLine(d);
    case 'completion':
      return `Picked an offered time → ${str(d.action) ?? 'action'}`;
    case 'reply':
      return replyLine(d);
    case 'guard_out': {
      if (d.blocked !== true) return 'Clean';
      const hits = Array.isArray(d.hits) ? d.hits.map((h) => str((h as Detail).key)).filter((k): k is string => k !== null) : [];
      const named = [...new Set([...hits, ...flagsOn(d.flags)])];
      return join('Blocked', named.join(', '));
    }
    case 'gate': {
      const outcome = str(d.outcome) ?? 'unknown';
      const confirms = str(d.confirms) && `confirms ${str(d.confirms)}`;
      return outcome === 'dry_run' ? join('Dry run · not sent', confirms) : join(outcome, str(d.reason), confirms);
    }
    case 'handoff': {
      const via = str(d.via) ?? 'handoff';
      return join(via.startsWith('card:') ? via.slice('card:'.length) : via, str(d.team) && teamName(str(d.team) as string), d.paused === true ? 'paused' : 'not paused');
    }
    case 'error':
      return `Error · ${str(d.error) ?? 'unknown'}`;
  }
}

export interface TimelineRow {
  index: number;
  step: TurnStep;
  from_ms: number;
  to_ms: number;
  /** where the bar starts and how wide it is, as percentages of the turn */
  start_pct: number;
  width_pct: number;
}

const pct = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/** Each step's bar: from its own time to the next step's, and the last one to the turn's end. */
export function timeline(turn: Pick<PlaygroundTurn, 'steps' | 'latency_ms'>): TimelineRow[] {
  const last = turn.steps.at(-1)?.at_ms ?? 0;
  const end = Math.max(turn.latency_ms, last);
  return turn.steps.map((step, index) => {
    const next = turn.steps[index + 1];
    const from = step.at_ms;
    const to = Math.max(from, next ? next.at_ms : end);
    return { index, step, from_ms: from, to_ms: to, start_pct: pct(from, end), width_pct: pct(to - from, end) };
  });
}

export interface TraceHeader {
  outcome: PlaygroundTurn['outcome'];
  /** the matched scenario's title (its key when the title is not known); null when none matched */
  scenario: string | null;
  confidence: string | null;
  reason: string | null;
  policy: string | null;
  language: string | null;
  latency: string;
  tokens: string | null;
}

export function latencyText(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The header above the steps: the outcome, what the classifier matched (or the card that fired) and why, the policy, latency and tokens. */
export function traceHeader(turn: PlaygroundTurn, titles: Record<string, string>): TraceHeader {
  const classified = turn.steps.find((s) => s.kind === 'classified' && str(detailOf(s).error) === null);
  const c = classified ? detailOf(classified) : {};
  const policyStep = turn.steps.find((s) => s.kind === 'policy' && str(detailOf(s).policy) !== null);
  const key = turn.scenario_key ?? str(c.scenario_key);
  // A code-detected card answers before any scenario is chosen: the header names it rather than say nothing matched.
  const guard = turn.steps.find((s) => s.kind === 'guard_in');
  const card = guard ? str(detailOf(guard).key) : null;
  return {
    outcome: turn.outcome,
    scenario: key !== null ? (titles[key] ?? key) : card !== null ? `Guardrail · ${card}` : null,
    confidence: str(c.confidence),
    reason: str(c.reason),
    policy: policyStep ? str(detailOf(policyStep).policy) : null,
    language: str(c.language),
    latency: latencyText(turn.latency_ms),
    tokens: turn.tokens_in === null && turn.tokens_out === null ? null : `${turn.tokens_in ?? 0} in · ${turn.tokens_out ?? 0} out`,
  };
}

/** An action that ran dry: the trace tags it. */
export function isDryAction(s: TurnStep): boolean {
  return s.kind === 'action' && detailOf(s).dry_run === true;
}

/** The step's detail as returned (already masked by FD-29), for the expandable view. */
export function detailText(s: TurnStep): string {
  return JSON.stringify(s.detail ?? null, null, 2);
}
