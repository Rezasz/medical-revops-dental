// A cadence's live counts (spec §6.5 "Workflows page": live counts on each box), the 7- and 30-day results, and the
// figures FD-52, FD-58 and FD-59 read. Reads only. Never imports store.ts: cadence.ts imports this file for its
// engine's `live`, and store.ts imports the engines.
//
// What each count means:
// - `waiting` / `due_today`: active runs whose next step is this one / due before the next practice day starts;
// - `deferred`: of those, the runs whose latest row for the step is `deferred` (a window, a cap, a pause);
// - `replied_30d` (a step): runs that replied in 30 days after this step was their last; `in_conversation`: runs that
//   replied in the 14-day attribution window and have not reached their goal;
// - `staff_open`: the workflow's open task items (task steps and on_exhausted);
// - `goals_30d`: runs that reached their goal; `by_assistant_30d`: of those, the ones whose goal is a visit that the
//   assistant or a workflow booked (a `visit_booked` event whose appointment is the goal's ref).

import {
  EXCLUSION_REASONS,
  PRACTICE_TIME_ZONE,
  type CadenceKind,
  type CadenceLive,
  type CadenceSettings,
  type ExclusionReason,
  type RunExitReason,
  type RunRow,
  type StepLive,
} from '../contracts.js';
import type { Db } from '../db/core.js';
import { addDays, zonedInstant } from '../lib/time.js';
import { AUDIENCES } from './audiences.js';
import { enrolment } from './cadence.js';
import { ATTRIBUTION_MS, practiceDay, type RunRaw } from './runs.js';
import type { AudienceDef, WorkflowRecord } from './types.js';

const DAY_MS = 86_400_000;

/** The patient's name from the mirror, for an admin's view; never for a log. */
export function patientName(db: Db, patientId: string): string | null {
  const p = db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?').get(patientId) as { first_name: string; last_name: string } | undefined;
  return p ? `${p.first_name} ${p.last_name}`.trim() : null;
}

const BOOKED_BY_ASSISTANT = `EXISTS (SELECT 1 FROM conversation_events e WHERE e.type = 'visit_booked'
  AND e.actor_kind IN ('assistant', 'workflow') AND json_extract(e.detail, '$.appointment_id') = r.goal_ref)`;

const zeroExclusions = (): Record<ExclusionReason, number> =>
  Object.fromEntries(EXCLUSION_REASONS.map((r) => [r, 0])) as Record<ExclusionReason, number>;

/** The open task items a workflow opened (task steps and on_exhausted). */
function openTasksOf(db: Db, key: string): number {
  return db
    .prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND ops_type = 'workflow_task' AND status != 'resolved' AND json_extract(payload, '$.workflow') = ?")
    .pluck()
    .get(key) as number;
}

/** A cadence's live counts at `now`. `audiences` is the scheduler's list; the app passes none. */
export function cadenceLive(db: Db, wf: WorkflowRecord<CadenceSettings>, now: Date, audiences: readonly AudienceDef[] = AUDIENCES): CadenceLive {
  const since = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const tomorrow = zonedInstant(addDays(practiceDay(now), 1), '00:00', PRACTICE_TIME_ZONE).toISOString();
  const audience = audiences.find((a) => a.key === wf.settings.audience.key);
  const enrol = audience ? enrolment(db, wf, audience, now) : null;

  const perStep = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = @wf AND r.state = 'active' AND r.next_step_id = @step) AS waiting,
       (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = @wf AND r.state = 'active' AND r.next_step_id = @step AND r.next_due_at < @tomorrow) AS due_today,
       (SELECT COUNT(*) FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id
          WHERE r.workflow_id = @wf AND s.step_id = @step AND s.outcome = 'sent' AND s.at >= @since) AS sent_30d,
       (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = @wf AND r.last_step_id = @step AND r.replied_at >= @since) AS replied_30d,
       (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = @wf AND r.state = 'active' AND r.next_step_id = @step
          AND (SELECT s.outcome FROM workflow_run_steps s WHERE s.run_id = r.id AND s.step_id = @step ORDER BY s.attempt DESC LIMIT 1) = 'deferred') AS deferred`,
  );
  const steps: StepLive[] = wf.settings.steps.map((s) => ({
    step_id: s.id,
    ...(perStep.get({ wf: wf.id, step: s.id, tomorrow, since }) as Omit<StepLive, 'step_id'>),
  }));

  const one = (sql: string, ...args: unknown[]): number => db.prepare(sql).pluck().get(...args) as number;
  const exits = db
    .prepare("SELECT exit_reason, COUNT(*) AS n FROM workflow_runs WHERE workflow_id = ? AND exit_reason IS NOT NULL AND ended_at >= ? GROUP BY exit_reason ORDER BY exit_reason")
    .all(wf.id, since) as { exit_reason: RunExitReason; n: number }[];
  return {
    at: now.toISOString(),
    audience: { eligible: enrol?.eligible.length ?? 0, excluded: enrol?.excluded ?? zeroExclusions() },
    steps,
    in_conversation: one(
      'SELECT COUNT(*) FROM workflow_runs WHERE workflow_id = ? AND replied_at >= ? AND goal IS NULL',
      wf.id,
      new Date(now.getTime() - ATTRIBUTION_MS).toISOString(),
    ),
    staff_open: openTasksOf(db, wf.key),
    goals_30d: one('SELECT COUNT(*) FROM workflow_runs WHERE workflow_id = ? AND goal_at >= ?', wf.id, since),
    by_assistant_30d: one(`SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = ? AND r.goal_at >= ? AND ${BOOKED_BY_ASSISTANT}`, wf.id, since),
    exits_30d: Object.fromEntries(exits.map((e) => [e.exit_reason, e.n])),
    completed_30d: one("SELECT COUNT(*) FROM workflow_runs WHERE workflow_id = ? AND state = 'completed' AND ended_at >= ?", wf.id, since),
  };
}

/** One workflow's results since `since`: sends, replies, bookings and those the assistant or a workflow booked. */
export function resultsSince(db: Db, workflowId: number, since: Date): { sent: number; replied: number; booked: number; by_assistant: number } {
  const at = since.toISOString();
  return db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE r.workflow_id = @wf AND s.outcome = 'sent' AND s.at >= @at) AS sent,
         (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = @wf AND r.replied_at >= @at) AS replied,
         (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = @wf AND r.goal = 'booked' AND r.goal_at >= @at) AS booked,
         (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = @wf AND r.goal = 'booked' AND r.goal_at >= @at AND ${BOOKED_BY_ASSISTANT}) AS by_assistant`,
    )
    .get({ wf: workflowId, at }) as { sent: number; replied: number; booked: number; by_assistant: number };
}

/** Goals reached in the window, whatever the goal (the card's third number; `booked` above counts only goal `booked`). */
export function goalsSince(db: Db, workflowId: number, since: Date): number {
  return db.prepare('SELECT COUNT(*) FROM workflow_runs WHERE workflow_id = ? AND goal_at >= ?').pluck().get(workflowId, since.toISOString()) as number;
}

/** A workflow card's counts: active runs and open task items. */
export function workflowCounts(db: Db, wf: { id: number; key: string }): { active_runs: number; waiting_on_person: number } {
  return {
    active_runs: db.prepare("SELECT COUNT(*) FROM workflow_runs WHERE workflow_id = ? AND state = 'active'").pluck().get(wf.id) as number,
    waiting_on_person: openTasksOf(db, wf.key),
  };
}

/** Every cadence's results since `since`, archived ones left out (FD-52's weekly summary, FD-58's Today strip). */
export function workflowSummary(
  db: Db,
  since: Date,
): { key: string; name: string; kind: CadenceKind | null; sent: number; replied: number; booked: number; by_assistant: number }[] {
  const rows = db.prepare("SELECT id, key, name, kind FROM workflows WHERE pattern = 'cadence' AND status != 'archived' ORDER BY id").all() as {
    id: number;
    key: string;
    name: string;
    kind: CadenceKind | null;
  }[];
  return rows.map((w) => ({ key: w.key, name: w.name, kind: w.kind, ...resultsSince(db, w.id, since) }));
}

/** Open workflow task items by team (FD-59's tile). */
export function openWorkflowTasks(db: Db): { team_key: string; count: number }[] {
  return db
    .prepare(
      `SELECT t.key AS team_key, COUNT(*) AS count FROM conversations c JOIN teams t ON t.id = c.team_id
       WHERE c.kind = 'operations' AND c.ops_type = 'workflow_task' AND c.status != 'resolved' GROUP BY t.key ORDER BY t.key`,
    )
    .all() as { team_key: string; count: number }[];
}

const NEXT_ACTION: Readonly<Record<string, string>> = {
  message: 'Send a message',
  assistant: 'Send an assistant message',
  call: 'Call (SMS until Calls is set up)',
  task: 'Open a task',
};

/** A run as the Runs tab lists it: the patient's name for an admin's view, its step and what happens next. */
export function runRow(db: Db, run: RunRaw, settings: CadenceSettings | null): RunRow {
  const stepId = run.state === 'active' || run.state === 'paused' ? (run.next_step_id ?? run.last_step_id) : run.last_step_id;
  const step = settings?.steps.find((s) => s.id === stepId) ?? null;
  const next_action =
    run.state === 'paused' ? 'Paused' : run.state === 'active' ? (step ? (NEXT_ACTION[step.kind] ?? 'Wait') : 'Finish') : 'None';
  return {
    id: run.id,
    patient_id: run.patient_id,
    conversation_id: run.conversation_id,
    name: run.patient_id !== null ? patientName(db, run.patient_id) : null,
    step_id: stepId,
    step_label: step?.label ?? null,
    state: run.state,
    next_due_at: run.state === 'active' ? run.next_due_at : null,
    next_action,
    exit_reason: run.exit_reason,
    goal: run.goal,
    goal_at: run.goal_at,
    started_at: run.created_at,
    ended_at: run.ended_at,
  };
}
