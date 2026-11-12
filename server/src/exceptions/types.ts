// The exception engine's types (FD-54, spec §6.5 pattern 3). A check is code: a trigger, what it gathers through a
// connector, a checklist evaluated in code, and the one-click actions a person takes. Only failures become items.

import type { z } from 'zod';
import type { ConnectorRole } from '../connectors/roles.js';
import type {
  ActionField,
  ChecklistLine,
  ExceptionLive,
  ExceptionView,
  IsoTime,
  ParamField,
  Priority,
  ConversationRow,
  ConversationActor,
} from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { LocalTime } from '../lib/time.js';
import type { TickBudget, WorkflowRecord } from '../workflows/types.js';

export type Actor = ConversationActor;

/** One `exception_checks` row: a thing a check looked at (ref `appt:<id>` for a visit). */
export interface CheckRow {
  id: number;
  check_key: string;
  ref: string;
  patient_id: string | null;
  appointment_id: string | null;
  /** the open or last item */
  conversation_id: number | null;
  state: string;
  reason: string | null;
  due_at: IsoTime | null;
  checked_at: IsoTime | null;
  next_check_at: IsoTime | null;
  attempts: number;
  /** real ms */
  lease_until: number | null;
  /** ids and codes only */
  data: Record<string, unknown>;
  created_at: IsoTime;
  updated_at: IsoTime;
}

/** A check may have several jobs, e.g. a nightly scan and an hourly follow-up. */
export type CheckSchedule = { job: string } & (
  | { kind: 'nightly'; at: LocalTime }
  | { kind: 'open_hours'; every_minutes: number }
  | { kind: 'every'; every_minutes: number }
);

export interface RunCounts {
  checked: number;
  failed: number;
  cleared: number;
  /** stopped by the budget: a nightly run continues on the next tick */
  more: boolean;
}

export interface ExceptionCheck<S extends { team_key: string } = { team_key: string }> {
  /** = the workflow key */
  key: string;
  ops_type: `exc_${string}`;
  label: string;
  /** items are requests someone made (a referral, an approval, a records request), not failures a scan found: the list card counts what was opened */
  requests?: true;
  /** the connector roles the check reads through; the live view says "not connected" when one has none */
  roles: readonly ConnectorRole[];
  settings: z.ZodType<S>;
  params(db: Db): readonly ParamField[];
  schedule(s: S): readonly CheckSchedule[];
  lines: readonly { id: string; label: string; how: string }[];
  run(deps: AppDeps, wf: WorkflowRecord<S>, job: string, now: Date, budget: TickBudget, signal: AbortSignal): Promise<RunCounts>;
  view(deps: AppDeps, row: CheckRow, signal: AbortSignal): Promise<Pick<ExceptionView, 'checklist' | 'facts' | 'state_label'>>;
  /** a check with its own store (FD-60's proposals) counts itself */
  live?(db: Db, now: Date): ExceptionLive;
}

export interface ActionCtx {
  deps: AppDeps;
  row: CheckRow;
  item: ConversationRow;
  actor: Actor;
  dryRun: boolean;
  now: Date;
  signal: AbortSignal;
}

export interface ExceptionActionDef<I extends z.ZodObject = z.ZodObject> {
  name: string;
  label: string;
  checks: readonly string[];
  primary: boolean;
  confirm: string | null;
  input: I;
  when(row: CheckRow): boolean;
  fields?(deps: AppDeps, row: CheckRow, signal: AbortSignal): Promise<ActionField[]>;
  run(
    ctx: ActionCtx,
    input: z.infer<I>,
  ): Promise<{ outcome: string; resolve: boolean; preview?: { label: string; value: string }[]; fill?: Record<string, string> }>;
}

/** A connector that did not answer: the action runner answers 503 `unavailable` and resolves nothing. */
export class ConnectorUnavailable extends Error {
  override name = 'ConnectorUnavailable';
  constructor(readonly code: string) {
    super('connector unavailable');
  }
}

export type ItemSpec = { title: string; team_key: string; visitStart: Date | null; priority?: Priority };
export type { ChecklistLine };
