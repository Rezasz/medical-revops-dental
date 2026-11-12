// The workflow engine's own types (FD-44): what an audience, a seed and a pattern engine are, and the cadence settings'
// schema. The schema fixes the settings' key order, so one set of settings always hashes the same (preview.ts).

import { z } from 'zod';
import {
  EXIT_CONDITIONS,
  type AudienceInfo,
  type CadenceKind,
  type CadenceSettings,
  type ExitCondition,
  type IsoTime,
  type ParamField,
  type PatternLive,
  type RunState,
} from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';

export interface AudienceMember {
  subject_id: string;
  patient_id: string | null;
  conversation_id: number | null;
  audience_ref: string;
  /** LocalDate | IsoTime */
  anchor: string;
  rank: number;
  first_name: string | null;
  language: string | null;
}

export interface RunRecord {
  id: number;
  workflow_id: number;
  workflow_key: string;
  subject_kind: 'patient' | 'conversation';
  subject_id: string;
  patient_id: string | null;
  conversation_id: number | null;
  audience_ref: string;
  anchor: string;
  state: RunState;
  created_at: IsoTime;
  last_sent_at: IsoTime | null;
  ended_at: IsoTime | null;
}

export interface AudienceDef {
  key: string;
  kind: CadenceKind;
  label: string;
  description: string;
  subject: 'patient' | 'conversation';
  anchor: 'date' | 'instant';
  goal: ExitCondition | null;
  reply_scenario: string | null;
  excludes_active?: readonly CadenceKind[];
  fields?: readonly string[];
  params: readonly ParamField[];
  /** zod; throws out of range */
  parse(raw: unknown): Record<string, unknown>;
  /** the condition only; ≤ 5000 */
  members(db: Db, params: Record<string, unknown>, now: Date): AudienceMember[];
  stillMatches(db: Db, params: Record<string, unknown>, run: RunRecord, now: Date): boolean;
  goalMet(db: Db, run: RunRecord, now: Date): { ref: string; at: IsoTime } | null;
  /** a throw is a failed send */
  fieldValues?(deps: AppDeps, run: RunRecord, signal: AbortSignal): Promise<Record<string, string>>;
  /** e.g. ['pay_link'] with no pms connector (preview, switching on) */
  unavailableFields?(deps: AppDeps): string[];
}

/** One tick's budget, shared by every workflow it runs: 20 sends, 10 a workflow, none started after the deadline. */
export interface TickBudget {
  sends: number;
  perWorkflow: number;
  /** real ms */
  deadlineMs: number;
}

export interface WorkflowRecord<S = unknown> {
  id: number;
  key: string;
  pattern: 'cadence' | 'exception' | 'report';
  kind: CadenceKind | null;
  name: string;
  status: 'on' | 'off' | 'archived';
  version: number;
  settings: S;
}

export interface PatternEngine<S = unknown> {
  pattern: WorkflowRecord['pattern'];
  settings: z.ZodType<S>;
  /**
   * The schema one workflow key's settings are checked with (FD-44's checkSettings, when it is given the key), or null when
   * the engine has nothing for that key. Patterns 3 and 4 have one schema per check or report kind, and a check that
   * `team_key` names an existing team needs the db. `settings` stays the key-less shape the scheduler's tick parses with.
   */
  settingsFor?(key: string, db: Db): z.ZodType<S> | null;
  tick(deps: AppDeps, wf: WorkflowRecord<S>, now: Date, budget: TickBudget, signal: AbortSignal): Promise<void>;
  /** the cadence engine's wraps cadenceLive */
  live(db: Db, wf: WorkflowRecord<S>, now: Date): PatternLive;
  /** patterns 3–4: the settings form */
  params?(db: Db, wf: WorkflowRecord<S>): readonly ParamField[];
  /** patterns 3–4: the list card */
  figures?(db: Db, wf: WorkflowRecord<S>, now: Date): { value: string; label: string }[];
}

export interface WorkflowSeed {
  key: string;
  name: string;
  description: string;
  pattern: WorkflowRecord['pattern'];
  kind: CadenceKind | null;
  settings: unknown;
  on_in_atlantic: boolean;
  banner: string | null;
}

/** A refusal the routes answer with its code: 404 not_found, 409 for the others. */
export class WorkflowError extends Error {
  override name = 'WorkflowError';
  constructor(readonly code: 'not_found' | 'seeded' | 'run_state' | 'no_preview') {
    super(code);
  }
}

export interface Scheduler {
  start(): void;
  stop(): Promise<void>;
  tick(): Promise<{ workflows: number; sends: number; ms: number }>;
  /** The audiences this scheduler runs; preview, validation and the routes read the same list. */
  readonly audiences: readonly AudienceDef[];
}

export const audienceInfo = (a: AudienceDef): AudienceInfo => ({
  key: a.key,
  kind: a.kind,
  label: a.label,
  description: a.description,
  subject: a.subject,
  anchor: a.anchor,
  goal: a.goal,
  reply_scenario: a.reply_scenario,
  params: [...a.params],
  fields: [...(a.fields ?? [])],
});

// ───────────── the cadence settings' schema ─────────────

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const timing = z.union([
  z.strictObject({ day: z.number().int().min(-365).max(365), at: localTime.optional() }),
  z.strictObject({ hours: z.number().int().min(0).max(720) }),
]);
const stepBase = {
  id: z.string().regex(/^s[0-9]{1,3}$/),
  timing,
  label: z.string().trim().min(1).max(60).optional(),
};
// Lengths are the template check's (templates.ts: too_long names the path); here only a bound on what is read at all.
const text = z.string().max(8000);
const texts = { template: text, template_es: text.optional(), subject: text.optional() };
const teamKey = z.string().min(1).max(32);
const channel = z.enum(['sms', 'email', 'preferred']);
const paramValue = z.union([z.number(), z.string().max(64), z.array(z.string().max(64)).max(20)]);

const cadenceStep = z.discriminatedUnion('kind', [
  z.strictObject({ ...stepBase, kind: z.literal('message'), channel, ...texts }),
  z.strictObject({ ...stepBase, kind: z.literal('assistant'), channel, scenario_key: z.string().min(1).max(64), ...texts }),
  z.strictObject({ ...stepBase, kind: z.literal('call'), fallback: z.strictObject({ template: text, template_es: text.optional() }) }),
  z.strictObject({
    ...stepBase,
    kind: z.literal('task'),
    team_key: teamKey,
    title: z.string().trim().min(1).max(120),
    priority: z.enum(['normal', 'high']).optional(),
  }),
]);

/** The cadence settings, parsed into one key order (params sorted by name), so equal settings hash equal. */
export const cadenceSettingsSchema: z.ZodType<CadenceSettings> = z.strictObject({
  audience: z.strictObject({
    key: z.string().min(1).max(48),
    params: z
      .record(z.string().max(48), paramValue)
      .transform((p) => Object.fromEntries(Object.entries(p).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))),
  }),
  steps: z.array(cadenceStep).min(1).max(12),
  exit_on: z.array(z.enum(EXIT_CONDITIONS)).max(EXIT_CONDITIONS.length),
  on_exhausted: z.strictObject({ team_key: teamKey, title: z.string().trim().min(1).max(120) }).nullable(),
  daily_cap: z.number().int().min(1).max(500),
});
