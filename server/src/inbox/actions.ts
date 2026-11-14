// Every staff action on a conversation (spec G1, §6.4): reply through the send gate, private note, approve or discard a
// draft, assign, team, labels, priority, snooze or resolve, the assistant switch, and linking a patient. Each change goes
// through FD-14's core with the caller as actor (one event per change; FD-23 keeps the promise current); a reply goes
// through FD-16's gate and nothing else sends. Errors are InboxError codes: never the id, the text or the name.

import { identify } from '../actions/identity.js';
import { runAction } from '../actions/run.js';
import { recordAudit, type AuditInput } from '../audit/index.js';
import type { Channel, ConversationActor, ConversationRow, ConversationStatus, GateDecision, InboxItem, MessageRow, Priority, TimelineEntry } from '../contracts.js';
import {
  addNote,
  addLabel,
  ConversationError,
  getConversation,
  getMessage,
  removeLabel,
  settleDraft,
  updateConversation,
} from '../conversations/core.js';
import { findCrmPatientsByAddress, getCrmPatient } from '../crm/read.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { sendThroughGate, type GateDeps } from '../gate/gate.js';
import { now as clockNow, realNowMs } from '../lib/clock.js';
import { getInboxItem } from './queries.js';
import { messageEntry, nameLookup } from './timeline.js';

/** The people who sign in: a staff member, or the owner as break-glass. */
export type InboxActor = Extract<ConversationActor, { kind: 'staff' } | { kind: 'break_glass' }>;

export type InboxErrorCode =
  | 'not_found'
  | 'unknown_patient'
  | 'unknown_staff'
  | 'unknown_team'
  | 'unknown_label'
  | 'invalid_input'
  | 'invalid_snooze'
  | 'draft_settled'
  | 'pending_draft';

/** The code is the whole message; `field` names the input that was refused, never its value. */
export class InboxError extends Error {
  override name = 'InboxError';
  readonly code: InboxErrorCode;
  readonly field: string | undefined;
  constructor(code: InboxErrorCode, field?: string) {
    super(code);
    this.code = code;
    this.field = field;
  }
}

const CORE_CODES: Record<ConversationError['code'], InboxErrorCode> = {
  invalid_address: 'invalid_input',
  not_found: 'not_found',
  not_staff: 'unknown_staff',
  already_settled: 'draft_settled',
  unknown_label: 'unknown_label',
  unknown_team: 'unknown_team',
  invalid_input: 'invalid_input',
};

/** FD-14's and the gate's refusals, in this module's codes. */
function guard<T>(fn: () => T, field?: string): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ConversationError) throw new InboxError(CORE_CODES[err.code], field);
    throw err;
  }
}

/** One write transaction; IMMEDIATE takes the write lock first, so a check and its write cannot be split by another connection. */
function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

const auditActor = (a: InboxActor): AuditInput['actor'] => (a.kind === 'staff' ? { kind: 'staff', id: a.id } : { kind: 'break_glass', id: null });

function need(db: Db, id: number): ConversationRow {
  const c = getConversation(db, id);
  if (!c) throw new InboxError('not_found');
  return c;
}

const itemOf = (db: Db, id: number): InboxItem => {
  const item = getInboxItem(db, id);
  if (!item) throw new InboxError('not_found');
  return item;
};

/** Characters as a person counts them: an emoji is one. */
const length = (s: string): number => Array.from(s).length;

// ───────────── reply, note and drafts ─────────────

const NOTE_MAX = 4000;
const SUBJECT_MAX = 300;
const REPLY_MAX: Partial<Record<Channel, number>> = { sms: 1600, whatsapp: 4096, email: 20_000 };
const REPLY_MAX_OTHER = 4096;

/** The words a reply on the conversation's channel may carry, and the subject (email only) that goes with them. */
function checkReply(c: ConversationRow, body: string, subject: string | null | undefined): string | null {
  const max = (c.channel !== null ? REPLY_MAX[c.channel] : undefined) ?? REPLY_MAX_OTHER;
  if (body.trim() === '' || length(body) > max) throw new InboxError('invalid_input', 'body');
  if (subject === undefined || subject === null || subject.trim() === '') return null;
  if (c.channel !== 'email' || length(subject) > SUBJECT_MAX) throw new InboxError('invalid_input', 'subject');
  return subject;
}

function entryOf(db: Db, decision: GateDecision): TimelineEntry | null {
  return decision.message ? messageEntry(decision.message, nameLookup(db)) : null;
}

/**
 * A staff reply, through the send gate as a `reply` with the caller as author and `client_ref` as its idempotency key:
 * a repeat returns the first decision. A block is an answer, not an error: the decision says why and nothing was sent.
 * A `client_ref` an approval in flight holds is refused (`invalid_input`, field `client_ref`) and nothing is sent: the
 * reply would take the key, and the approval would then settle its draft on the reply's decision.
 */
export async function sendReply(
  deps: GateDeps,
  id: number,
  actor: InboxActor,
  input: { body: string; subject?: string | null; client_ref: string },
): Promise<{ decision: GateDecision; entry: TimelineEntry | null }> {
  const c = need(deps.db, id);
  const subject = checkReply(c, input.body, input.subject);
  // Checked in the same synchronous step as the gate's reservation, before the first await.
  if (heldKeysOf(deps.db).has(input.client_ref)) throw new InboxError('invalid_input', 'client_ref');
  const decision = await guardAsync(
    () =>
      sendThroughGate(deps, {
        conversationId: id,
        content: { body: input.body, ...(subject !== null ? { subject } : {}) },
        author: actor,
        kind: 'reply',
        client_ref: input.client_ref,
      }),
    'client_ref',
  );
  return { decision, entry: entryOf(deps.db, decision) };
}

async function guardAsync<T>(fn: () => Promise<T>, field: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ConversationError) throw new InboxError(CORE_CODES[err.code], field);
    throw err;
  }
}

/** A private note: staff only, never a channel's. */
export function addStaffNote(db: Db, id: number, actor: InboxActor, body: string): TimelineEntry {
  if (body.trim() === '' || length(body) > NOTE_MAX) throw new InboxError('invalid_input', 'body');
  const note = guard(() => addNote(db, id, body, actor));
  return messageEntry(note, nameLookup(db));
}

// The drafts whose approval is in flight right now, per database: a second approval, or a discard, meanwhile is a
// second settle. A draft settles once, and its words go once.
const settling = new WeakMap<Db, Set<number>>();
const settlingOf = (db: Db): Set<number> => {
  let set = settling.get(db);
  if (!set) settling.set(db, (set = new Set()));
  return set;
};

// The client_refs of the approvals in flight, per database (FD-30, FD-24's N2): a draft's proposed actions sit between
// the key check and the gate's reservation, so the key is held here from the check until the approval settles.
const holding = new WeakMap<Db, Set<string>>();
const heldKeysOf = (db: Db): Set<string> => {
  let set = holding.get(db);
  if (!set) holding.set(db, (set = new Set()));
  return set;
};

function needDraft(db: Db, id: number, messageId: number): MessageRow {
  const m = getMessage(db, messageId);
  if (!m || m.conversation_id !== id || m.kind !== 'draft') throw new InboxError('not_found');
  return m;
}

interface ProposedAction {
  id: number;
  seq: number;
  name: string;
  input: string;
}

/** The draft's proposed actions still to run, in order: an earlier approval's `done` ones are skipped. */
function actionsToRun(db: Db, messageId: number): ProposedAction[] {
  return db
    .prepare("SELECT id, seq, name, input FROM draft_actions WHERE message_id = ? AND state IN ('proposed', 'failed') ORDER BY seq")
    .all(messageId) as ProposedAction[];
}

function settleAction(db: Db, actionId: number, state: 'done' | 'failed', code: string): void {
  db.prepare('UPDATE draft_actions SET state = ?, result_code = ?, updated_at = ? WHERE id = ?').run(state, code, clockNow().toISOString(), actionId);
}

/**
 * Runs the draft's proposed actions (FD-30) for real, in order, as the approving staff member: input, tier and
 * ownership are checked again by FD-29's runAction. `identify` runs first, so a household pick that lapsed since the
 * draft was written no longer counts. A failure stops there and is shown in the thread by the action's code; the
 * draft stays pending, and approving again skips the actions already done.
 */
async function runProposed(deps: AppDeps, id: number, messageId: number, actor: InboxActor): Promise<boolean> {
  const proposed = actionsToRun(deps.db, messageId);
  if (proposed.length === 0) return true;
  identify(deps, id);
  for (const a of proposed) {
    const r = await runAction(deps, id, a.name, JSON.parse(a.input) as unknown, {
      actor,
      dryRun: false,
      ...(actor.kind === 'staff' ? { approvedBy: actor.id } : {}),
      via: 'draft',
    });
    if (!r.ok) {
      settleAction(deps.db, a.id, 'failed', r.error);
      addNote(deps.db, id, `The draft was not sent: its proposed ${a.name} answered ${r.error}.`, { kind: 'system' });
      return false;
    }
    settleAction(deps.db, a.id, 'done', 'ok');
  }
  return true;
}

/**
 * Runs the draft's proposed actions (FD-30), then sends the draft's words, or the edited ones, through the gate as the
 * approving staff member, and settles the draft `sent` only when this call's own send went out. A failed action sends
 * nothing and leaves the draft pending (`invalid_input`, field `proposed_action`); so does a block or a failed send:
 * approve again with a new `client_ref`, or discard. A draft settles once: a second settle is `draft_settled`. A
 * `client_ref` any send already used, or an approval in flight holds, is refused (`invalid_input`, field
 * `client_ref`) and nothing runs.
 */
export async function approveDraft(
  deps: AppDeps,
  id: number,
  messageId: number,
  actor: InboxActor,
  input: { body?: string; client_ref: string },
): Promise<{ decision: GateDecision; entry: TimelineEntry | null }> {
  const { db } = deps;
  const c = need(db, id);
  const draft = needDraft(db, id, messageId);
  const flights = settlingOf(db);
  const held = heldKeysOf(db);
  if (draft.draft_state !== 'pending' || flights.has(messageId)) throw new InboxError('draft_settled');
  const body = input.body ?? draft.body;
  const subject = checkReply(c, body, input.body === undefined ? draft.subject : undefined);
  // The gate answers a key it knows with that key's earlier decision, a send that is not this draft's. A key names one
  // send, so a used one, or one an approval in flight holds, is refused and the draft stays pending. The checks and
  // both holds are one synchronous step, before the first await.
  if (held.has(input.client_ref) || db.prepare('SELECT 1 FROM send_log WHERE client_ref = ?').get(input.client_ref) !== undefined) {
    throw new InboxError('invalid_input', 'client_ref');
  }
  flights.add(messageId);
  held.add(input.client_ref);
  try {
    if (!(await runProposed(deps, id, messageId, actor))) throw new InboxError('invalid_input', 'proposed_action');
    const decision = await guardAsync(
      () =>
        sendThroughGate(deps, {
          conversationId: id,
          content: { body, ...(subject !== null ? { subject } : {}) },
          author: actor,
          kind: 'reply',
          client_ref: input.client_ref,
        }),
      'client_ref',
    );
    if (decision.outcome === 'sent') {
      try {
        settleDraft(db, messageId, 'sent', actor);
      } catch (err) {
        // The words went; the draft was settled by someone else in the meantime. Nothing to undo.
        if (!(err instanceof ConversationError && err.code === 'already_settled')) throw err;
      }
    }
    return { decision, entry: entryOf(db, decision) };
  } finally {
    flights.delete(messageId);
    held.delete(input.client_ref);
  }
}

/** Settles the draft `discarded`; its proposed actions that have not run are dropped (FD-30). */
export function discardDraft(db: Db, id: number, messageId: number, actor: InboxActor): void {
  need(db, id);
  needDraft(db, id, messageId);
  if (settlingOf(db).has(messageId)) throw new InboxError('draft_settled');
  guard(() => settleDraft(db, messageId, 'discarded', actor));
  db.prepare("UPDATE draft_actions SET state = 'dropped', updated_at = ? WHERE message_id = ? AND state IN ('proposed', 'failed')").run(
    clockNow().toISOString(),
    messageId,
  );
}

// ───────────── changes ─────────────

export function assignConversation(db: Db, id: number, actor: InboxActor, staffId: number | null): InboxItem {
  guard(() => updateConversation(db, id, { assignee_id: staffId }, actor));
  return itemOf(db, id);
}

export function setTeam(db: Db, id: number, actor: InboxActor, teamKey: string | null): InboxItem {
  write(db, () => {
    let teamId: number | null = null;
    if (teamKey !== null) {
      teamId = (db.prepare('SELECT id FROM teams WHERE key = ?').pluck().get(teamKey) as number | undefined) ?? null;
      if (teamId === null) throw new InboxError('unknown_team');
    }
    guard(() => updateConversation(db, id, { team_id: teamId }, actor));
  });
  return itemOf(db, id);
}

/** Removals first, then additions; one event for each label that changes. A label in both lists, or one that does not exist, changes nothing. */
export function changeLabels(db: Db, id: number, actor: InboxActor, change: { add?: string[]; remove?: string[] }): InboxItem {
  const add = change.add ?? [];
  const remove = change.remove ?? [];
  write(db, () => {
    need(db, id);
    if (add.some((k) => remove.includes(k))) throw new InboxError('invalid_input', 'remove');
    for (const key of [...add, ...remove]) {
      if (!db.prepare('SELECT 1 FROM labels WHERE key = ?').get(key)) throw new InboxError('unknown_label');
    }
    guard(() => {
      for (const key of remove) removeLabel(db, id, key, actor);
      for (const key of add) addLabel(db, id, key, actor);
    });
  });
  return itemOf(db, id);
}

export function setPriority(db: Db, id: number, actor: InboxActor, priority: Priority): InboxItem {
  guard(() => updateConversation(db, id, { priority }, actor));
  return itemOf(db, id);
}

const FULL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Snoozing needs a `snoozed_until` that is still ahead; any other status takes none. Resolving is refused while a draft
 * awaits approval: the check and the change share one transaction, so a draft cannot arrive between them.
 */
export function setStatus(db: Db, id: number, actor: InboxActor, change: { status: ConversationStatus; snoozed_until?: string }): InboxItem {
  write(db, () => {
    const cur = need(db, id);
    let until: string | undefined;
    if (change.status === 'snoozed') {
      const ms = change.snoozed_until !== undefined && FULL_TIME.test(change.snoozed_until) ? Date.parse(change.snoozed_until) : Number.NaN;
      if (!Number.isFinite(ms) || ms <= clockNow().getTime()) throw new InboxError('invalid_snooze', 'snoozed_until');
      until = new Date(ms).toISOString();
    } else if (change.snoozed_until !== undefined) {
      throw new InboxError('invalid_input', 'snoozed_until');
    }
    if (change.status === 'resolved' && cur.status !== 'resolved') {
      const pending = db.prepare("SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND kind = 'draft' AND draft_state = 'pending' LIMIT 1").get(id);
      if (pending) throw new InboxError('pending_draft');
    }
    guard(() => updateConversation(db, id, { status: change.status, ...(until !== undefined ? { snoozed_until: until } : {}) }, actor));
  });
  return itemOf(db, id);
}

const PAUSE_MINUTES = { min: 1, max: 10_080 } as const;

/** `paused` needs whole `minutes` from 1 to 10080 (a week) and ends then; `on` and `off` take none. */
export function setAssistant(db: Db, id: number, actor: InboxActor, change: { mode: 'on' | 'paused' | 'off'; minutes?: number }): InboxItem {
  let until: string | null = null;
  if (change.mode === 'paused') {
    const m = change.minutes;
    if (m === undefined || !Number.isInteger(m) || m < PAUSE_MINUTES.min || m > PAUSE_MINUTES.max) throw new InboxError('invalid_input', 'minutes');
    until = new Date(clockNow().getTime() + m * 60_000).toISOString();
  } else if (change.minutes !== undefined) {
    throw new InboxError('invalid_input', 'minutes');
  }
  guard(() => updateConversation(db, id, { assistant: change.mode, assistant_paused_until: until }, actor));
  return itemOf(db, id);
}

/**
 * What a staff link proves about the person writing: only what the spec's identity rule (§11.1) proves. An SMS or
 * WhatsApp number on file for that patient alone verifies. A number several patients share, a household or not, does
 * not: §11.1 asks first name and date of birth there, and a verified staff link would never lapse (FD-29's `identify`
 * leaves staff links alone). Anything else, voice (which also asks for last name and date of birth) and email
 * included, links the patient unverified.
 */
export function staffLinkTier(db: Db, conversation: Pick<ConversationRow, 'channel' | 'address'>, patientId: string): 'verified' | 'unverified' {
  const { channel, address } = conversation;
  if ((channel !== 'sms' && channel !== 'whatsapp') || address === null) return 'unverified';
  const holders = findCrmPatientsByAddress(db, channel, address);
  return holders.length === 1 && holders[0]?.id === patientId ? 'verified' : 'unverified';
}

/**
 * Links the patient (a mirror id) at the tier `staffLinkTier` gives, with the caller as actor, or unlinks and sets the
 * identity back to `unknown`. A re-link is a link under the same rule. A change is audited with both patient ids and
 * the identity; a patient the mirror does not hold changes nothing.
 */
export function linkPatient(db: Db, id: number, actor: InboxActor, patientId: string | null): InboxItem {
  write(db, () => {
    const cur = need(db, id);
    if (patientId !== null && !getCrmPatient(db, patientId)) throw new InboxError('unknown_patient');
    const next = guard(() =>
      updateConversation(db, id, patientId === null ? { patient_id: null, identity: 'unknown' } : { patient_id: patientId, identity: staffLinkTier(db, cur, patientId) }, actor),
    );
    if (next.patient_id !== cur.patient_id || next.identity !== cur.identity) {
      recordAudit(db, {
        actor: auditActor(actor),
        action: 'conversation.link_patient',
        target: { kind: 'conversation', id },
        detail: { patient_id: next.patient_id, previous_patient_id: cur.patient_id, identity: next.identity },
      });
    }
  });
  return itemOf(db, id);
}

// ───────────── opening a thread ─────────────

/** At most one `conversation.view` per caller and conversation in this window. */
export const VIEW_AUDIT_WINDOW_MS = 10 * 60_000;

/** Audits that the caller opened the thread, unless they did within the last ten minutes. List polling is not audited. */
export function recordView(db: Db, id: number, actor: InboxActor): void {
  const a = auditActor(actor);
  write(db, () => {
    // The audit log runs on real time, never the demo clock.
    const since = new Date(realNowMs() - VIEW_AUDIT_WINDOW_MS).toISOString();
    const seen = db
      .prepare(
        `SELECT 1 FROM audit_log WHERE action = 'conversation.view' AND actor_kind = ? AND actor_id IS ?
           AND target_kind = 'conversation' AND target_id = ? AND at > ? LIMIT 1`,
      )
      .get(a.kind, a.id ?? null, String(id), since);
    if (!seen) recordAudit(db, { actor: a, action: 'conversation.view', target: { kind: 'conversation', id } });
  });
}

// Read through audit_log_action_at; the plan is checked in reports/indexes.test.ts, which runs this very text.
export const OWNER_LIST_AUDIT_SQL = "SELECT 1 FROM audit_log WHERE action = 'conversation.list' AND actor_kind = 'break_glass' AND at > ? LIMIT 1";

/**
 * The owner's list reads are break-glass use, so they are audited, at most once per ten minutes; a staff member's list
 * polling is not.
 */
export function recordListRead(db: Db, actor: InboxActor): void {
  if (actor.kind !== 'break_glass') return;
  write(db, () => {
    const since = new Date(realNowMs() - VIEW_AUDIT_WINDOW_MS).toISOString();
    const seen = db.prepare(OWNER_LIST_AUDIT_SQL).get(since);
    if (!seen) recordAudit(db, { actor: auditActor(actor), action: 'conversation.list' });
  });
}
