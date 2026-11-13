// A cadence's call step on the voice provider (FD-66, spec §6.5, §6.10). While the practice is open the step places an
// outbound call through FD-16's gate, as the workflow, with FD-64's voice provider: a person who answers talks with the
// assistant (FD-44's hint gives it recall_reply), a machine gets FD-64's voicemail line, and a call nobody answered sends
// the step's text on the next practice day. Every attempt writes its run-step row first, with its client_ref; a row left
// claimed by a crash is resumed with its own. Nothing here imports cadence.ts, live.ts, today/engines.ts or calls/finish.ts
// by value (they import this file, or are imported by what does): the engine hands in a CallStepHost, readiness comes
// from calls/coverage.ts (it asks the registry for the call control, so nothing here does), and a call is read by its
// own query. Logs carry run, step, call and message ids, results
// and reasons: never a number, a name or the opening.

import { voiceReadiness } from '../calls/coverage.js';
import type { CallEndHandler, CallRecord } from '../calls/finish.js';
import { PRACTICE_TIME_ZONE, type CadenceKind, type CadenceStep, type PracticeProfile } from '../contracts.js';
import { getConversation, updateConversation } from '../conversations/core.js';
import { ConversationError, type Actor } from '../conversations/types.js';
import { getCrmPatient } from '../crm/read.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { conversationFor, sendThroughGate } from '../gate/gate.js';
import { isOptedOut } from '../gate/optOut.js';
import { nextWindowStart } from '../gate/window.js';
import { now as clockNow } from '../lib/clock.js';
import { fillTemplate } from '../lib/template.js';
import { addDays, weekdayOf, zonedInstant, type LocalTime } from '../lib/time.js';
import { isOpenAt, nextOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { advanceRun, deferRun, getRun, nextDayWindow, practiceDay, type RunRaw } from './runs.js';
import { practiceValues } from './templates.js';
import { cadenceSettingsSchema, type RunRecord } from './types.js';

/** How long a dial's result is waited for before the step looks at the call again. */
export const CALL_RESULT_WAIT_MS = 30 * 60_000;
/** A call that has not ended is waited for this many times; then the step moves on without a text. */
const PENDING_WAITS = 2;
const DEFAULT_AT: LocalTime = '10:00';
// A year of closed days is a profile that never opens; more than that is an error, not a loop.
const SEARCH_DAYS = 400;

/**
 * What a patient hears when they pick up, one per line of outreach: FD-66 adds recall, FD-73 adds speed_to_lead.
 * Placeholders: first_name, practice_name. Each says "virtual assistant", names only the practice and the first name
 * (nothing about care), passes detectOutbound, and ends with how to stop: FD-64's isSpokenOptOut reads the phrase.
 */
export const CALL_OPENINGS: { default: { en: string; es: string } } & Partial<Record<CadenceKind, { en: string; es: string }>> = {
  recall: {
    en: "Hi, this is the virtual assistant at {practice_name}, calling for {first_name}. It's time to plan your next visit — would you like me to find a time? If you'd rather not get these calls, just say stop calling.",
    es: 'Hola, le habla el asistente virtual de {practice_name}, llamando a {first_name}. Es momento de planear su próxima visita — ¿quiere que le busque un horario? Si prefiere no recibir estas llamadas, diga no me llamen.',
  },
  speed_to_lead: {
    en: "Hi {first_name}, this is {practice_name}'s virtual assistant, following up on your request for a visit. If you'd rather not get these calls, just say stop calling.",
    es: 'Hola {first_name}, le habla el asistente virtual de {practice_name}, para dar seguimiento a su solicitud de una visita. Si prefiere no recibir estas llamadas, diga no me llamen.',
  },
  default: {
    en: "Hi, this is the virtual assistant at {practice_name}, calling for {first_name}. Do you have a minute? If you'd rather not get these calls, just say stop calling.",
    es: 'Hola, le habla el asistente virtual de {practice_name}, llamando a {first_name}. ¿Tiene un minuto? Si prefiere no recibir estas llamadas, diga no me llamen.',
  },
};

export type CallResult = 'answered' | 'voicemail' | 'unanswered' | 'pending' | 'unknown';

/**
 * Pure. No record: unknown. A call that has not ended: pending. A machine: voicemail. Nobody picked up (no answer,
 * busy, failed, or lost before an answer): unanswered. Anyone else: answered, a person whose call was lost included.
 */
export function callResult(call: CallRecord | null): CallResult {
  if (call === null) return 'unknown';
  if (call.ended_at === null) return 'pending';
  if (call.answered_by === 'machine' || call.answered_by === 'voicemail') return 'voicemail';
  return call.answered_by === null ? 'unanswered' : 'answered';
}

/** Pure: the next open day after today (not a holiday, not a day without hours), at `at`. */
export function nextDayAt(now: Date, at: LocalTime, p: PracticeProfile): Date {
  const today = practiceDay(now);
  for (let i = 1; i <= SEARCH_DAYS; i += 1) {
    const date = addDays(today, i);
    if (p.holidays.includes(date) || p.hours[weekdayOf(date)] === null) continue;
    return zonedInstant(date, at, PRACTICE_TIME_ZONE);
  }
  throw new Error('the practice never opens');
}

/**
 * Whether a dial can be placed: an enabled voice channel and a model, as FD-64's voiceReadiness reads them. Coverage is
 * the inbound schedule and does not apply to a dial. The preview asks this too.
 */
export function dialReady(deps: AppDeps): boolean {
  const ready = voiceReadiness(deps);
  return ready.channel && ready.llm;
}

/** The words a patient hears on picking up: the line's opening in their language, filled. */
export function openingText(kind: CadenceKind | null, language: string | null, values: Record<string, string>): string {
  return fillTemplate((CALL_OPENINGS[kind ?? 'default'] ?? CALL_OPENINGS.default)[language === 'es' ? 'es' : 'en'], values);
}

// ───────────── the step ─────────────

export interface CallStepRow {
  id: number;
  attempt: number;
  channel: string | null;
  outcome: string;
  client_ref: string;
}

/** What the branch needs of the engine; the engine's StepContext satisfies it. */
export interface CallStepHost {
  readonly deps: AppDeps;
  readonly wf: { readonly id: number; readonly key: string; readonly kind: CadenceKind | null };
  readonly run: RunRaw;
  readonly now: Date;
  readonly profile: PracticeProfile;
  readonly actor: Actor;
  /** The attempt's row, claimed, with its client_ref. */
  insertRow(attempt: number, channel: string | null): CallStepRow;
  settle(row: CallStepRow, outcome: 'sent' | 'failed' | 'blocked' | 'skipped' | 'deferred', o?: { reason?: string | null; message_id?: number | null; conversation_id?: number | null }): void;
  /** The step's text by SMS through the engine's sends and gate table; never another channel. */
  sendFallback(resume: CallStepRow | null, attempt: number, signal: AbortSignal): Promise<'ok' | 'batch_cap'>;
}

type Step = Extract<CadenceStep, { kind: 'call' }>;
type Outcome = 'ok' | 'batch_cap';

interface EarlierRow {
  channel: string | null;
  outcome: string;
  reason: string | null;
  message_id: number | null;
}

const stepAt = (step: Step): LocalTime => ('day' in step.timing ? (step.timing.at ?? DEFAULT_AT) : DEFAULT_AT);

/** The call whose dial is this message, by its own query (finish.ts imports this file's handler). */
function callByDial(db: Db, messageId: number | null): CallRecord | null {
  if (messageId === null) return null;
  return (
    (db
      .prepare(
        `SELECT id, provider_call_id, conversation_id, direction, patient_id, handled_by, answered_by, end_reason, outcome, dial_message_id,
                started_at, ended_at FROM calls WHERE dial_message_id = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(messageId) as CallRecord | undefined) ?? null
  );
}

/**
 * The number a dial goes to: the mirror's `phone`, only when `contact_phone` is on, for a run with a linked patient. A
 * conversation subject has none (FD-73 decides calls to leads); a spoken "stop calling" turns Dentrix's preference off,
 * so the mirror reads off too.
 */
function dialTarget(db: Db, run: Pick<RunRecord, 'subject_kind' | 'patient_id'>): { phone: string; first_name: string; language: string | null; patient_id: string } | null {
  if (run.subject_kind !== 'patient' || run.patient_id === null) return null;
  const patient = getCrmPatient(db, run.patient_id);
  if (!patient || !patient.phone || !patient.contact_phone) return null;
  return { phone: patient.phone, first_name: patient.first_name, language: patient.preferred_language, patient_id: run.patient_id };
}

/**
 * Whether the step would call this run's patient now, as the preview shows it: the dial is ready and the number is
 * callable (phone and preference on) and has asked for neither no calls nor no texts. The time of day is not asked.
 */
export function willDial(deps: AppDeps, run: Pick<RunRecord, 'subject_kind' | 'patient_id'>): boolean {
  const target = dialReady(deps) ? dialTarget(deps.db, run) : null;
  return target !== null && !isOptedOut(deps.db, 'voice', target.phone) && !isOptedOut(deps.db, 'sms', target.phone);
}

function log(host: CallStepHost, step: Step, what: Record<string, unknown>): void {
  host.deps.log.info({ workflow_id: host.wf.id, run_id: host.run.id, step_id: step.id, ...what }, 'workflow call');
}

/**
 * A call step, inside the engine's claim (the window, the pause and one send of the tick's budget are already taken).
 * A resumed row (a crash after the claim) is redone with its own client_ref. Otherwise this step's earlier rows say what
 * is next, in this order: the text has gone → advance (it runs once a step); the latest dial's call has a result →
 * advance, wait (a call that has not ended, twice) or text; a dial that failed → text; else dial.
 */
export async function runCallStep(host: CallStepHost, step: Step, resume: CallStepRow | null, attempt: number, signal: AbortSignal): Promise<Outcome> {
  const { deps, run } = host;
  const db = deps.db;
  if (resume) return resume.channel === 'voice' ? dial(host, step, resume, attempt, signal) : host.sendFallback(resume, attempt, signal);

  const rows = db.prepare('SELECT channel, outcome, reason, message_id FROM workflow_run_steps WHERE run_id = ? AND step_id = ? ORDER BY attempt, id').all(run.id, step.id) as EarlierRow[];
  const move = (): Outcome => {
    advanceRun(db, run.id, host.now, host.actor, { step_id: run.next_step_id });
    return 'ok';
  };
  // A text that went out is the end of the step, even if the crash came before the run moved on.
  if (rows.some((r) => r.channel === 'sms' && r.outcome === 'sent')) return move();
  // A dial is a voice row settled sent or failed; a deferred or blocked one is not.
  const sent = rows.filter((r) => r.channel === 'voice' && r.outcome === 'sent').at(-1);
  if (sent) {
    const call = callByDial(db, sent.message_id);
    const result = callResult(call);
    log(host, step, { call_id: call?.id ?? null, message_id: sent.message_id, result });
    switch (result) {
      case 'answered':
      case 'voicemail':
      case 'unknown':
        return move();
      case 'pending': {
        if (rows.filter((r) => r.reason === 'call_pending').length >= PENDING_WAITS) return move();
        host.settle(host.insertRow(attempt, 'voice'), 'deferred', { reason: 'call_pending' });
        deferRun(db, run.id, new Date(host.now.getTime() + CALL_RESULT_WAIT_MS), 'call_pending', host.actor);
        return 'ok';
      }
      case 'unanswered':
        return host.sendFallback(null, attempt, signal);
    }
  }
  if (rows.some((r) => r.channel === 'voice' && r.outcome === 'failed')) return host.sendFallback(null, attempt, signal);
  return dial(host, step, null, attempt, signal);
}

/** The dial: the checks that send the text instead, the claim's open-hours rule, then the gate. */
async function dial(host: CallStepHost, step: Step, resume: CallStepRow | null, attempt: number, signal: AbortSignal): Promise<Outcome> {
  const { deps, run, now, profile, actor } = host;
  const db = deps.db;
  const target = dialTarget(db, run);
  if (resume) {
    // The mirror no longer offers a number: the resumed dial cannot be replayed, and may have gone out, so it is skipped
    // (as the engine skips a resumed row whose channel is gone).
    if (!target) {
      host.settle(resume, 'skipped', { reason: 'no_address' });
      advanceRun(db, run.id, now, actor, { step_id: run.next_step_id });
      return 'ok';
    }
  } else {
    // No phone line or model, no number to call, or the number asked for no calls: the text goes now. (A number that
    // texted STOP gets neither: the text's own SMS check, or the one below, skips the step.)
    if (!dialReady(deps) || !target || isOptedOut(db, 'voice', target.phone)) return host.sendFallback(null, attempt, signal);
    // An SMS STOP stops calls too: a patient who stopped texts did not ask to be phoned instead.
    if (isOptedOut(db, 'sms', target.phone)) return blockedOptOut(host, step, attempt);
    // Nobody is called when the practice is closed: a person who answers can be put through to the desk. The send window
    // (the gate's) is wider than the hours.
    if (!isOpenAt(now, profile)) {
      host.settle(host.insertRow(attempt, 'voice'), 'deferred', { reason: 'practice_closed' });
      deferRun(db, run.id, nextOpenAt(now, profile), 'practice_closed', actor);
      return 'ok';
    }
  }
  const row = resume ?? host.insertRow(attempt, 'voice');

  let conversationId: number;
  let created = false;
  try {
    const opened = conversationFor(deps, { channel: 'voice', address: target.phone, patient_id: target.patient_id }, actor);
    conversationId = opened.conversation.id;
    created = opened.created;
  } catch (err) {
    if (!(err instanceof ConversationError)) throw err;
    host.settle(row, 'blocked', { reason: 'invalid_address' });
    return host.sendFallback(null, row.attempt + 1, signal);
  }
  const opening = openingText(host.wf.kind, target.language, { ...practiceValues(db), first_name: target.first_name });
  const decision = await sendThroughGate(deps, {
    conversationId,
    content: { body: opening },
    author: actor,
    kind: 'proactive',
    workflow: { key: host.wf.key, priority: host.wf.kind ?? 'review' },
    client_ref: row.client_ref,
  });
  if (created) {
    // The inbox holds only threads waiting on staff: the thread this dial opened is resolved, unless the patient has
    // spoken since; their words on the call reopen it.
    const thread = getConversation(db, conversationId);
    if (thread && thread.last_inbound_at === null && thread.status !== 'resolved') updateConversation(db, conversationId, { status: 'resolved' }, actor);
  }

  const next = (until: Date, reason: string): void => deferRun(db, run.id, until, reason, actor);
  if (decision.outcome === 'sent') {
    host.settle(row, 'sent', { message_id: decision.message.id, conversation_id: decision.message.conversation_id });
    db.prepare('UPDATE workflow_runs SET last_sent_at = ?, conversation_id = coalesce(conversation_id, ?) WHERE id = ?').run(now.toISOString(), decision.message.conversation_id, run.id);
    next(new Date(now.getTime() + CALL_RESULT_WAIT_MS), 'call_pending');
    return 'ok';
  }
  if (decision.outcome === 'failed') {
    host.settle(row, 'failed', { reason: decision.error, message_id: decision.message.id });
    // A dial the provider refused counts as unanswered: the text goes on the next practice day.
    next(nextDayAt(now, stepAt(step), profile), 'call_failed');
    return 'ok';
  }
  const reason = decision.reason;
  const ids = { reason, message_id: decision.message?.id ?? null };
  switch (reason) {
    case 'call_state':
      // The thread has a call that has not ended: wait, and dial again. Never a failure, never a skip.
      host.settle(row, 'deferred', ids);
      next(new Date(now.getTime() + CALL_RESULT_WAIT_MS), 'call_state');
      return 'ok';
    case 'paused':
    case 'outside_window':
      host.settle(row, 'deferred', ids);
      next(decision.next_window_at ? new Date(decision.next_window_at) : nextWindowStart(now, profile), reason);
      return 'ok';
    case 'opted_out':
      host.settle(row, 'blocked', ids);
      advanceRun(db, run.id, now, actor, { step_id: run.next_step_id });
      return 'ok';
    case 'no_channel':
    case 'invalid_address':
    case 'not_allowlisted':
      host.settle(row, 'blocked', ids);
      return host.sendFallback(null, row.attempt + 1, signal);
    default:
      // daily_cap, weekly_cap and batch_cap (and reply_cap, which a workflow never meets): the next practice day's window.
      host.settle(row, 'deferred', ids);
      next(nextDayWindow(now, profile), reason);
      return reason === 'batch_cap' ? 'batch_cap' : 'ok';
  }
}

/** The number texted STOP (or the gate says so): no call and no text; the step is skipped, and the exit check ends a run opted out everywhere. */
function blockedOptOut(host: CallStepHost, step: Step, attempt: number): Outcome {
  host.settle(host.insertRow(attempt, 'voice'), 'blocked', { reason: 'opted_out' });
  advanceRun(host.deps.db, host.run.id, host.now, host.actor, { step_id: host.run.next_step_id });
  log(host, step, { result: 'opted_out' });
  return 'ok';
}

// ───────────── the end of the call ─────────────

/**
 * FD-64's seam: a call's end. It acts only on a call whose dial is a `voice` step row of a run that is still active and
 * still on that step, and once: the row's reason is set to `call:<result>` by a conditional update, and only the end
 * that wrote it goes on. A person or a machine used the step (the run advances: an answered call's words end the run
 * replied at its next exit check, a machine got the practice's number, neither is texted); nobody answered, so the text
 * goes on the next practice day, the dial being today's contact.
 */
export const workflowCallEnded: CallEndHandler = {
  key: 'workflow_call',
  async run(deps, call) {
    const db = deps.db;
    if (call.direction !== 'outbound' || call.dial_message_id === null) return;
    const row = db.prepare("SELECT id, run_id, step_id, version FROM workflow_run_steps WHERE message_id = ? AND channel = 'voice' AND outcome = 'sent'").get(call.dial_message_id) as
      | { id: number; run_id: number; step_id: string; version: number }
      | undefined;
    if (!row) return;
    const run = getRun(db, row.run_id);
    if (!run || run.state !== 'active' || run.next_step_id !== row.step_id) return;
    const result = callResult(call);
    if (result === 'pending' || result === 'unknown') return;
    const wrote = db.prepare('UPDATE workflow_run_steps SET reason = ? WHERE id = ? AND reason IS NULL').run(`call:${result}`, row.id).changes;
    if (wrote === 0) return;
    const actor: Actor = { kind: 'workflow', key: run.workflow_key };
    const now = clockNow();
    if (result === 'unanswered') {
      const raw = db.prepare('SELECT settings FROM workflow_versions WHERE workflow_id = ? AND version = ?').pluck().get(run.workflow_id, row.version) as string | undefined;
      const parsed = raw === undefined ? null : cadenceSettingsSchema.safeParse(JSON.parse(raw));
      const step = parsed?.success ? parsed.data.steps.find((s) => s.id === row.step_id) : undefined;
      deferRun(db, run.id, nextDayAt(now, step?.kind === 'call' ? stepAt(step) : DEFAULT_AT, getPracticeProfile(db)), 'call_unanswered', actor);
    } else advanceRun(db, run.id, now, actor, { step_id: row.step_id });
    deps.log.info({ workflow_id: run.workflow_id, run_id: run.id, step_id: row.step_id, call_id: call.id, result }, 'workflow call ended');
  },
};
