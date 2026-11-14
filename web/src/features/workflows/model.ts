// The Workflows pages' words and numbers (spec §6.5, FD-45), pure: every label, line and mark the components lay out is
// made here or in cadenceFlow.ts. Nothing reads the clock: a relative time takes the `now` it is given.

import { serverNow } from '../../lib/clock';
import { trailingRange, type NoticeRange } from '../demo/model';
import {
  EXCLUSION_REASONS,
  RUN_EXIT_REASONS,
  TEMPLATE_FIELDS,
  type AudienceInfo,
  type CadenceLive,
  type CadenceSettings,
  type CadenceStep,
  type ExclusionReason,
  type ExitCondition,
  type PreviewMember,
  type RunExitReason,
  type RunRow,
  type StepTiming,
  type WorkflowPreview,
  type WorkflowSummary,
} from '@contracts';
import { shortTime } from '../../lib/format';

/** FD-44's template samples use this first name too (workflows/templates.ts). */
export const SAMPLE_FIRST_NAME = 'Alex';
/** Invented values for the two shared fields the web cannot know: a 555-01xx number and a first name. */
export const SAMPLE_PHONE = '(602) 555-0100';
export const SAMPLE_HUMAN_NAME = 'Sam';
/** A real minus sign: a day before the due date reads "−30d". */
const MINUS = '−';
/** A date step with no time of its own goes out at this practice time (FD-44's default). */
const DEFAULT_AT = '10:00';

// ───────── offsets and the schedule ─────────

/** The day ruler's mark for a step: "−30d", "Due" on the due date, "+14d", or "+1h" for an hours step. */
export function offsetMark(t: StepTiming): string {
  if ('hours' in t) return `+${t.hours}h`;
  if (t.day === 0) return 'Due';
  return t.day < 0 ? `${MINUS}${-t.day}d` : `+${t.day}d`;
}

/** "7 steps · −30d to +90d · 10:00": the first step to the last in array order, then the first date step's time. */
export function scheduleLine(s: CadenceSettings): string {
  const first = s.steps[0];
  const last = s.steps[s.steps.length - 1];
  if (!first || !last) return 'No steps';
  const a = offsetMark(first.timing);
  const b = offsetMark(last.timing);
  const parts = [`${s.steps.length} ${s.steps.length === 1 ? 'step' : 'steps'}`, a === b ? a : `${a} to ${b}`];
  const dated = s.steps.find((x) => 'day' in x.timing);
  if (dated && 'day' in dated.timing) parts.push(dated.timing.at ?? DEFAULT_AT);
  return parts.join(' · ');
}

// ───────── results ─────────

/** "38%"; "—" when there is nothing to divide by, never "NaN%". */
export function percent(part: number, whole: number): string {
  if (!(whole > 0)) return '—';
  return `${Math.round((part / whole) * 100)}%`;
}

/** The third result's label by the audience's goal. The number is the summary's `goals` (every goal reached in the 7
 *  days), so a goal that is not one of the four words (a reply, or none) keeps "booked". */
const GOAL_RESULT_WORD: Record<ExitCondition, string> = {
  booked: 'booked',
  treatment_scheduled: 'scheduled',
  paid: 'paid',
  review_left: 'reviews',
  replied: 'booked',
};
export const goalResultWord = (goal: ExitCondition | null): string => (goal ? GOAL_RESULT_WORD[goal] : 'booked');

/** [212 sent] [38% replied] [61 booked]: the third in the accent colour. */
export function resultStats(r: WorkflowSummary['results_7d'], goal: ExitCondition | null): { value: string; label: string; accent: boolean }[] {
  return [
    { value: String(r.sent), label: 'sent', accent: false },
    { value: percent(r.replied, r.sent), label: 'replied', accent: false },
    { value: String(r.goals), label: goalResultWord(goal), accent: true },
  ];
}

/**
 * The marching-dash speed for a count of sends: 0 still, 1 up to 9, 2 up to 49, 3 from 50. The count is the caller's
 * window: a cadence step's 30-day sends (cadenceFlow), an exception engine's 7-day checks (exceptionFlow) and a
 * lifecycle stage's 7-day sends (lifecycleFlow).
 */
export function trafficTier(sent: number): 0 | 1 | 2 | 3 {
  if (sent >= 50) return 3;
  if (sent >= 10) return 2;
  if (sent >= 1) return 1;
  return 0;
}

// ───────── words for the engine's names ─────────

export const EXIT_WORDS: Record<RunExitReason, string> = {
  booked: 'Booked',
  paid: 'Paid',
  replied: 'Replied',
  treatment_scheduled: 'Treatment scheduled',
  review_left: 'Review left',
  opted_out: 'Opted out',
  handed_off: 'Handed off',
  exhausted: 'Ran out of steps',
  stopped: 'Stopped',
  not_eligible: 'No longer due',
  no_address: 'No address',
};

export const GOAL_WORDS: Record<ExitCondition, string> = {
  booked: 'Booked',
  paid: 'Paid',
  replied: 'Replied',
  treatment_scheduled: 'Treatment scheduled',
  review_left: 'Review left',
};

/** Who is left out of an audience, each reason in words after its count ("12 opted out"). */
export const EXCLUSION_WORDS: Record<ExclusionReason, string> = {
  opted_out: 'opted out',
  no_address: 'with no mobile number',
  assistant_off: 'with the assistant off',
  inactive: 'inactive',
  in_other_run: 'already in another workflow',
};

/** "12 opted out · 3 with no mobile number": the reasons with a count above zero, in the contract's order. */
export function exclusionWords(excluded: Partial<Record<ExclusionReason, number>>): string {
  return EXCLUSION_REASONS.filter((r) => (excluded[r] ?? 0) > 0)
    .map((r) => `${excluded[r]} ${EXCLUSION_WORDS[r]}`)
    .join(' · ');
}

/** A field name as people read it: `pay_link` → "pay link", as FD-44 fills an audience field in a preview. */
export const fieldWords = (name: string): string => name.replace(/_/g, ' ');

const CHANNEL_WORDS = { sms: 'SMS', email: 'Email', task: 'Task', call: 'Call' } as const;

/** A step's own words: the practice's label, else what it is. `scenarios` and `teams` map a key to its title. */
export function stepKindWords(step: CadenceStep, names: { teams?: Record<string, string>; scenarios?: Record<string, string> } = {}): string {
  switch (step.kind) {
    case 'message':
      return step.channel === 'preferred' ? 'SMS or email' : step.channel === 'sms' ? 'SMS' : 'Email';
    case 'assistant':
      return `Assistant conversation · ${names.scenarios?.[step.scenario_key] ?? step.scenario_key}`;
    case 'call':
      return 'Call · text if no answer';
    case 'task':
      return `Task · ${names.teams?.[step.team_key] ?? step.team_key}`;
  }
}

/** The audience's params as "Start before the due date: 30 days · Stop after overdue by: 365 days". */
export function paramWords(info: AudienceInfo, params: Record<string, number | string | string[]>): string {
  return info.params
    .map((p) => {
      const v = params[p.name] ?? p.default;
      const pick = (x: string): string => p.options?.find((o) => o.value === x)?.label ?? x;
      const text = Array.isArray(v) ? v.map(pick).join(', ') : typeof v === 'number' ? `${v}${p.unit ? ` ${v === 1 ? p.unit.replace(/s$/, '') : p.unit}` : ''}` : pick(v);
      return `${p.label}: ${text}`;
    })
    .join(' · ');
}

// ───────── a template, sampled ─────────

const SAMPLES = (practice: string): Record<string, string> => ({
  first_name: SAMPLE_FIRST_NAME,
  practice_name: practice,
  practice_phone: SAMPLE_PHONE,
  human_name: SAMPLE_HUMAN_NAME,
});

/**
 * A template as a patient would see it, with the sample first name and the practice's name. Every shared field is
 * filled (TEMPLATE_FIELDS); an audience's own field reads as its name in words; a stray or broken brace is dropped.
 */
export function samplePreview(template: string, practice: string): string {
  const values = SAMPLES(practice);
  // A shared field the samples above do not name yet still leaves no brace.
  for (const f of TEMPLATE_FIELDS) values[f] ??= fieldWords(f);
  return template
    .replace(/\{+\s*([^{}\s]{0,48})\s*\}+/g, (_m, name: string) => values[name] ?? fieldWords(name))
    .replace(/[{}]/g, '');
}

// ───────── switching on ─────────

/** "Start Recall for 212 patients?", the pacing line and who is left out: what the dialog asks before it posts. */
export function switchOnText(p: WorkflowPreview, name?: string): { title: string; lines: string[] } {
  const who = `${p.count} ${p.count === 1 ? 'patient' : 'patients'}`;
  const title = `Start${name ? ` ${name}` : ''} for ${who}?`;
  const pacing =
    p.count === 0
      ? 'Nobody is due yet. Patients start as they become due.'
      : p.count > p.daily_cap
        ? `${p.batch} today (the daily cap), then ${p.daily_cap} a day`
        : `All ${p.count} today (the daily cap is ${p.daily_cap})`;
  const left = exclusionWords(p.excluded);
  return { title, lines: [pacing, left ? `Left out: ${left}` : 'Nobody is left out'] };
}

/** The refusal's line for a workflow that uses a field the practice cannot fill; null when none is named. */
export function unavailableLine(fields: string[]): string | null {
  if (fields.length === 0) return null;
  const words = fields.map(fieldWords);
  const named = words.length === 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
  return `This workflow uses ${named}, which ${words.length === 1 ? "isn't" : "aren't"} connected.`;
}

export interface PreviewRow {
  who: string;
  step: string;
  channel: string;
  text: string;
  skipped: boolean;
  /** the row's channel is a phone call: it shows the phone icon */
  call: boolean;
}

/**
 * One line of the first batch. The API says when the gate will refuse the member's channel (`skipped`): that member's
 * step is shown as skipped, never as a message to be sent. The channel is the API's; nothing here picks one.
 */
export function previewRow(m: PreviewMember, step: string): PreviewRow {
  const channel = CHANNEL_WORDS[m.channel];
  const who = m.name ?? 'Unnamed patient';
  const call = m.channel === 'call';
  if (m.skipped === 'opted_out') return { who, step, channel, text: `Skipped: opted out of ${channel}`, skipped: true, call };
  return { who, step, channel, text: m.message ?? (m.channel === 'task' ? 'Opens a task for your team' : ''), skipped: false, call };
}

// ───────── time, from a `now` that is passed in ─────────

/** "just now", "12 s ago", "5 min ago", "2 h ago", "3 d ago". A time ahead of `now` (clocks differ) reads "just now". */
export function relativeTime(iso: string, now: Date = serverNow()): string {
  const s = Math.floor((now.getTime() - new Date(iso).getTime()) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

/** "Updated 12 s ago": `fetchedAt` is when this browser last got the counts, in ms, so a shifted server clock cannot skew it. */
export function updatedLine(fetchedAt: number, now: Date): string {
  return `Updated ${relativeTime(new Date(fetchedAt).toISOString(), now)}`;
}

/** "Last updated by Sam Rivera, 2 h ago". */
export function lastUpdatedLine(by: string | null, iso: string, now: Date = serverNow()): string {
  return by ? `Last updated by ${by}, ${relativeTime(iso, now)}` : `Last updated ${relativeTime(iso, now)}`;
}

// ───────── the pages' fixed words ─────────

export const WORDS = {
  eyebrow: 'WORKFLOWS',
  headLead: 'Work that runs it',
  headAccent: 'self.',
  sub: 'Outreach, triage, exceptions and reports. Each one is a pattern with your settings.',
  paused: 'All outreach is paused. Workflows wait where they are until it is resumed.',
  footnote: 'Previews show a sample first name. Audiences come from Dentrix, synced every 5 minutes.',
  narrowFootnote: 'Create and edit workflows on a computer.',
  triageLead: 'Calls, texts, chat, email and lead forms run through your scenarios',
  openScenarios: 'Open scenarios',
  loadMore: 'Load more',
  editStep: 'Edit this step',
  nobodyHere: 'Nobody is here right now.',
  problem: "Couldn't refresh · retrying",
  waiting: (n: number): string => `${n} waiting on a person`,
  stale: 'The patients changed while you were looking. These are the new numbers.',
  staleAgain: 'The numbers changed again. Review them before you save.',
  reviewAgain: 'Review again',
  diagramHint: 'Click a box to see who is there.',
  diagramEditHint: 'Click a box to edit it.',
} as const;

// ───────── the list ─────────

const PATTERN_WORDS = { cadence: 'Outreach cadence', exception: 'Exception', report: 'Report' } as const;

/** "OUTREACH CADENCE · RECALL DUE": the page's eyebrow. */
export function pageEyebrow(w: { pattern: keyof typeof PATTERN_WORDS; audience_label: string | null }): string {
  const parts = [PATTERN_WORDS[w.pattern], ...(w.audience_label ? [w.audience_label] : [])];
  return parts.join(' · ').toUpperCase();
}

/** The list's tabs: Lifecycle first (FD-104, always shown, no count), then the patterns with their counts; Exceptions and Reports are left out while they have no workflows. */
export function listTabs(workflows: { pattern: WorkflowSummary['pattern'] }[], scenarios: number): { value: 'lifecycle' | 'outreach' | 'triage' | 'exception' | 'report'; label: string; count?: number }[] {
  const n = (p: WorkflowSummary['pattern']): number => workflows.filter((w) => w.pattern === p).length;
  const tabs = [
    { value: 'outreach' as const, name: 'Outreach', count: n('cadence') },
    { value: 'triage' as const, name: 'Inbound triage', count: scenarios },
    { value: 'exception' as const, name: 'Exceptions', count: n('exception') },
    { value: 'report' as const, name: 'Reports', count: n('report') },
  ];
  const patterns = tabs.filter((t) => t.count > 0 || t.value === 'outreach' || t.value === 'triage').map((t) => ({ value: t.value, label: `${t.name} · ${t.count}`, count: t.count }));
  return [{ value: 'lifecycle' as const, label: 'Lifecycle' }, ...patterns];
}

/** "4 scenarios: 2 answered automatically · 1 drafted for approval · 1 handed to a person", the enabled ones. */
export function triageSummary(scenarios: { policy: 'auto' | 'draft' | 'human'; enabled: boolean }[]): string {
  const on = scenarios.filter((s) => s.enabled);
  const n = (p: 'auto' | 'draft' | 'human'): number => on.filter((s) => s.policy === p).length;
  return `${on.length} ${on.length === 1 ? 'scenario' : 'scenarios'}: ${n('auto')} answered automatically · ${n('draft')} drafted for approval · ${n('human')} handed to a person`;
}

/** A card's message box: the first message step, else the first text of any step that has one, through the sample. */
export function firstMessage(s: CadenceSettings, practice: string): string | null {
  const text = (step: CadenceStep): string | null => (step.kind === 'task' ? null : step.kind === 'call' ? step.fallback.template : step.template);
  const step = s.steps.find((x) => x.kind === 'message') ?? s.steps.find((x) => text(x) !== null);
  const t = step ? text(step) : null;
  return t === null ? null : samplePreview(t, practice);
}

// ───────── the workflow's page ─────────

export interface StripCell {
  label: string;
  value: string;
  /** the share of the cell before it; null for the first */
  conversion: string | null;
  /** 0 to 1, to the scale of what was sent */
  bar: number;
}

/** The 30-day strip: Sent, Replied, then the goal, with conversions, bars and the assistant's line under them. */
export function resultsStrip(live: CadenceLive | null, goal: ExitCondition | null): { cells: StripCell[]; by: string } {
  const sent = live ? live.steps.reduce((n, st) => n + st.sent_30d, 0) : 0;
  const replied = live ? live.steps.reduce((n, st) => n + st.replied_30d, 0) : 0;
  const done = live?.goals_30d ?? 0;
  const word = goalResultWord(goal);
  const num = (n: number): string => (n > 0 ? String(n) : '—');
  const bar = (n: number): number => (sent > 0 ? Math.min(1, n / sent) : 0);
  // A zero reads "—" and has no conversion line; neither does a value over a zero, which has nothing to divide by.
  const conversion = (part: number, whole: number): string | null => (part > 0 && whole > 0 ? percent(part, whole) : null);
  return {
    cells: [
      { label: 'Sent', value: num(sent), conversion: null, bar: bar(sent) },
      { label: 'Replied', value: num(replied), conversion: conversion(replied, sent), bar: bar(replied) },
      { label: word.charAt(0).toUpperCase() + word.slice(1), value: num(done), conversion: conversion(done, replied), bar: bar(done) },
    ],
    by: live ? `${live.by_assistant_30d} booked by your assistant · ${live.staff_open} waiting on a person` : '',
  };
}

/** The heading over the preview's rows: all of the first batch, or the part of it the dialog lists. */
export const batchHeading = (shown: number, batch: number): string => (shown < batch ? `First batch · ${shown} of ${batch}` : 'First batch');

/** The line beside "Updated … ago": a failed refresh keeps the last counts and says it is trying again. */
export function refreshLine(fetchedAt: number | null, failed: boolean, now: Date): { updated: string | null; problem: string | null } {
  return { updated: fetchedAt === null ? null : updatedLine(fetchedAt, now), problem: failed ? WORDS.problem : null };
}

// ───────── switching ─────────

export const confirmOffText = (name: string): string => `Switch off ${name}? Patients stay where they are and nothing is sent until you switch it on.`;

/** The field names a 409 `field_unavailable` body lists: strings that read as field names, and nothing else. */
export function fieldsOf(body: unknown): string[] {
  const fields = typeof body === 'object' && body !== null && 'fields' in body ? (body as { fields: unknown }).fields : null;
  return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(f)) : [];
}

/**
 * What a refused switch or save does: a stale preview is taken again once; a second one says the numbers changed again
 * and offers Review again (never the raw code); a missing field is named from the 409's own body, else from the last
 * preview; any other refusal is shown by its code.
 */
export function refusalOutcome(
  code: string,
  attempt: number,
  unavailable: string[],
  bodyFields: string[] = [],
): { action: 'repreview' } | { action: 'show'; text: string; again?: true } {
  if (code === 'preview_stale') return attempt === 0 ? { action: 'repreview' } : { action: 'show', text: WORDS.staleAgain, again: true };
  if (code === 'field_unavailable') return { action: 'show', text: unavailableLine(bodyFields.length > 0 ? bodyFields : unavailable) ?? "This workflow uses a field that isn't connected." };
  return { action: 'show', text: code };
}

// ───────── the drawer ─────────

export interface RunLine {
  name: string;
  /** the patient's page, or the conversation when there is no patient; null for neither */
  href: string | null;
  text: string;
  when: string;
}

/** A run as the drawer shows it: who, what happens next (or how it ended) and when. Nothing clinical. */
export function runLine(r: RunRow, now: Date): RunLine {
  const name = r.name ?? 'Unnamed patient';
  const href = r.patient_id !== null ? `/patients/${encodeURIComponent(r.patient_id)}` : r.conversation_id !== null ? `/inbox/${r.conversation_id}` : null;
  if (r.state === 'exited' || r.state === 'completed') {
    const text = r.exit_reason ? EXIT_WORDS[r.exit_reason] : 'Finished';
    return { name, href, text, when: r.goal_at ? shortTime(r.goal_at, now) : `Started ${shortTime(r.started_at, now)}` };
  }
  return { name, href, text: r.next_action, when: r.next_due_at ? shortTime(r.next_due_at, now) : '' };
}

export interface DrawerInfo {
  title: string;
  /** what the list under it is; null for a box that has no list */
  heading: string | null;
  lines: string[];
  /** the audience's exclusions by reason */
  exclusions: string | null;
}

/** What the drawer says about a node, or null for a node with no drawer. */
export function drawerInfo(
  nodeId: string,
  o: { settings: CadenceSettings; audience: AudienceInfo; live: CadenceLive | null; names: { teams: Record<string, string>; scenarios: Record<string, string> } },
): DrawerInfo | null {
  if (nodeId === 'audience') {
    const left = o.live ? exclusionWords(o.live.audience.excluded) : '';
    return {
      title: o.audience.label,
      heading: null,
      lines: [o.audience.description || 'The patients this workflow is for.', 'Checked against Dentrix, synced every 5 minutes.'],
      exclusions: o.live ? (left ? `Left out: ${left}` : 'Nobody is left out') : null,
    };
  }
  if (nodeId === 'checks') {
    return {
      title: 'Before every send',
      heading: null,
      lines: [
        'Before a message goes, the same code checks run for every workflow: has the patient booked or replied, have they opted out?',
        'Then the send window and the daily caps apply, so a message can wait its turn without being lost.',
      ],
      exclusions: null,
    };
  }
  if (nodeId === 'assistant') return { title: 'Patient replies', heading: 'Patients who replied', lines: [], exclusions: null };
  if (nodeId.startsWith('step:')) {
    const step = o.settings.steps.find((x) => `step:${x.id}` === nodeId);
    return step ? { title: step.label?.trim() || stepKindWords(step, o.names), heading: 'Waiting at this step', lines: [], exclusions: null } : null;
  }
  if (nodeId.startsWith('exit:')) {
    const reason = RUN_EXIT_REASONS.find((r) => `exit:${r}` === nodeId);
    return reason ? { title: `Left: ${EXIT_WORDS[reason]}`, heading: 'Left in the last 30 days', lines: [], exclusions: null } : null;
  }
  return null;
}

/** A string that changes when the people at a node may have changed, so an open drawer reloads then and not before. */
export function nodeStamp(nodeId: string, live: CadenceLive | null): string {
  if (!live) return '';
  if (nodeId === 'assistant') return `${live.exits_30d.replied ?? 0}|${live.in_conversation}`;
  if (nodeId.startsWith('exit:')) return String(live.exits_30d[nodeId.slice('exit:'.length) as RunExitReason] ?? 0);
  if (nodeId.startsWith('step:')) {
    const row = live.steps.find((x) => `step:${x.step_id}` === nodeId);
    return row ? `${row.waiting}|${row.due_today}` : '';
  }
  return '';
}

/** The range the demo note counts on a workflow's page: the 30 days its results strip reads. */
export const resultsNoticeRange = (nowMs: number): NoticeRange => trailingRange(nowMs, 30);
