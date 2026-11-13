// Workflows (spec §6.5, §11.1): a pattern plus its settings. Pattern 1, the outreach cadence, is FD-44's; patterns 3
// and 4 (exception, report) add their engines later. Every route but reads and a run's pause and stop is admin-only.

import type { GuardrailId } from '../assistant/guardrails/cards.js';
import type { IsoTime } from './common.js';
import type { ReportLive } from './dailyReports.js';
import type { DemoNotice } from './demo.js';
import type { ExceptionLive } from './exceptions.js';

export type WorkflowPattern = 'cadence' | 'triage' | 'exception' | 'report';
export type CadenceKind = 'speed_to_lead' | 'treatment' | 'recall' | 'no_show' | 'balance' | 'reactivation' | 'review';
/** Highest first: FD-16's OUTREACH_PRIORITIES without waitlist_offer (store.test.ts pins it). */
export const CADENCE_PRIORITY: readonly CadenceKind[] = ['speed_to_lead', 'treatment', 'recall', 'no_show', 'balance', 'reactivation', 'review'];
/** The placeholders every template may use; an audience adds its own `fields`. */
export const TEMPLATE_FIELDS: readonly string[] = ['first_name', 'practice_name', 'practice_phone', 'human_name'];
export type LocalTimeText = string; // HH:MM
export type StepChannel = 'sms' | 'email' | 'preferred';
/** Date anchors: day -365..365 at `at` (default 10:00) practice time; instant anchors: hours 0..720. */
export type StepTiming = { day: number; at?: LocalTimeText } | { hours: number };
type StepBase = { id: string /* ^s[0-9]{1,3}$, stable */; timing: StepTiming; label?: string };
type Texts = { template: string; template_es?: string; subject?: string /* email */ };
export type CadenceStep =
  | (StepBase & Texts & { kind: 'message'; channel: StepChannel })
  | (StepBase & Texts & { kind: 'assistant'; channel: StepChannel; scenario_key: string })
  | (StepBase & { kind: 'call'; fallback: Omit<Texts, 'subject'> })
  | (StepBase & { kind: 'task'; team_key: string; title: string; priority?: 'normal' | 'high' });
export const EXIT_CONDITIONS = ['booked', 'paid', 'replied', 'treatment_scheduled', 'review_left'] as const;
export type ExitCondition = (typeof EXIT_CONDITIONS)[number];
export interface CadenceSettings {
  audience: { key: string; params: Record<string, number | string | string[]> };
  /** 1–12, offsets strictly increasing */
  steps: CadenceStep[];
  exit_on: ExitCondition[];
  on_exhausted: { team_key: string; title: string } | null;
  /** 1–500 */
  daily_cap: number;
}
export const RUN_STATES = ['active', 'paused', 'exited', 'completed'] as const;
export type RunState = (typeof RUN_STATES)[number];
export const RUN_EXIT_REASONS = [...EXIT_CONDITIONS, 'opted_out', 'handed_off', 'exhausted', 'stopped', 'not_eligible', 'no_address'] as const;
export type RunExitReason = (typeof RUN_EXIT_REASONS)[number];
export const EXCLUSION_REASONS = ['opted_out', 'no_address', 'assistant_off', 'inactive', 'in_other_run'] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];
export interface SettingsIssue {
  /** e.g. 'steps.2.template_es' */
  path: string;
  code:
    | 'unknown_placeholder'
    | 'stop_line_required'
    | 'too_long'
    | 'template_flagged'
    | 'unknown_scenario'
    | 'unknown_team'
    | 'offsets_order'
    | 'out_of_range'
    | 'digit_run'
    | 'invalid';
  card?: GuardrailId;
  field?: string;
}
export interface ParamField {
  name: string;
  label: string;
  type: 'int' | 'enum' | 'multi';
  min?: number;
  max?: number;
  unit?: 'days' | 'months' | 'hours';
  options?: { value: string; label: string }[];
  default: number | string | string[];
}
export interface AudienceInfo {
  key: string;
  kind: CadenceKind;
  label: string;
  description: string;
  subject: 'patient' | 'conversation';
  anchor: 'date' | 'instant';
  goal: ExitCondition | null;
  /** The scenario that answers a patient's reply, from the audience's definition; null when it has none. */
  reply_scenario: string | null;
  params: ParamField[];
  fields: string[];
}
export interface WorkflowSummary {
  key: string;
  name: string;
  description: string;
  pattern: 'cadence' | 'exception' | 'report';
  kind: CadenceKind | null;
  status: 'on' | 'off';
  seeded: boolean;
  banner: string | null;
  version: number;
  audience_label: string | null;
  steps: number;
  /** `booked` counts goal `booked` only; `goals` counts every goal reached in the 7 days, whatever the goal */
  results_7d: { sent: number; replied: number; booked: number; goals: number };
  /** the audience's goal; null for patterns 3-4 and for an audience no longer in the code */
  goal: ExitCondition | null;
  /** the cadence's settings as stored; null for patterns 3-4 */
  cadence: CadenceSettings | null;
  waiting_on_person: number;
  active_runs: number;
  updated_at: IsoTime;
  updated_by: string | null;
  /** patterns 3–4: the engine's card figures; [] for cadences */
  figures: { value: string; label: string }[];
}
export type PatternSettings = Record<string, number | string | string[] | null>; // ParamField values
export type WorkflowDetail = WorkflowSummary & { teams: { key: string; name: string }[]; fields: string[] } & (
    | { pattern: 'cadence'; settings: CadenceSettings; audience: AudienceInfo }
    | { pattern: 'exception' | 'report'; settings: PatternSettings; params: ParamField[] }
  );
// One member per line; FD-54 and FD-51 add theirs.
export type PatternLive =
  | { pattern: 'cadence'; cadence: CadenceLive }
  | { pattern: 'exception'; exception: ExceptionLive }
  | { pattern: 'report'; report: ReportLive };
export interface PreviewMember {
  patient_id: string | null;
  name: string | null;
  step_id: string;
  /** `call`: the assistant phones the patient (`message` is what they hear first), and texts the step's fallback if nobody answers */
  channel: 'sms' | 'email' | 'task' | 'call';
  message: string | null;
  /** 'opted_out' only when every contact is opted out (then `message` is null); enrolment leaves such a member out, so in practice null. An opted-out channel falls to the other, and `channel` is that one */
  skipped: 'opted_out' | null;
  due_at: IsoTime;
}
export interface WorkflowPreview {
  count: number;
  batch: number;
  first_batch: PreviewMember[];
  excluded: Record<ExclusionReason, number>;
  daily_cap: number;
  unavailable_fields: string[];
  token: string;
  expires_at: IsoTime;
}
export interface StepLive {
  step_id: string;
  waiting: number;
  due_today: number;
  sent_30d: number;
  replied_30d: number;
  deferred: number;
}
export interface CadenceLive {
  at: IsoTime;
  audience: { eligible: number; excluded: Record<ExclusionReason, number> };
  steps: StepLive[];
  in_conversation: number;
  staff_open: number;
  goals_30d: number;
  by_assistant_30d: number;
  exits_30d: Partial<Record<RunExitReason, number>>;
  completed_30d: number;
}
export interface RunRow {
  id: number;
  patient_id: string | null;
  conversation_id: number | null;
  name: string | null;
  step_id: string | null;
  step_label: string | null;
  state: RunState;
  next_due_at: IsoTime | null;
  next_action: string;
  exit_reason: RunExitReason | null;
  goal: ExitCondition | null;
  goal_at: IsoTime | null;
  started_at: IsoTime;
  ended_at: IsoTime | null;
}
/** The 409 body of a switch or a save that uses a field the practice cannot fill: the field names only. */
export interface FieldUnavailableBody {
  error: 'field_unavailable';
  fields: string[];
}
/** The patient's journey in order (FD-104, spec §6.5 "Lifecycle map"). */
export const LIFECYCLE_STAGES = ['confirmation', 'pre_visit', 'appointment', 'post_visit', 'treatment', 'recall', 'reactivation', 'review', 'ar'] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];
export interface LifecycleStageView {
  key: LifecycleStage;
  label: string;
  /** visits for confirmation, pre_visit, appointment, post_visit and review; patients for the rest; null when the mirror is empty */
  patients: number | null;
  /** the stage's workflows, archived ones left out; `active`, `sent_7d` and `booked_7d` are 0 for an exception or a report */
  workflows: { key: string; name: string; pattern: 'cadence' | 'exception' | 'report'; status: 'on' | 'off'; active: number; sent_7d: number; booked_7d: number }[];
  /** at least one of the stage's workflows is on */
  covered: boolean;
}
type K = { key: string };
type R = { id: string };
export interface WorkflowsApi {
  'GET /api/workflows': { res: { workflows: WorkflowSummary[]; outreach_paused: boolean } };
  'GET /api/workflows/audiences': { res: { audiences: AudienceInfo[] } };
  /** `demo`: what "Includes demo history" counts over the 7 days the figures cover (FD-78); null when nothing in them is demo */
  'GET /api/workflows/lifecycle': { res: { stages: LifecycleStageView[]; demo: DemoNotice | null } };
  'GET /api/workflows/:key': { params: K; res: { workflow: WorkflowDetail } };
  'GET /api/workflows/:key/live': { params: K; res: { live: PatternLive } };
  /** 50 a page, newest first */
  'GET /api/workflows/:key/runs': {
    params: K;
    query: { step?: string; state?: RunState; exit?: RunExitReason; before?: string };
    res: { runs: RunRow[]; next: string | null };
  };
  'POST /api/workflows': { body: { name: string; from: string | null; audience_key?: string }; res: { workflow: WorkflowDetail } };
  'PUT /api/workflows/:key': {
    params: K;
    body: { name?: string; description?: string; settings: CadenceSettings | PatternSettings; preview_token?: string };
    res: { workflow: WorkflowDetail };
  };
  'POST /api/workflows/:key/preview': { params: K; body: { settings?: CadenceSettings }; res: { preview: WorkflowPreview } };
  'POST /api/workflows/:key/status': { params: K; body: { status: 'on' | 'off'; preview_token?: string }; res: { workflow: WorkflowDetail } };
  'POST /api/workflows/:key/archive': { params: K; res: { ok: true } };
  'POST /api/workflows/runs/:id/pause': { params: R; res: { run: RunRow } };
  'POST /api/workflows/runs/:id/resume': { params: R; res: { run: RunRow } };
  'POST /api/workflows/runs/:id/stop': { params: R; res: { run: RunRow } };
}

export const WORKFLOWS_ROUTES = [
  'GET /api/workflows',
  'GET /api/workflows/audiences',
  'GET /api/workflows/lifecycle',
  'GET /api/workflows/:key',
  'GET /api/workflows/:key/live',
  'GET /api/workflows/:key/runs',
  'POST /api/workflows',
  'PUT /api/workflows/:key',
  'POST /api/workflows/:key/preview',
  'POST /api/workflows/:key/status',
  'POST /api/workflows/:key/archive',
  'POST /api/workflows/runs/:id/pause',
  'POST /api/workflows/runs/:id/resume',
  'POST /api/workflows/runs/:id/stop',
] as const satisfies readonly (keyof WorkflowsApi)[];
