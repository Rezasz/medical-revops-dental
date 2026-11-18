// The one send gate (spec §6.3 "One send gate", §6.12). Every outbound patient message (assistant replies, staff
// replies, workflows, offers, ⌘K proposals) comes here: the gate decides, reserves, sends through the channel provider
// and records the outcome. It is the only code that asks the channel registry for a provider (scan.test.ts).
//
// The decision and the reservation run in one IMMEDIATE transaction, so two sends at once, on any connection, cannot
// both take the last slot of a cap. The provider's send runs outside it; the provider id is written straight after the
// send returns, before anything else is awaited, so a delivery status that follows at once finds its message.
// Logs and send_log carry ids, enum values and the address hash: never the address, the content or a name.

import { createHash } from 'node:crypto';
import { emailThreadFor } from '../channels/thread.js';
import { ChannelError, type ChannelProvider, type SendOptions } from '../channels/types.js';
import {
  OUTREACH_PRIORITIES,
  PRACTICE_TIME_ZONE,
  type BlockReason,
  type Channel,
  type ChannelErrorCode,
  type ConversationRow,
  type GateDecision,
  type GateRequest,
  type IsoTime,
  type MessageRow,
  type OutreachPriority,
} from '../contracts.js';
import { fixedMessage } from '../assistant/guardrails/messages.js';
import type { Lang } from '../assistant/guardrails/detect.js';
import { addressOk, getConversation, getMessage, openPatientConversation, recordOutbound, setDelivery } from '../conversations/core.js';
import { ConversationError, type Actor } from '../conversations/types.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow } from '../lib/clock.js';
import { addDays, localParts } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { isDemoAllowlisted } from './allowlist.js';
import { isOptedOut, optedOutSince } from './optOut.js';
import { decide, DEFAULT_BATCH_CAP, WEEK_DAYS, type GateFacts } from './rules.js';
import { nextWindowStart } from './window.js';

/** What the gate needs of the app: a worker or a test may pass just these. */
export type GateDeps = Pick<AppDeps, 'db' | 'log' | 'channels'> & { env: Pick<AppDeps['env'], 'DATA_MODE'> };

/**
 * The one exception a send may carry, which only the gate sets (sendOptOutConfirmation, sendEmergencyMessage): no field
 * of a GateRequest can ask for one.
 */
type GateException = 'none' | 'opt_out_confirmation' | 'emergency';

// ───────────── settings ─────────────

const PAUSED_KEY = 'outreach_paused';
const CAPS_KEY = 'outreach_batch_caps';

function setting(db: Db, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

/** "Pause all outreach": every proactive send is blocked while it is on; replies still go. Only false is off: any other value, or none, is on. */
export function outreachPaused(db: Db): boolean {
  return parseJson<unknown>(setting(db, PAUSED_KEY), null) !== false;
}

export function setOutreachPaused(db: Db, paused: boolean): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(PAUSED_KEY, JSON.stringify(paused));
}

/**
 * Workflow key → daily cap, or null when the setting is there but is not a map. No setting is no caps of its own (the
 * default applies). An entry that is not a whole number of zero or more is 0: a bad value never opens the gate wider.
 */
function readCaps(db: Db): Record<string, number> | null {
  const raw = parseJson<unknown>(setting(db, CAPS_KEY) ?? '{}', null);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const caps: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) caps[key] = Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0;
  return caps;
}

/** The caps as the settings view shows them. */
export function batchCaps(db: Db): Record<string, number> {
  return readCaps(db) ?? {};
}

/** A workflow's daily cap: its own entry, else the default; every workflow's is 0 while the setting cannot be read. */
const capFor = (caps: Record<string, number> | null, workflow: string | null): number =>
  caps === null ? 0 : workflow !== null && Object.hasOwn(caps, workflow) ? (caps[workflow] as number) : DEFAULT_BATCH_CAP;

// ───────────── helpers ─────────────

/** The address as send_log keeps it: a hash, so the log can count by address without holding one. */
export function addressKey(channel: string, address: string): string {
  return createHash('sha256').update(`${channel}:${address}`).digest('hex');
}

const practiceDay = (at: Date): string => localParts(at, PRACTICE_TIME_ZONE).date;

/** IMMEDIATE takes the write lock before the first read: no other connection can count between our count and our insert. */
function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

const KEY = /^[a-z][a-z0-9_]{0,63}$/;
/** A send answering a web request names it (FD-69, D6). */
const WEB_REF = /^web:(\d+)$/;
/** How long a web request makes a send a reply, on the practice clock its row is written with. */
const WEB_REQUEST_MS = 10 * 60_000;
const CLIENT_REF = /^[A-Za-z0-9_.:-]{1,128}$/;

/** A request no caller should make: refused with invalid_input before anything is read or written. */
function checkRequest(req: GateRequest): void {
  const bad = (): never => {
    throw new ConversationError('invalid_input');
  };
  if (req.author.kind === 'patient') bad();
  // The break-glass owner is a shared, nameless login: nothing reaches a patient as the owner, by any road.
  if (req.author.kind === 'break_glass') bad();
  if (req.kind !== 'reply' && req.kind !== 'proactive') bad();
  if (req.author.kind === 'workflow' && req.workflow === undefined) bad();
  // A workflow never replies: its sends are proactive (FD-31's and FD-44's; a booking answer goes out as the assistant's).
  if (req.author.kind === 'workflow' && req.kind !== 'proactive') bad();
  if (req.workflow !== undefined && (!KEY.test(req.workflow.key) || !(OUTREACH_PRIORITIES as readonly string[]).includes(req.workflow.priority))) bad();
  if (req.client_ref !== undefined && !CLIENT_REF.test(req.client_ref)) bad();
  if (typeof req.content?.body !== 'string') bad();
}

interface SendLogRow {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  outcome: 'reserved' | 'sent' | 'failed' | 'blocked';
  reason: string | null;
  at: string;
}

// ───────────── the facts ─────────────

/** Assistant messages that reached the patient since the thread last opened or last had a staff or business-phone message. */
function assistantMessages(db: Db, conversationId: number): number {
  const openedAt = db
    .prepare(
      `SELECT MAX(at) FROM conversation_events WHERE conversation_id = ?
         AND (type IN ('created', 'reopened') OR (type = 'status' AND json_extract(detail, '$.to') = 'open'))`,
    )
    .pluck()
    .get(conversationId) as string | null;
  const lastHuman = db
    .prepare(
      `SELECT MAX(id) FROM conversation_messages WHERE conversation_id = ? AND direction = 'out'
         AND author_kind IN ('staff', 'break_glass', 'business_phone') AND delivery NOT IN ('blocked', 'failed')`,
    )
    .pluck()
    .get(conversationId) as number | null;
  return db
    .prepare(
      `SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ? AND direction = 'out' AND author_kind = 'assistant'
         AND delivery NOT IN ('blocked', 'failed') AND id > ? AND created_at >= ?`,
    )
    .pluck()
    .get(conversationId, lastHuman ?? 0, openedAt ?? '') as number;
}

/**
 * When the latest message a person wrote that reached the patient was written: rule 3's time for a person's or the
 * system's reply, counted as FD-14 counts last_outbound_at. The list names who does not answer the patient (the
 * assistant, the system, a workflow), so an author kind added later counts as an answer: the stricter side.
 */
function lastPersonOutbound(db: Db, conversationId: number): IsoTime | null {
  return db
    .prepare(
      `SELECT MAX(created_at) FROM conversation_messages WHERE conversation_id = ? AND direction = 'out'
         AND author_kind NOT IN ('assistant', 'system', 'workflow') AND delivery IN ('sent', 'delivered', 'read')`,
    )
    .pluck()
    .get(conversationId) as IsoTime | null;
}

/**
 * When the latest message a person or the assistant wrote that reached the patient was written: rule 3's time for the
 * assistant's reply (FD-109). The system's and a workflow's messages (an opt-out or opt-in confirmation, the WhatsApp
 * text request, a waitlist offer, a reminder) do not answer the patient. The list names who does not answer, so an
 * author kind added later counts as an answer: the stricter side.
 */
function lastPersonOrAssistantOutbound(db: Db, conversationId: number): IsoTime | null {
  return db
    .prepare(
      `SELECT MAX(created_at) FROM conversation_messages WHERE conversation_id = ? AND direction = 'out'
         AND author_kind NOT IN ('system', 'workflow') AND delivery IN ('sent', 'delivered', 'read')`,
    )
    .pluck()
    .get(conversationId) as IsoTime | null;
}

/** A voice thread's call that has not ended (FD-64's calls table, read here so the gate imports nothing of calls/). */
interface LiveCall {
  provider_call_id: string;
  agent: boolean;
  message_floor: number;
}

/**
 * The thread's call that has not ended, an agent call first: the agent has it while handled_by is 'agent', it has not
 * been put through to the desk, and neither the desk nor the voicemail box picked it up (the provider forwards on its
 * own when the app is slow). Null: no call, so a voice send dials.
 */
function liveCallOf(db: Db, conversationId: number): LiveCall | null {
  const row = db
    .prepare(
      `SELECT provider_call_id, handled_by, answered_by, json_extract(facts, '$.forwarded') AS forwarded, message_floor FROM calls
        WHERE conversation_id = ? AND state != 'ended' ORDER BY (handled_by = 'agent') DESC, id DESC LIMIT 1`,
    )
    .get(conversationId) as { provider_call_id: string; handled_by: string | null; answered_by: string | null; forwarded: number | null; message_floor: number } | undefined;
  if (!row) return null;
  const agent = row.handled_by === 'agent' && row.forwarded !== 1 && row.answered_by !== 'desk' && row.answered_by !== 'voicemail';
  return { provider_call_id: row.provider_call_id, agent, message_floor: row.message_floor };
}

/** The assistant's messages in this call: rule 7's cap is per call on voice. */
function assistantMessagesInCall(db: Db, conversationId: number, floor: number): number {
  return db
    .prepare(
      `SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ? AND direction = 'out' AND author_kind = 'assistant'
         AND delivery NOT IN ('blocked', 'failed') AND id > ?`,
    )
    .pluck()
    .get(conversationId, floor) as number;
}

/**
 * The web request this send answers (FD-69, D6), or null. Only the assistant's or the system's send, naming the request
 * by its client_ref; the row must be this conversation's, open, and at most WEB_REQUEST_MS old by the gate's clock.
 * Nothing else a request carries can make one valid.
 */
function webRequestOf(db: Db, req: GateRequest, c: ConversationRow, now: Date): number | null {
  const m = WEB_REF.exec(req.client_ref ?? '');
  if (!m) return null;
  if (req.author.kind !== 'assistant' && req.author.kind !== 'system') return null;
  const id = Number(m[1]);
  if (!Number.isSafeInteger(id)) return null;
  const row = db.prepare('SELECT conversation_id, state, created_at FROM web_requests WHERE id = ?').get(id) as
    | { conversation_id: number; state: string; created_at: string }
    | undefined;
  if (!row || row.state !== 'open') return null;
  if (row.conversation_id !== c.id) return null;
  const age = now.getTime() - Date.parse(row.created_at);
  if (!(age >= 0 && age <= WEB_REQUEST_MS)) return null;
  return id;
}

function gather(
  deps: GateDeps,
  req: GateRequest,
  c: ConversationRow,
  provider: ChannelProvider | null,
  key: string,
  today: string,
  exception: GateException,
  call: LiveCall | null,
  webRequest: number | null,
): GateFacts {
  const { db } = deps;
  const channel = c.channel;
  const address = c.address;
  // The patient: their id across channels, this address for what was sent before the thread was linked, and every
  // thread now linked to them for what was sent on it before it was.
  const patient = `(address_key = ? OR (? IS NOT NULL AND (patient_id = ? OR conversation_id IN (SELECT id FROM conversations WHERE patient_id = ?))))`;
  const pid = c.patient_id;
  const patientToday = db
    .prepare(`SELECT priority FROM send_log WHERE kind = 'proactive' AND outcome != 'blocked' AND practice_day = ? AND ${patient} ORDER BY id`)
    .pluck()
    .all(today, key, pid, pid, pid) as (OutreachPriority | null)[];
  const patientWeek = db
    .prepare(`SELECT COUNT(*) FROM send_log WHERE kind = 'proactive' AND outcome != 'blocked' AND practice_day BETWEEN ? AND ? AND ${patient}`)
    .pluck()
    .get(addDays(today, -(WEEK_DAYS - 1)), today, key, pid, pid, pid) as number;
  const workflow = req.workflow?.key ?? null;
  const workflowToday = workflow
    ? (db.prepare("SELECT COUNT(*) FROM send_log WHERE workflow_key = ? AND practice_day = ? AND outcome != 'blocked'").pluck().get(workflow, today) as number)
    : 0;
  const caps = readCaps(db);
  return {
    conversation: c,
    addressValid: channel !== null && address !== null && addressOk(channel, address),
    hasProvider: provider !== null,
    fictional: deps.env.DATA_MODE === 'fictional',
    allowlisted: (channel === 'whatsapp' || channel === 'voice' || channel === 'sms') && address !== null && isDemoAllowlisted(db, address),
    optedOut: channel !== null && address !== null && isOptedOut(db, channel, address),
    optedOutAt: channel !== null && address !== null ? optedOutSince(db, channel, address) : null,
    confirmsOptOut: exception === 'opt_out_confirmation',
    emergency: exception === 'emergency',
    web_request: webRequest !== null ? 'valid' : 'none',
    lastPersonOutboundAt: lastPersonOutbound(db, c.id),
    lastPersonOrAssistantOutboundAt: lastPersonOrAssistantOutbound(db, c.id),
    paused: outreachPaused(db),
    assistantMessages: call !== null ? assistantMessagesInCall(db, c.id, call.message_floor) : assistantMessages(db, c.id),
    patientToday,
    patientWeek,
    workflowToday,
    batchCap: capFor(caps, workflow),
    call: call === null ? null : { agent: call.agent },
    voiceProvider:
      channel === 'voice' && provider !== null
        ? ((db.prepare('SELECT provider FROM integrations WHERE id = ?').pluck().get(provider.integrationId) as string | undefined) ?? null)
        : null,
    smsProvider:
      channel === 'sms' && provider !== null
        ? ((db.prepare('SELECT provider FROM integrations WHERE id = ?').pluck().get(provider.integrationId) as string | undefined) ?? null)
        : null,
    smsOptedOut: channel === 'voice' && address !== null && isOptedOut(db, 'sms', address),
  };
}

// ───────────── decide and reserve ─────────────

type Reserved =
  | { done: GateDecision; logId: number }
  | { done: null; logId: number; message: MessageRow; provider: ChannelProvider; to: string; content: { body: string; subject: string | null }; opts: SendOptions };

/** One transaction: the facts, the decision, the send_log row, and the message (pending, or blocked when a person wrote it). */
function decideAndReserve(deps: GateDeps, req: GateRequest, exception: GateException): Reserved {
  const { db } = deps;
  const c = getConversation(db, req.conversationId);
  if (!c) throw new ConversationError('not_found');
  const now = clockNow();
  const at = now.toISOString();
  const today = practiceDay(now);
  const profile = getPracticeProfile(db, deps.log);
  const channel: Channel | 'none' = c.channel ?? 'none';
  const key = addressKey(channel, c.address ?? '');
  const provider = c.kind === 'patient' && c.channel !== null ? deps.channels.forChannel(c.channel) : null;
  const call = c.kind === 'patient' && c.channel === 'voice' ? liveCallOf(db, c.id) : null;
  const webRequest = webRequestOf(db, req, c, now);
  const verdict = decide(req, gather(deps, req, c, provider, key, today, exception, call, webRequest), now, profile);

  const logId = Number(
    db
      .prepare(
        `INSERT INTO send_log (client_ref, conversation_id, channel, patient_id, address_key, kind, author_kind, workflow_key, priority,
           outcome, reason, practice_day, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        req.client_ref ?? null,
        c.id,
        channel,
        c.patient_id,
        key,
        verdict.kind,
        req.author.kind,
        req.workflow?.key ?? null,
        req.workflow?.priority ?? null,
        verdict.allowed ? 'reserved' : 'blocked',
        verdict.allowed ? null : verdict.reason,
        today,
        at,
      ).lastInsertRowid,
  );
  const linkMessage = (m: MessageRow): void => void db.prepare('UPDATE send_log SET message_id = ? WHERE id = ?').run(m.id, logId);

  if (!verdict.allowed) {
    // A workflow's refused message stays in send_log; a person's, or the system's, shows in the thread as blocked.
    let message: MessageRow | null = null;
    if (req.author.kind !== 'workflow' && c.kind === 'patient') {
      message = recordOutbound(db, c.id, { body: req.content.body, subject: req.content.subject ?? null, author: req.author, delivery: 'blocked' });
      linkMessage(message);
    }
    const next = verdict.next_window_at ? verdict.next_window_at.toISOString() : null;
    return { done: { outcome: 'blocked', reason: verdict.reason, message, next_window_at: next }, logId };
  }

  // The web request answers this one send (D6), in the reservation's transaction: a second send naming it, from any
  // connection, reads it answered and gets the proactive rules.
  if (webRequest !== null) db.prepare("UPDATE web_requests SET state = 'answered', answered_at = ? WHERE id = ? AND state = 'open'").run(at, webRequest);

  // Allowed: rule 1 saw a patient thread with an address and a provider.
  const to = c.address as string;
  const opts: SendOptions = { client_ref: `send_${logId}` };
  // Voice: a call turn, said into the live call, or with no call the dial's opening (FD-64).
  if (c.channel === 'voice' && call !== null) opts.call_id = call.provider_call_id;
  let subject = req.content.subject ?? null;
  if (c.channel === 'email') {
    const thread = emailThreadFor(db, c.id);
    subject ??= thread.subject;
    opts.in_reply_to = thread.in_reply_to;
    opts.references = thread.references;
  }
  const message = recordOutbound(db, c.id, {
    body: req.content.body,
    subject,
    author: req.author,
    delivery: 'pending',
    ...(c.channel === 'voice' ? { kind: 'call_turn' as const } : {}),
  });
  linkMessage(message);
  return { done: null, logId, message, provider: provider as ChannelProvider, to, content: { body: req.content.body, subject }, opts };
}

// ───────────── send ─────────────

// The sends still waiting on their provider, by client_ref, per database: a repeat that arrives meanwhile waits for the
// first and returns its decision.
const inFlight = new WeakMap<Db, Map<string, Promise<GateDecision>>>();

const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

// The sends between their reservation and their record, in this process (the demo reset's pause waits for them, FD-87).
let sendsOpen = 0;
const idleWaiters = new Set<() => void>();

/** True once no send is between its reservation and its record; false when `timeoutMs` passes first. */
export function gateIdle(timeoutMs: number): Promise<boolean> {
  if (sendsOpen === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const wake = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      idleWaiters.delete(wake);
      resolve(false);
    }, timeoutMs);
    idleWaiters.add(wake);
  });
}

function sendRecorded(): void {
  sendsOpen -= 1;
  if (sendsOpen > 0) return;
  const waiting = [...idleWaiters];
  idleWaiters.clear();
  for (const wake of waiting) wake();
}

async function deliver(deps: GateDeps, r: Extract<Reserved, { done: null }>): Promise<GateDecision> {
  const { db } = deps;
  let providerId: string;
  try {
    providerId = (await r.provider.send(r.to, r.content, r.opts)).provider_message_id;
  } catch (err) {
    const code: ChannelErrorCode = err instanceof ChannelError ? err.code : 'unavailable';
    write(db, () => {
      setDelivery(db, r.message.id, 'failed');
      db.prepare("UPDATE send_log SET outcome = 'failed', reason = ? WHERE id = ?").run(code, r.logId);
    });
    deps.log.warn({ send_id: r.logId, conversation_id: r.message.conversation_id, message_id: r.message.id, outcome: 'failed', reason: code, err_class: classOf(err) }, 'gate send');
    return { outcome: 'failed', message: getMessage(db, r.message.id) as MessageRow, error: code };
  }
  // Straight after the send returns, before any other await: a status the provider sends at once must find its message.
  write(db, () => {
    setDelivery(db, r.message.id, 'sent', providerId);
    db.prepare("UPDATE send_log SET outcome = 'sent' WHERE id = ?").run(r.logId);
  });
  deps.log.info({ send_id: r.logId, conversation_id: r.message.conversation_id, message_id: r.message.id, outcome: 'sent' }, 'gate send');
  return { outcome: 'sent', message: getMessage(db, r.message.id) as MessageRow };
}

/** The decision a client_ref already has: its send's, once it has one, or the one still in flight. */
function priorDecision(deps: GateDeps, clientRef: string, conversationId: number): GateDecision | Promise<GateDecision> | null {
  const { db } = deps;
  const row = db.prepare('SELECT id, conversation_id, message_id, outcome, reason, at FROM send_log WHERE client_ref = ?').get(clientRef) as SendLogRow | undefined;
  if (!row) return null;
  // A key names one send: used on another conversation it is the caller's mistake, never that conversation's decision.
  if (row.conversation_id !== conversationId) throw new ConversationError('invalid_input');
  const message = row.message_id !== null ? getMessage(db, row.message_id) : null;
  if (row.outcome === 'reserved') {
    const flying = inFlight.get(db)?.get(clientRef);
    if (flying) return flying;
  }
  if (row.outcome === 'sent' && message) return { outcome: 'sent', message };
  if (row.outcome === 'blocked') {
    const reason = row.reason as BlockReason;
    const next = reason === 'outside_window' ? nextWindowStart(new Date(row.at), getPracticeProfile(db, deps.log)).toISOString() : null;
    return { outcome: 'blocked', reason, message, next_window_at: next };
  }
  // Failed, or reserved by a process that stopped before its provider answered: nothing more is sent for this key.
  if (!message) throw new ConversationError('not_found');
  return { outcome: 'failed', message, error: (row.outcome === 'failed' ? row.reason : 'unavailable') as ChannelErrorCode };
}

export function sendThroughGate(deps: GateDeps, req: GateRequest): Promise<GateDecision> {
  return send(deps, req, 'none');
}

/**
 * The opt-out handler's confirmation of an opt-out (optOut.ts is its one caller: scan.test.ts): the one message an
 * opted-out address gets in answer to the opt-out itself. The request is built here, so no field a GateRequest carries
 * can ask for the exception.
 */
export function sendOptOutConfirmation(deps: GateDeps, conversationId: number, body: string, clientRef?: string): Promise<GateDecision> {
  const req: GateRequest = { conversationId, content: { body }, author: { kind: 'system' }, kind: 'reply', ...(clientRef !== undefined ? { client_ref: clientRef } : {}) };
  return send(deps, req, 'opt_out_confirmation');
}

/**
 * The assistant's 911 message on an emergency (FD-109; the engine is its one caller: scan.test.ts). The request is built
 * here (the fixed emergency_911 text, the assistant as author, a reply), so no field a GateRequest carries can ask for
 * the exception, and no caller sets the text. While the patient's latest message is at most REPLY_WINDOW_MS old it is a
 * reply, whatever practice message came after it, and the assistant's reply cap never holds it; rules 1, 2 and 4 hold.
 * It counts as the assistant's message, in the inbox and toward the cap of the replies after it.
 */
export function sendEmergencyMessage(deps: GateDeps, conversationId: number, lang: Lang, clientRef?: string): Promise<GateDecision> {
  const body = fixedMessage('emergency_911', lang, { humanName: '' });
  const req: GateRequest = { conversationId, content: { body }, author: { kind: 'assistant' }, kind: 'reply', ...(clientRef !== undefined ? { client_ref: clientRef } : {}) };
  return send(deps, req, 'emergency');
}

/** A client_ref's earlier decision, or this send decided and reserved. */
function reserveOnce(deps: GateDeps, req: GateRequest, exception: GateException): { prior: GateDecision | Promise<GateDecision> } | Reserved {
  if (req.client_ref !== undefined) {
    const prior = priorDecision(deps, req.client_ref, req.conversationId);
    if (prior) return { prior };
  }
  return decideAndReserve(deps, req, exception);
}

async function send(deps: GateDeps, req: GateRequest, exception: GateException): Promise<GateDecision> {
  checkRequest(req);
  const { db } = deps;
  // The client_ref lookup shares the reservation's transaction: a second connection with the same key waits for the
  // first's row and returns its decision, never a UNIQUE error. Everything up to the provider's send runs before the
  // first await, so a repeat of this client_ref in this process finds it in flight.
  const step = write(db, () => reserveOnce(deps, req, exception));
  if ('prior' in step) return step.prior;
  const reserved = step;
  if (reserved.done) {
    const d = reserved.done;
    const ids = { send_id: reserved.logId, conversation_id: req.conversationId, message_id: d.message?.id ?? null };
    deps.log.info({ ...ids, outcome: d.outcome, reason: d.outcome === 'blocked' ? d.reason : null }, 'gate send');
    return d;
  }
  // Nothing awaits between the reservation's write and here: the count opens with the reservation and closes when the send's
  // record is written (or its failure is), whichever way the job settles.
  sendsOpen += 1;
  const job = deliver(deps, reserved);
  void job.finally(sendRecorded).catch(() => {});
  if (req.client_ref !== undefined) {
    const ref = req.client_ref;
    let flights = inFlight.get(db);
    if (!flights) inFlight.set(db, (flights = new Map()));
    flights.set(ref, job);
    void job.finally(() => flights.delete(ref)).catch(() => {});
  }
  return job;
}

/**
 * The patient's thread for the channel and address, opened when there is none (FD-14's openPatientConversation): a
 * workflow or a staff member writing first opens the thread, then sends on it through the gate.
 */
export function conversationFor(
  deps: Pick<AppDeps, 'db'>,
  to: { channel: Channel; address: string; patient_id?: string | null },
  actor: Actor,
): { conversation: ConversationRow; created: boolean } {
  return openPatientConversation(deps.db, to, actor);
}
