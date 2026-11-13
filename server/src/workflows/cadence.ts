// The outreach-cadence engine (pattern 1, spec §6.5 "Scheduler", §6.3 "One send gate"). Each tick, per workflow: the
// exits of up to 500 active runs, then enrolment (up to 200 new runs), then the due steps it can claim (10 a workflow,
// 20 a tick, none after the deadline). Every step writes its run-step row, with its client_ref, before it sends, so a
// crash after the claim resends the same client_ref and the gate answers its first decision. Only task steps are
// claimed outside the send window or while outreach is paused. Logs carry ids, step ids, outcomes, reasons and error
// classes, never a name, an address or any text.

import { randomUUID } from 'node:crypto';
import { EXCLUSION_REASONS, type CadenceSettings, type CadenceStep, type ExclusionReason, type GateDecision } from '../contracts.js';
import { getConversation, openOperationsItem, updateConversation } from '../conversations/core.js';
import { ConversationError, type Actor } from '../conversations/types.js';
import { getCrmPatient } from '../crm/read.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { conversationFor, outreachPaused, sendThroughGate } from '../gate/gate.js';
import { isOptedOut } from '../gate/optOut.js';
import { inSendWindow, nextWindowStart } from '../gate/window.js';
import { realNowMs } from '../lib/clock.js';
import { fillTemplate } from '../lib/template.js';
import { addDays, zonedInstant } from '../lib/time.js';
import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { getPracticeProfile } from '../practice/profile.js';
// live.ts imports enrolment from here: each side uses the other only inside functions.
import { cadenceLive } from './live.js';
import { catchUp, nextStep, offsetOf } from './plan.js';
import {
  activeRunFor,
  checkAttribution,
  checkRunExits,
  claimDue,
  doneSteps,
  exitRun,
  getRun,
  lastInboundFor,
  practiceDay,
  releaseRun,
  resolveContacts,
  startRun,
  type Contact,
  type RunRaw,
} from './runs.js';
import { practiceValues, stepBody } from './templates.js';
import { cadenceSettingsSchema, type AudienceDef, type AudienceMember, type PatternEngine, type TickBudget, type WorkflowRecord } from './types.js';

export const EXIT_CHECKS_PER_TICK = 500;
export const NEW_RUNS_PER_TICK = 200;
export const TASKS_PER_DAY = 10;
export const RETRY_MS = 30 * 60_000;
export const STALE_MS = 14 * 86_400_000;

type Cadence = WorkflowRecord<CadenceSettings>;

const noExclusions = (): Record<ExclusionReason, number> =>
  Object.fromEntries(EXCLUSION_REASONS.map((r) => [r, 0])) as Record<ExclusionReason, number>;

const firstSendStep = (steps: readonly CadenceStep[]): CadenceStep | undefined => steps.find((s) => s.kind !== 'task');
export const channelOf = (step: CadenceStep): 'sms' | 'email' | 'preferred' => (step.kind === 'message' || step.kind === 'assistant' ? step.channel : 'sms');

export interface Eligible {
  member: AudienceMember;
  start: { step_id: string; due_at: Date; passed_offset: number | null };
}

/**
 * Who would enter now, by rank and then subject, and who is held back by which general filter. Writes nothing, so the
 * preview runs it too.
 */
export function enrolment(db: Db, wf: Cadence, audience: AudienceDef, now: Date): { eligible: Eligible[]; excluded: Record<ExclusionReason, number> } {
  const excluded = noExclusions();
  const eligible: Eligible[] = [];
  const profile = getPracticeProfile(db);
  const params = audience.parse(wf.settings.audience.params);
  const sendStep = firstSendStep(wf.settings.steps);
  const exists = db.prepare('SELECT 1 FROM workflow_runs WHERE workflow_id = ? AND subject_kind = ? AND subject_id = ? AND audience_ref = ?');
  const thread = db.prepare("SELECT assistant FROM conversations WHERE kind = 'patient' AND channel = ? AND address = ?");
  for (const m of audience.members(db, params, now)) {
    if (exists.get(wf.id, audience.subject, m.subject_id, m.audience_ref)) continue;
    const start = catchUp(wf.settings.steps, null, m.anchor, { now, lastSentAt: null, lastInboundAt: null, profile });
    if (!start) continue;
    const reason = ((): ExclusionReason | null => {
      if (audience.subject === 'patient') {
        const p = m.patient_id !== null ? getCrmPatient(db, m.patient_id) : null;
        if (!p || p.status !== 'active') return 'inactive';
      }
      if (sendStep) {
        const run = { subject_kind: audience.subject, patient_id: m.patient_id, conversation_id: m.conversation_id };
        // The resolver's first contact is the one the engine sends on, so the assistant_off check reads that thread.
        const { contacts, blocked } = resolveContacts(db, run, channelOf(sendStep));
        if (blocked) return blocked;
        const first = contacts[0] as Contact;
        if ((thread.get(first.channel, first.address) as { assistant: string } | undefined)?.assistant === 'off') return 'assistant_off';
      }
      if (m.patient_id !== null) {
        const kinds = [wf.kind ?? audience.kind, ...(audience.excludes_active ?? [])];
        if (kinds.some((k) => activeRunFor(db, m.patient_id as string, k) !== null)) return 'in_other_run';
      }
      return null;
    })();
    if (reason) excluded[reason] += 1;
    else eligible.push({ member: m, start });
  }
  eligible.sort((a, b) => a.member.rank - b.member.rank || (a.member.subject_id < b.member.subject_id ? -1 : a.member.subject_id > b.member.subject_id ? 1 : 0));
  // One episode at a time: the best-ranked member keeps a patient's run, the rest wait for it to end. An unlinked
  // subject has no patient to share, so none is folded.
  const held = new Set<string>();
  const kept = eligible.filter((e) => {
    const pid = e.member.patient_id;
    if (pid === null) return true;
    if (!held.has(pid)) {
      held.add(pid);
      return true;
    }
    excluded.in_other_run += 1;
    return false;
  });
  return { eligible: kept, excluded };
}

/** The opening of the send window on the next practice day. */
function nextDayWindow(now: Date, profile: PracticeProfile): Date {
  return nextWindowStart(zonedInstant(addDays(practiceDay(now), 1), '00:00', PRACTICE_TIME_ZONE), profile);
}

const tasksToday = (db: Db, workflowId: number, now: Date): number => {
  const from = zonedInstant(practiceDay(now), '00:00', PRACTICE_TIME_ZONE).toISOString();
  return db
    .prepare("SELECT COUNT(*) FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE r.workflow_id = ? AND s.outcome = 'task' AND s.at >= ?")
    .pluck()
    .get(workflowId, from) as number;
};

interface StepRow {
  id: number;
  attempt: number;
  channel: string | null;
  outcome: string;
  client_ref: string;
}

type StepOutcome = 'claimed' | 'sent' | 'failed' | 'blocked' | 'skipped' | 'deferred' | 'task';

/** One step's engine: the run, its workflow, and what it writes and logs. */
class StepContext {
  readonly db: Db;
  readonly actor: Actor;
  constructor(
    readonly deps: AppDeps,
    readonly wf: Cadence,
    readonly run: RunRaw,
    readonly step: CadenceStep | null,
    readonly now: Date,
    readonly profile: PracticeProfile,
  ) {
    this.db = deps.db;
    this.actor = { kind: 'workflow', key: wf.key };
  }

  insertRow(attempt: number, channel: string | null): StepRow {
    const step = this.step as CadenceStep;
    const ref = `wf:${this.run.id}:${step.id}:${attempt}`;
    const info = this.db
      .prepare("INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, ?, ?, ?, ?, ?, ?, 'claimed', ?)")
      .run(this.run.id, step.id, this.wf.version, attempt, step.kind, channel, ref, this.now.toISOString());
    return { id: Number(info.lastInsertRowid), attempt, channel, outcome: 'claimed', client_ref: ref };
  }

  settle(row: StepRow, outcome: StepOutcome, o: { reason?: string | null; message_id?: number | null; conversation_id?: number | null; item_id?: number | null } = {}): void {
    this.db
      .prepare('UPDATE workflow_run_steps SET outcome = ?, reason = ?, message_id = ?, conversation_id = ?, item_id = ? WHERE id = ?')
      .run(outcome, o.reason ?? null, o.message_id ?? null, o.conversation_id ?? null, o.item_id ?? null, row.id);
    this.deps.log.info(
      { workflow_id: this.wf.id, run_id: this.run.id, step_id: (this.step as CadenceStep).id, attempt: row.attempt, outcome, reason: o.reason ?? null },
      'workflow step',
    );
  }

  defer(until: Date): void {
    this.db.prepare('UPDATE workflow_runs SET next_due_at = ?, claimed_by = NULL, claim_until = NULL, updated_at = ? WHERE id = ?').run(
      until.toISOString(),
      this.now.toISOString(),
      this.run.id,
    );
  }

  exit(reason: 'no_address' | 'opted_out'): void {
    exitRun(this.db, this.run.id, reason, this.actor);
    this.deps.log.info({ workflow_id: this.wf.id, run_id: this.run.id, exit: reason }, 'workflow run');
  }

  /** An operations item for the run (a task step, or on_exhausted), linked to the patient; never a patient name. */
  openTask(ref: string, title: string, teamKey: string, priority: 'normal' | 'high'): number {
    const item = openOperationsItem(
      this.db,
      { ops_type: 'workflow_task', ops_ref: ref, title, payload: { workflow: this.wf.key, run: this.run.id }, priority, team_key: teamKey },
      this.actor,
    );
    if (this.run.patient_id !== null && item.conversation.patient_id !== this.run.patient_id) {
      updateConversation(this.db, item.conversation.id, { patient_id: this.run.patient_id }, this.actor);
    }
    return item.conversation.id;
  }

  /** Past this step: the next one by offset, or the run is exhausted (on_exhausted opens a task) and completed. */
  advance(sent: boolean): void {
    const step = this.step;
    const lastOffset = step ? offsetOf(step) : this.run.last_offset;
    const inbound = lastInboundFor(this.db, this.run);
    const done = [...doneSteps(this.db, { id: this.run.id, next_step_id: null })];
    const next = nextStep(this.wf.settings.steps, lastOffset, this.run.anchor, {
      now: this.now,
      lastSentAt: sent ? this.now : this.run.last_sent_at ? new Date(this.run.last_sent_at) : null,
      lastInboundAt: inbound ? new Date(inbound) : null,
      profile: this.profile,
      done,
    });
    const at = this.now.toISOString();
    if (next) {
      const due = next.due_at.toISOString();
      this.db
        .prepare(
          `UPDATE workflow_runs SET last_step_id = ?, last_offset = ?, next_step_id = ?, next_due_at = ?, first_due_at = ?,
             claimed_by = NULL, claim_until = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(step?.id ?? this.run.last_step_id, lastOffset, next.step_id, due, due, at, this.run.id);
      return;
    }
    this.db.prepare('UPDATE workflow_runs SET last_step_id = ?, last_offset = ?, next_step_id = NULL WHERE id = ?').run(step?.id ?? this.run.last_step_id, lastOffset, this.run.id);
    const ex = this.wf.settings.on_exhausted;
    if (ex) this.openTask(`wf:${this.run.id}:exhausted`, ex.title, ex.team_key, 'normal');
    exitRun(this.db, this.run.id, 'exhausted', this.actor);
    this.deps.log.info({ workflow_id: this.wf.id, run_id: this.run.id, exit: 'exhausted' }, 'workflow run');
  }
}

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/** One send of a step on one contact: the thread, the body, the gate. A thread this send created is resolved after. */
async function sendOn(c: StepContext, contact: Contact, row: StepRow, language: string | null, firstName: string | null, signal: AbortSignal): Promise<GateDecision | 'field_error' | 'invalid_address'> {
  const step = c.step as Exclude<CadenceStep, { kind: 'task' }>;
  let values: Record<string, string>;
  try {
    values = { ...practiceValues(c.db), first_name: firstName ?? '' };
    const audience = c.deps.scheduler.audiences.find((a) => a.key === c.wf.settings.audience.key);
    if (audience?.fieldValues) Object.assign(values, await audience.fieldValues(c.deps, c.run, signal));
  } catch {
    return 'field_error';
  }
  let conversationId: number;
  let created = false;
  try {
    if (c.run.subject_kind === 'conversation' && c.run.conversation_id !== null) conversationId = c.run.conversation_id;
    else {
      const opened = conversationFor(c.deps, { channel: contact.channel, address: contact.address, patient_id: c.run.patient_id }, c.actor);
      conversationId = opened.conversation.id;
      created = opened.created;
    }
  } catch (err) {
    if (err instanceof ConversationError) return 'invalid_address';
    throw err;
  }
  const body = stepBody(step, language, values);
  // An email needs a subject: the step's, else the practice's name.
  const subject = contact.channel === 'email' ? (step.kind !== 'call' && step.subject ? fillTemplate(step.subject, values) : c.profile.name) : null;
  const decision = await sendThroughGate(c.deps, {
    conversationId,
    content: { body, ...(subject !== null ? { subject } : {}) },
    author: c.actor,
    kind: 'proactive',
    workflow: { key: c.wf.key, priority: c.wf.kind ?? 'review' },
    client_ref: row.client_ref,
  });
  if (created) {
    // The inbox holds only threads waiting on staff: a thread opened for this send is resolved, unless the patient
    // wrote since; their reply reopens it (FD-14's recordInbound).
    const thread = getConversation(c.db, conversationId);
    if (thread && thread.last_inbound_at === null && thread.status !== 'resolved') updateConversation(c.db, conversationId, { status: 'resolved' }, c.actor);
  }
  return decision;
}

/** The step a claimed run is due. Returns 'batch_cap' when the gate holds the workflow for the day. */
async function runStep(deps: AppDeps, wf: Cadence, audience: AudienceDef, runId: number, now: Date, profile: PracticeProfile, open: boolean, budget: TickBudget, signal: AbortSignal): Promise<'ok' | 'batch_cap' | 'released'> {
  const db = deps.db;
  if (checkRunExits(db, wf, audience, runId, now) === 'exited') return 'ok';
  const run = getRun(db, runId) as RunRaw;
  const step = wf.settings.steps.find((s) => s.id === run.next_step_id) ?? null;
  const c = new StepContext(deps, wf, run, step, now, profile);
  if (!step) {
    c.advance(false);
    return 'ok';
  }
  const last = db.prepare('SELECT id, attempt, channel, outcome, client_ref FROM workflow_run_steps WHERE run_id = ? AND step_id = ? ORDER BY attempt DESC LIMIT 1').get(run.id, step.id) as StepRow | undefined;
  // After a crash a row still claimed is retried with its own client_ref: the gate answers its first decision.
  const resume = last?.outcome === 'claimed' ? last : null;
  let attempt = resume ? resume.attempt : (last?.attempt ?? 0) + 1;

  if (run.first_due_at !== null && now.getTime() - Date.parse(run.first_due_at) > STALE_MS) {
    c.settle(resume ?? c.insertRow(attempt, null), 'skipped', { reason: 'stale' });
    c.advance(false);
    return 'ok';
  }

  if (step.kind === 'task') {
    if (tasksToday(db, wf.id, now) >= TASKS_PER_DAY) {
      releaseRun(db, run.id);
      return 'released';
    }
    const row = resume ?? c.insertRow(attempt, null);
    const item = c.openTask(`wf:${run.id}:${step.id}`, step.title, step.team_key, step.priority ?? 'normal');
    c.settle(row, 'task', { item_id: item });
    c.advance(false);
    return 'ok';
  }

  if (!open || budget.sends <= 0 || realNowMs() > budget.deadlineMs) {
    releaseRun(db, run.id);
    return 'released';
  }
  const { contacts, listed, language, first_name, blocked } = resolveContacts(db, run, channelOf(step));
  // A resumed row keeps its channel first, even one opted out since: its client_ref gets the gate's first decision, or
  // the gate's opted_out answer. The resolver's others follow.
  const again = resume ? listed.find((x) => x.channel === resume.channel) : undefined;
  const ordered = again ? [again, ...contacts.filter((x) => x.channel !== again.channel)] : contacts;
  if (ordered.length === 0) {
    c.exit(blocked ?? 'no_address');
    return 'ok';
  }
  if (resume && !again) {
    // The mirror no longer offers the resumed row's channel (its flag off, or its address gone). Its client_ref cannot
    // be replayed on another channel, and the first attempt may already have gone out, so the step is skipped before
    // the tick counts a send. no_address is enrolment's and the exit's word for that state; opted_out is the gate's list.
    c.settle(resume, 'skipped', { reason: 'no_address' });
    c.advance(false);
    return 'ok';
  }
  budget.sends -= 1;
  for (let i = 0; i < ordered.length; i += 1) {
    const contact = ordered[i] as Contact;
    const row = i === 0 && resume && again ? resume : c.insertRow(attempt, contact.channel);
    attempt = row.attempt + 1;
    const decision = await sendOn(c, contact, row, language, first_name, signal);
    if (decision === 'field_error' || (typeof decision === 'object' && decision.outcome === 'failed')) {
      c.settle(row, 'failed', { reason: decision === 'field_error' ? 'field_values' : decision.error, message_id: decision === 'field_error' ? null : decision.message.id });
      const failures = db.prepare("SELECT COUNT(*) FROM workflow_run_steps WHERE run_id = ? AND step_id = ? AND outcome = 'failed'").pluck().get(run.id, step.id) as number;
      if (failures >= 2) c.advance(false);
      else c.defer(new Date(now.getTime() + RETRY_MS));
      return 'ok';
    }
    if (decision === 'invalid_address') {
      c.settle(row, 'blocked', { reason: 'invalid_address' });
      continue;
    }
    if (decision.outcome === 'sent') {
      c.settle(row, 'sent', { message_id: decision.message.id, conversation_id: decision.message.conversation_id });
      db.prepare('UPDATE workflow_runs SET last_sent_at = ?, conversation_id = coalesce(conversation_id, ?) WHERE id = ?').run(now.toISOString(), decision.message.conversation_id, run.id);
      c.advance(true);
      return 'ok';
    }
    const reason = decision.reason;
    const ids = { reason, message_id: decision.message?.id ?? null };
    switch (reason) {
      case 'invalid_address':
      case 'no_channel':
      case 'not_allowlisted':
        c.settle(row, 'blocked', ids);
        continue;
      case 'opted_out':
        c.settle(row, 'blocked', ids);
        if (ordered.slice(i + 1).some((x) => !isOptedOut(db, x.channel, x.address))) c.advance(false);
        else c.exit('opted_out');
        return 'ok';
      case 'outside_window':
      case 'paused':
        c.settle(row, 'deferred', ids);
        c.defer(decision.next_window_at ? new Date(decision.next_window_at) : nextWindowStart(now, profile));
        return 'ok';
      case 'batch_cap':
        c.settle(row, 'deferred', ids);
        c.defer(nextDayWindow(now, profile));
        return 'batch_cap';
      case 'call_state': {
        // A dial while the thread has a call that has not ended (FD-64): failed with its reason, then a failed send's retry.
        c.settle(row, 'failed', ids);
        const failures = db.prepare("SELECT COUNT(*) FROM workflow_run_steps WHERE run_id = ? AND step_id = ? AND outcome = 'failed'").pluck().get(run.id, step.id) as number;
        if (failures >= 2) c.advance(false);
        else c.defer(new Date(now.getTime() + RETRY_MS));
        return 'ok';
      }
      default:
        // daily_cap, weekly_cap (and reply_cap, which a workflow never meets): the next practice day's window.
        c.settle(row, 'deferred', ids);
        c.defer(nextDayWindow(now, profile));
        return 'ok';
    }
  }
  c.exit('no_address');
  return 'ok';
}

/** One tick of one cadence. `audiences` is the scheduler's list. */
export async function tickCadence(deps: AppDeps, wf: Cadence, now: Date, budget: TickBudget, signal: AbortSignal): Promise<void> {
  const db = deps.db;
  const audience = deps.scheduler.audiences.find((a) => a.key === wf.settings.audience.key);
  if (!audience) {
    deps.log.warn({ workflow_id: wf.id, reason: 'unknown_audience' }, 'workflow tick');
    return;
  }
  const profile = getPracticeProfile(db, deps.log);

  // Exits first, oldest check first.
  const active = db.prepare("SELECT id FROM workflow_runs WHERE workflow_id = ? AND state = 'active' ORDER BY checked_at, id LIMIT ?").pluck().all(wf.id, EXIT_CHECKS_PER_TICK) as number[];
  for (const id of active) checkRunExits(db, wf, audience, id, now);
  checkAttribution(db, audience, wf.id, now, EXIT_CHECKS_PER_TICK);

  // Enrolment: at most 200 new runs a tick, by rank and then subject.
  let added = 0;
  for (const e of enrolment(db, wf, audience, now).eligible) {
    if (added >= NEW_RUNS_PER_TICK) break;
    if (startRun(db, wf.id, audience.subject, e.member, e.start, now) !== null) added += 1;
  }

  // Sends: only task steps outside the window or while outreach is paused.
  const open = inSendWindow(now, profile) && !outreachPaused(db);
  const taskSteps = wf.settings.steps.filter((s) => s.kind === 'task').map((s) => s.id);
  const limit = Math.min(budget.perWorkflow, open ? budget.sends : TASKS_PER_DAY);
  const claimer = randomUUID();
  const ids = open ? claimDue(db, wf.id, now, limit, claimer) : claimDue(db, wf.id, now, limit, claimer, taskSteps);
  let stopped = false;
  for (const id of ids) {
    if (stopped || signal.aborted) {
      releaseRun(db, id);
      continue;
    }
    try {
      if ((await runStep(deps, wf, audience, id, now, profile, open, budget, signal)) === 'batch_cap') stopped = true;
    } catch (err) {
      deps.log.error({ workflow_id: wf.id, run_id: id, err_class: classOf(err) }, 'workflow step failed');
      releaseRun(db, id);
    }
  }
}

export const cadenceEngine: PatternEngine<CadenceSettings> = {
  pattern: 'cadence',
  settings: cadenceSettingsSchema,
  tick: tickCadence,
  // The app's audiences; the routes pass the scheduler's own list to cadenceLive.
  live: (db, wf, now) => ({ pattern: 'cadence', cadence: cadenceLive(db, wf, now) }),
};
