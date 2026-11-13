// A cadence's runs (spec §6.5 "Scheduler", "Exits"): enrolment's insert, the claim, the exits and the run actions.
// A claim is one conditional UPDATE with a 120 s lease in real time, so two processes never take one run at once; due
// times are practice time. Never imports store.ts: the engine imports this file, and store.ts imports the engines.

import { PRACTICE_TIME_ZONE, type CadenceKind, type CadenceSettings, type ExitCondition, type IsoTime, type PracticeProfile, type RunExitReason, type RunState } from '../contracts.js';
import { openOperationsItem, updateConversation } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import { isOptedOut } from '../gate/optOut.js';
import { nextWindowStart } from '../gate/window.js';
import { getCrmPatient } from '../crm/read.js';
import { nowIso, realNowMs, now as clockNow } from '../lib/clock.js';
import { addDays, localParts, zonedInstant } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { catchUp, gapMs, nextStep, offsetOf } from './plan.js';
import { cadenceSettingsSchema, WorkflowError, type AudienceDef, type AudienceMember, type RunRecord, type WorkflowRecord } from './types.js';

export const LEASE_MS = 120_000;
/** Runs that exited `replied` are checked for their goal this much longer (attribution). */
export const ATTRIBUTION_MS = 14 * 86_400_000;

export interface RunRaw extends RunRecord {
  rank: number;
  next_step_id: string | null;
  last_step_id: string | null;
  last_offset: number | null;
  next_due_at: IsoTime | null;
  first_due_at: IsoTime | null;
  claimed_by: string | null;
  claim_until: number | null;
  exit_reason: RunExitReason | null;
  goal: ExitCondition | null;
  goal_ref: string | null;
  goal_at: IsoTime | null;
  replied_at: IsoTime | null;
  checked_at: IsoTime | null;
  updated_at: IsoTime;
}

export function getRun(db: Db, id: number): RunRaw | null {
  return (db.prepare('SELECT r.*, w.key AS workflow_key FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.id = ?').get(id) as RunRaw | undefined) ?? null;
}

// ───────────── contacts ─────────────

export type SendChannel = 'sms' | 'email';
export interface Contact {
  channel: SendChannel;
  address: string;
}

/**
 * The channels the mirror allows, in order: the step's channel first (`preferred` is email when the mirror says email,
 * else sms), then the other. A channel whose contact flag is off or that has no address is left out; never WhatsApp. A
 * conversation subject uses its own conversation's channel and address. `language` is the mirror's. The opt-out list
 * is applied by resolveContacts, which is what enrolment, the send and the preview call.
 */
export function contactsFor(
  db: Db,
  run: Pick<RunRecord, 'subject_kind' | 'patient_id' | 'conversation_id'>,
  stepChannel: 'sms' | 'email' | 'preferred',
): { contacts: Contact[]; language: string | null; first_name: string | null } {
  const patient = run.patient_id !== null ? getCrmPatient(db, run.patient_id) : null;
  const named = { language: patient?.preferred_language ?? null, first_name: patient?.first_name ?? null };
  if (run.subject_kind === 'conversation') {
    const c = db.prepare('SELECT channel, address, patient_id FROM conversations WHERE id = ?').get(run.conversation_id) as
      | { channel: string | null; address: string | null; patient_id: string | null }
      | undefined;
    const ok = c !== undefined && c.address !== null && (c.channel === 'sms' || c.channel === 'email');
    // A thread linked to a patient (read now: it may have been linked since enrolment) honours that patient's flag for
    // its own channel, as a patient subject does; it never moves to the other channel.
    const linked = ok && c.patient_id !== null ? getCrmPatient(db, c.patient_id) : null;
    const flagOff = linked !== null && !(c?.channel === 'sms' ? linked.contact_sms : linked.contact_email);
    const contacts: Contact[] = ok && !flagOff ? [{ channel: c.channel as SendChannel, address: c.address as string }] : [];
    return { contacts, ...named };
  }
  if (!patient) return { contacts: [], ...named };
  const first: SendChannel = stepChannel === 'preferred' ? (patient.preferred_channel === 'email' ? 'email' : 'sms') : stepChannel;
  const order: SendChannel[] = first === 'sms' ? ['sms', 'email'] : ['email', 'sms'];
  const contacts: Contact[] = [];
  for (const channel of order) {
    if (channel === 'sms' && patient.contact_sms && patient.phone) contacts.push({ channel, address: patient.phone });
    if (channel === 'email' && patient.contact_email && patient.email) contacts.push({ channel, address: patient.email });
  }
  return { contacts, ...named };
}

/** The patient's latest inbound message on any of their threads (a conversation subject: its own thread). */
export function lastInboundFor(db: Db, run: Pick<RunRecord, 'subject_kind' | 'patient_id' | 'conversation_id'>): IsoTime | null {
  if (run.subject_kind === 'conversation') {
    return (db.prepare('SELECT last_inbound_at FROM conversations WHERE id = ?').pluck().get(run.conversation_id) as IsoTime | null | undefined) ?? null;
  }
  if (run.patient_id === null) return null;
  return (db.prepare("SELECT MAX(last_inbound_at) FROM conversations WHERE kind = 'patient' AND patient_id = ?").pluck().get(run.patient_id) as IsoTime | null) ?? null;
}

export interface Resolved {
  /** The contacts a step may use, in order: `contactsFor`'s, less every address on its channel's opt-out list. */
  contacts: Contact[];
  /** `contactsFor`'s list before the opt-out list: only a resumed row's own channel is taken from it. */
  listed: Contact[];
  language: string | null;
  first_name: string | null;
  /** Why no contact is left: `opted_out` when the patient had some and every one is opted out, else `no_address`. */
  blocked: 'no_address' | 'opted_out' | null;
}

/**
 * The one channel resolver (PM consult 28, ruling 4): enrolment, the send and the preview all call it, so the three
 * cannot disagree. An address on FD-16's opt-out list falls to the other channel, as a contact flag that is off does.
 * The gate stays the backstop for an opt-out written between this and the send.
 */
export function resolveContacts(db: Db, run: Pick<RunRecord, 'subject_kind' | 'patient_id' | 'conversation_id'>, stepChannel: 'sms' | 'email' | 'preferred'): Resolved {
  const found = contactsFor(db, run, stepChannel);
  const contacts = found.contacts.filter((c) => !isOptedOut(db, c.channel, c.address));
  const blocked = contacts.length > 0 ? null : found.contacts.length > 0 ? 'opted_out' : 'no_address';
  return { contacts, listed: found.contacts, language: found.language, first_name: found.first_name, blocked };
}

/** Every usable channel opted out (FD-16's isOptedOut); false when there is none to opt out of. */
export function optedOutEverywhere(db: Db, run: Pick<RunRecord, 'subject_kind' | 'patient_id' | 'conversation_id'>): boolean {
  return resolveContacts(db, run, 'preferred').blocked === 'opted_out';
}

// ───────────── enrolment and the claim ─────────────

/** A new run for a member at its catch-up step; null when the member already has one for this audience_ref. */
export function startRun(db: Db, workflowId: number, subject: 'patient' | 'conversation', m: AudienceMember, start: { step_id: string; due_at: Date; passed_offset: number | null }, now: Date): number | null {
  const at = now.toISOString();
  const due = new Date(Math.max(start.due_at.getTime(), now.getTime())).toISOString();
  const info = db
    .prepare(
      `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, conversation_id, audience_ref, anchor, rank, state,
         next_step_id, last_offset, next_due_at, first_due_at, checked_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    )
    .run(workflowId, subject, m.subject_id, m.patient_id, m.conversation_id, m.audience_ref, m.anchor, m.rank, start.step_id, start.passed_offset, due, due, at, at, at);
  return info.changes === 1 ? Number(info.lastInsertRowid) : null;
}

const CLAIMABLE = "state = 'active' AND next_due_at <= @now AND (claim_until IS NULL OR claim_until < @real)";

/**
 * Takes up to `limit` due runs for `claimer` with a 120 s lease, in one conditional UPDATE: a run another claimer holds
 * inside its lease is never taken. `stepIds` limits the claim to runs whose next step is one of them (tasks while the
 * window is closed or outreach is paused).
 */
export function claimDue(db: Db, workflowId: number, now: Date, limit: number, claimer: string, stepIds?: readonly string[]): number[] {
  if (limit <= 0 || (stepIds !== undefined && stepIds.length === 0)) return [];
  const steps = stepIds === undefined ? '' : ` AND next_step_id IN (SELECT value FROM json_each(@steps))`;
  const real = realNowMs();
  const rows = db
    .prepare(
      `UPDATE workflow_runs SET claimed_by = @claimer, claim_until = @until, updated_at = @at
       WHERE id IN (SELECT id FROM workflow_runs WHERE workflow_id = @wf AND ${CLAIMABLE}${steps} ORDER BY next_due_at, id LIMIT @limit)
         AND ${CLAIMABLE}
       RETURNING id`,
    )
    .all({ claimer, until: real + LEASE_MS, at: now.toISOString(), wf: workflowId, now: now.toISOString(), real, limit, steps: JSON.stringify(stepIds ?? []) }) as { id: number }[];
  return rows.map((r) => r.id).sort((a, b) => a - b);
}

/** Lets a claimed run go without changing it. */
export function releaseRun(db: Db, runId: number): void {
  db.prepare('UPDATE workflow_runs SET claimed_by = NULL, claim_until = NULL WHERE id = ?').run(runId);
}

/**
 * Holds the run's next step for `until` and lets it go (FD-49). The reason is the caller's to log. The date is the
 * patient's or staff's own, so the engine sends the step on it: `first_due_at` moves to it, so the stale rule counts
 * from the held date, and a reply already in is marked as counted (`replied_at`), so the quiet gap in checkRunExits
 * does not push the date. Only a reply after the last send is marked: a deferral by staff never makes a run "replied".
 */
export function deferRun(db: Db, runId: number, until: Date, _reason: string, _actor: Actor): void {
  const run = getRun(db, runId);
  if (!run || run.state !== 'active') return;
  const inbound = lastInboundFor(db, run);
  const counted = run.last_sent_at !== null && inbound !== null && inbound > run.last_sent_at ? inbound : run.replied_at;
  db.prepare("UPDATE workflow_runs SET next_due_at = ?, first_due_at = ?, replied_at = ?, claimed_by = NULL, claim_until = NULL, updated_at = ? WHERE id = ? AND state = 'active'").run(
    until.toISOString(),
    until.toISOString(),
    counted,
    nowIso(),
    runId,
  );
}

/** An operations item for a run (a task step, or on_exhausted), linked to the patient; never a patient name. */
export function openRunTask(
  db: Db,
  run: Pick<RunRecord, 'id' | 'patient_id'>,
  workflowKey: string,
  task: { ref: string; title: string; team_key: string; priority: 'normal' | 'high' },
  actor: Actor,
): number {
  const item = openOperationsItem(
    db,
    { ops_type: 'workflow_task', ops_ref: task.ref, title: task.title, payload: { workflow: workflowKey, run: run.id }, priority: task.priority, team_key: task.team_key },
    actor,
  );
  if (run.patient_id !== null && item.conversation.patient_id !== run.patient_id) {
    updateConversation(db, item.conversation.id, { patient_id: run.patient_id }, actor);
  }
  return item.conversation.id;
}

/**
 * Past a step: the next one by offset, or the run is exhausted (on_exhausted opens a task) and completed. One
 * transaction, and only for a run that is still `active` and still waiting on `step_id`, the step the caller read: two
 * callers that meet (a call's end and a due re-entry) advance the run once, and a stale caller changes nothing. `sent`
 * counts the step's own send as the run's last (the caller has written `last_sent_at` already, so it is the same
 * instant). The settings are the workflow's current version, read here; this file never imports store.ts. True when the
 * run was advanced.
 */
export function advanceRun(db: Db, runId: number, now: Date, actor: Actor, o: { step_id: string | null; sent?: boolean }): boolean {
  return write(db, () => {
    const run = getRun(db, runId);
    if (!run || run.state !== 'active' || run.next_step_id !== o.step_id) return false;
    const raw = db
      .prepare('SELECT v.settings FROM workflows w JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.version WHERE w.id = ?')
      .pluck()
      .get(run.workflow_id) as string | undefined;
    if (raw === undefined) return false;
    const settings = cadenceSettingsSchema.parse(JSON.parse(raw));
    const step = settings.steps.find((s) => s.id === o.step_id) ?? null;
    const lastOffset = step ? offsetOf(step) : run.last_offset;
    const inbound = lastInboundFor(db, run);
    const next = nextStep(settings.steps, lastOffset, run.anchor, {
      now,
      lastSentAt: o.sent === true ? now : run.last_sent_at ? new Date(run.last_sent_at) : null,
      lastInboundAt: inbound ? new Date(inbound) : null,
      profile: getPracticeProfile(db),
      done: doneSteps(db, { id: run.id, next_step_id: null }),
    });
    const at = now.toISOString();
    if (next) {
      const due = next.due_at.toISOString();
      db.prepare(
        `UPDATE workflow_runs SET last_step_id = ?, last_offset = ?, next_step_id = ?, next_due_at = ?, first_due_at = ?,
           claimed_by = NULL, claim_until = NULL, updated_at = ? WHERE id = ?`,
      ).run(step?.id ?? run.last_step_id, lastOffset, next.step_id, due, due, at, run.id);
      return true;
    }
    db.prepare('UPDATE workflow_runs SET last_step_id = ?, last_offset = ?, next_step_id = NULL WHERE id = ?').run(step?.id ?? run.last_step_id, lastOffset, run.id);
    const ex = settings.on_exhausted;
    if (ex) openRunTask(db, run, run.workflow_key, { ref: `wf:${run.id}:exhausted`, title: ex.title, team_key: ex.team_key, priority: 'normal' }, actor);
    exitRun(db, run.id, 'exhausted', actor);
    return true;
  });
}

/** Ends a run: `exhausted` completes it, any other reason exits it (FD-49). */
export function exitRun(db: Db, runId: number, reason: RunExitReason, _actor: Actor): void {
  const at = nowIso();
  const state: RunState = reason === 'exhausted' ? 'completed' : 'exited';
  db.prepare(
    `UPDATE workflow_runs SET state = ?, exit_reason = ?, next_due_at = NULL, claimed_by = NULL, claim_until = NULL, ended_at = ?, updated_at = ?,
       replied_at = CASE WHEN ? = 'replied' THEN coalesce(replied_at, ?) ELSE replied_at END
     WHERE id = ? AND state IN ('active', 'paused')`,
  ).run(state, reason, at, at, reason, at, runId);
}

/** Records the goal; a run still going ends on it. Either way its audience_ref is freed for a later episode. */
function reachGoal(db: Db, runId: number, goal: ExitCondition, met: { ref: string; at: IsoTime }): void {
  const at = nowIso();
  db.prepare(
    `UPDATE workflow_runs SET goal = ?, goal_ref = ?, goal_at = ?, audience_ref = audience_ref || '#' || id, updated_at = ?,
       state = CASE WHEN state IN ('active', 'paused') THEN 'exited' ELSE state END,
       exit_reason = CASE WHEN state IN ('active', 'paused') THEN ? ELSE exit_reason END,
       ended_at = coalesce(ended_at, ?), next_due_at = CASE WHEN state IN ('active', 'paused') THEN NULL ELSE next_due_at END,
       claimed_by = NULL, claim_until = NULL
     WHERE id = ? AND goal IS NULL`,
  ).run(goal, met.ref, met.at, at, goal, at, runId);
}

/** An active (or paused) run of a cadence kind for the patient. */
export function activeRunFor(db: Db, patientId: string, kind: CadenceKind): RunRecord | null {
  const row = db
    .prepare(
      `SELECT r.*, w.key AS workflow_key FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
       WHERE r.patient_id = ? AND w.kind = ? AND r.state IN ('active', 'paused') ORDER BY r.id LIMIT 1`,
    )
    .get(patientId, kind) as RunRaw | undefined;
  return row ?? null;
}

const params = (audience: AudienceDef, settings: CadenceSettings): Record<string, unknown> => audience.parse(settings.audience.params);

/**
 * The exits, in order: goal met; no longer matching; every usable channel opted out; an inbound after the run's last
 * send (replied when exit_on has it, else the quiet gap). A run that has not sent yet cannot have replied.
 */
export function checkRunExits(db: Db, wf: WorkflowRecord<CadenceSettings>, audience: AudienceDef, runId: number, now: Date): 'exited' | 'active' {
  const run = getRun(db, runId);
  if (!run || run.state !== 'active') return 'exited';
  const system: Actor = { kind: 'workflow', key: wf.key };
  db.prepare('UPDATE workflow_runs SET checked_at = ? WHERE id = ?').run(now.toISOString(), runId);
  const goal = audience.goal !== null ? audience.goalMet(db, run, now) : null;
  if (goal && audience.goal !== null) {
    reachGoal(db, runId, audience.goal, goal);
    return 'exited';
  }
  if (!audience.stillMatches(db, params(audience, wf.settings), run, now)) {
    exitRun(db, runId, 'not_eligible', system);
    return 'exited';
  }
  if (optedOutEverywhere(db, run)) {
    exitRun(db, runId, 'opted_out', system);
    return 'exited';
  }
  const inbound = lastInboundFor(db, run);
  if (run.last_sent_at !== null && inbound !== null && inbound > run.last_sent_at) {
    if (wf.settings.exit_on.includes('replied')) {
      exitRun(db, runId, 'replied', system);
      return 'exited';
    }
    // The quiet gap: the next step waits after the reply. A reply already counted (replied_at, which deferRun also
    // writes) is not applied again, so a step held for a date the patient gave is not pushed by an earlier reply.
    if (run.replied_at === null || inbound > run.replied_at) {
      const quiet = new Date(Date.parse(inbound) + gapMs(run.anchor)).toISOString();
      db.prepare('UPDATE workflow_runs SET replied_at = ?, next_due_at = max(coalesce(next_due_at, ?), ?) WHERE id = ?').run(inbound, quiet, quiet, runId);
    }
  }
  return 'active';
}

/** Runs that exited `replied` in the last 14 days and have no goal yet: their goal is still credited (attribution). */
export function checkAttribution(db: Db, audience: AudienceDef, workflowId: number, now: Date, limit: number): void {
  if (audience.goal === null) return;
  const since = new Date(now.getTime() - ATTRIBUTION_MS).toISOString();
  const ids = db
    .prepare("SELECT id FROM workflow_runs WHERE workflow_id = ? AND exit_reason = 'replied' AND goal IS NULL AND ended_at >= ? ORDER BY checked_at, id LIMIT ?")
    .pluck()
    .all(workflowId, since, limit) as number[];
  for (const id of ids) {
    const run = getRun(db, id) as RunRaw;
    db.prepare('UPDATE workflow_runs SET checked_at = ? WHERE id = ?').run(now.toISOString(), id);
    const met = audience.goalMet(db, run, now);
    if (met) reachGoal(db, id, audience.goal, met);
  }
}

// ───────────── re-planning and the run actions ─────────────

/** The step ids a run has passed: any step row but one still claimed or deferred, and not the step it waits on. */
export function doneSteps(db: Db, run: Pick<RunRaw, 'id' | 'next_step_id'>): string[] {
  const ids = db.prepare("SELECT DISTINCT step_id FROM workflow_run_steps WHERE run_id = ? AND outcome NOT IN ('claimed', 'deferred')").pluck().all(run.id) as string[];
  return ids.filter((s) => s !== run.next_step_id);
}

function planFacts(db: Db, run: RunRaw, now: Date) {
  const inbound = lastInboundFor(db, run);
  return {
    now,
    lastSentAt: run.last_sent_at ? new Date(run.last_sent_at) : null,
    lastInboundAt: inbound ? new Date(inbound) : null,
    profile: getPracticeProfile(db),
    done: doneSteps(db, run),
  };
}

function setNext(db: Db, runId: number, next: { step_id: string; due_at: Date } | null, now: Date, passedOffset?: number | null): void {
  const due = next ? next.due_at.toISOString() : now.toISOString();
  db.prepare(
    `UPDATE workflow_runs SET next_step_id = ?, next_due_at = ?, first_due_at = ?, last_offset = CASE WHEN ? THEN ? ELSE last_offset END, updated_at = ?
     WHERE id = ?`,
  ).run(next?.step_id ?? null, due, due, passedOffset !== undefined ? 1 : 0, passedOffset ?? null, now.toISOString(), runId);
}

/** After an edit: every active run's next step by its last offset (a run past the last step is exhausted at its next tick). */
export function replanRuns(db: Db, workflowId: number, settings: CadenceSettings): void {
  const now = clockNow();
  const ids = db.prepare("SELECT id FROM workflow_runs WHERE workflow_id = ? AND state = 'active'").pluck().all(workflowId) as number[];
  for (const id of ids) {
    const run = getRun(db, id) as RunRaw;
    setNext(db, id, nextStep(settings.steps, run.last_offset, run.anchor, planFacts(db, run, now)), now);
  }
}

const inState = (db: Db, id: number, states: readonly RunState[]): RunRaw => {
  const run = getRun(db, id);
  if (!run) throw new WorkflowError('not_found');
  if (!states.includes(run.state)) throw new WorkflowError('run_state');
  return run;
};

function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

export function pauseRun(db: Db, id: number): RunRaw {
  return write(db, () => {
    inState(db, id, ['active']);
    db.prepare("UPDATE workflow_runs SET state = 'paused', claimed_by = NULL, claim_until = NULL, updated_at = ? WHERE id = ?").run(nowIso(), id);
    return getRun(db, id) as RunRaw;
  });
}

/** Paused → active, re-planned so that nothing first due more than 7 days ago is sent. */
export function resumeRun(db: Db, id: number, settings: CadenceSettings): RunRaw {
  return write(db, () => {
    const run = inState(db, id, ['paused']);
    const now = clockNow();
    db.prepare("UPDATE workflow_runs SET state = 'active', updated_at = ? WHERE id = ?").run(now.toISOString(), id);
    const next = catchUp(settings.steps, run.last_offset, run.anchor, planFacts(db, run, now));
    setNext(db, id, next, now, next ? next.passed_offset : run.last_offset);
    return getRun(db, id) as RunRaw;
  });
}

export function stopRun(db: Db, id: number, actor: Actor): RunRaw {
  return write(db, () => {
    inState(db, id, ['active', 'paused']);
    exitRun(db, id, 'stopped', actor);
    return getRun(db, id) as RunRaw;
  });
}

/** The practice day of an instant. */
export const practiceDay = (at: Date): string => localParts(at, PRACTICE_TIME_ZONE).date;

/** The opening of the send window on the next practice day: where a day's cap, or a batch cap, holds a step. */
export function nextDayWindow(now: Date, profile: PracticeProfile): Date {
  return nextWindowStart(zonedInstant(addDays(practiceDay(now), 1), '00:00', PRACTICE_TIME_ZONE), profile);
}
