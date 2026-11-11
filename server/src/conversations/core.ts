// The one module that writes conversations, messages and their events (spec §6.3, §6.4). Every write runs in one
// transaction with its event; callers already inside a transaction join it (a savepoint). Times come from the
// clock, so the demo offset applies to every stamp.

import type {
  AuthorKind,
  Channel,
  ConversationRow,
  ConversationStatus,
  DeliveryState,
  EventDetail,
  EventRow,
  Identity,
  IsoTime,
  MediaRef,
  MessageRow,
  Priority,
} from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import { anyPhone } from '../lib/phone.js';
import { recomputePromise } from './promises.js';
import { ConversationError, type Actor, type InboundMessage, type InboundResult } from './types.js';

export { ConversationError };

type ConversationRaw = Omit<ConversationRow, 'payload'> & { payload: string };
type MessageRaw = Omit<MessageRow, 'media'> & { media: string };
type EventRaw = Omit<EventRow, 'detail'> & { detail: string };

const PHONE_CHANNELS: ReadonlySet<Channel> = new Set(['whatsapp', 'sms', 'voice']);

/**
 * Runs fn in one write transaction. IMMEDIATE takes the write lock before the first read, so a find-then-insert
 * (a thread, a duplicate check, an open item) cannot interleave with another connection's; inside a caller's
 * transaction better-sqlite3 turns it into a savepoint.
 */
function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

function toConversation(row: ConversationRaw): ConversationRow {
  return { ...row, payload: parseJson<Record<string, unknown>>(row.payload, {}) };
}

function toMessage(row: MessageRaw): MessageRow {
  return { ...row, media: parseJson<MediaRef[]>(row.media, []) };
}

function toEvent(row: EventRaw): EventRow {
  return { ...row, detail: parseJson<EventDetail>(row.detail, {}) };
}

function rawConversation(db: Db, id: number): ConversationRaw | undefined {
  return db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConversationRaw | undefined;
}

function needConversation(db: Db, id: number): ConversationRaw {
  const row = rawConversation(db, id);
  if (!row) throw new ConversationError('not_found');
  return row;
}

function messageById(db: Db, id: number): MessageRow {
  return toMessage(db.prepare('SELECT * FROM conversation_messages WHERE id = ?').get(id) as MessageRaw);
}

// ───────────── addresses ─────────────

/** Addresses arrive normalised; anything the channel's normaliser would change is refused rather than guessed at. */
export function addressOk(channel: Channel, address: string): boolean {
  if (typeof address !== 'string') return false;
  if (PHONE_CHANNELS.has(channel)) return anyPhone(address) === address;
  if (channel === 'email') return address.length <= 254 && address === address.toLowerCase() && /^[^@\s]+@[^@\s]+$/.test(address);
  return address.length >= 1 && address.length <= 128;
}

// ───────────── events ─────────────

// What an event detail may hold: ids, keys and enum values, never message text, names, phone numbers or emails.
// The check is a backstop, not a proof: it refuses spaces, symbols, long digit runs and separated phone numbers, but
// a single word such as a first name still fits the character class. Callers keep the rule; this catches slips.
const DETAIL_VALUE = /^[A-Za-z0-9_.:,-]{1,64}$/;
const DIGIT_RUN = /\d{7,}/; // seven digits in a row read as a phone number
const SEPARATED_PHONE = /\d{3}[-.]\d{3}[-.]\d{4}/; // 602-555-0142 and 602.555.0142; an ISO time has groups of 4-2-2
const DETAIL_KEY = /^[a-z][a-z0-9_]{0,31}$/;
const EVENT_TYPE = /^[a-z][a-z0-9_]{0,63}$/;

function checkDetail(type: string, detail: EventDetail): void {
  if (!EVENT_TYPE.test(type)) throw new ConversationError('invalid_input');
  for (const [key, value] of Object.entries(detail)) {
    if (!DETAIL_KEY.test(key)) throw new ConversationError('invalid_input');
    if (value === null || typeof value === 'boolean') continue;
    if (typeof value === 'number' && Number.isFinite(value)) continue;
    if (typeof value === 'string' && DETAIL_VALUE.test(value) && !DIGIT_RUN.test(value) && !SEPARATED_PHONE.test(value)) continue;
    throw new ConversationError('invalid_input');
  }
}

function actorColumns(actor: Actor): { kind: AuthorKind; id: number | null } {
  return { kind: actor.kind, id: actor.kind === 'staff' ? actor.id : null };
}

/** The events table has no column for a workflow's key, so it rides in the detail. */
function writeEvent(db: Db, conversationId: number, type: string, detail: EventDetail, actor: Actor, at: IsoTime): EventRow {
  // `workflow` is the actor's key: a caller's own value would be overwritten, so it is refused instead.
  if (Object.hasOwn(detail, 'workflow')) throw new ConversationError('invalid_input');
  const full: EventDetail = actor.kind === 'workflow' ? { ...detail, workflow: actor.key } : detail;
  checkDetail(type, full);
  const a = actorColumns(actor);
  const info = db
    .prepare('INSERT INTO conversation_events (conversation_id, at, actor_kind, actor_id, type, detail) VALUES (?, ?, ?, ?, ?, ?)')
    .run(conversationId, at, a.kind, a.id, type, JSON.stringify(full));
  return { id: Number(info.lastInsertRowid), conversation_id: conversationId, at, actor_kind: a.kind, actor_id: a.id, type, detail: full };
}

/** Appends an event of a later task's own type. Runs in the caller's transaction; the detail is checked, never stored if it holds text. */
export function addEvent(db: Db, conversationId: number, type: string, detail: EventDetail, actor: Actor, at: IsoTime = nowIso()): EventRow {
  if (type !== 'handoff') {
    needConversation(db, conversationId);
    return writeEvent(db, conversationId, type, detail, actor, at);
  }
  // A hand-off owes the patient a first reply even when the assistant stays on (PM consult 16), so the promise is
  // recomputed with the event, in the same transaction.
  return write(db, () => {
    needConversation(db, conversationId);
    const event = writeEvent(db, conversationId, type, detail, actor, at);
    recomputePromise(db, conversationId, new Date(at));
    return event;
  });
}

export function listEvents(db: Db, conversationId: number): EventRow[] {
  const rows = db.prepare('SELECT * FROM conversation_events WHERE conversation_id = ? ORDER BY id').all(conversationId) as EventRaw[];
  return rows.map(toEvent);
}

// ───────────── reads ─────────────

export function getConversation(db: Db, id: number): ConversationRow | null {
  const row = rawConversation(db, id);
  return row ? toConversation(row) : null;
}

const DEFAULT_PAGE = 100;
const MAX_PAGE = 500;

/** Oldest first. `limit` newest messages (before the message id `before`, when given), so a page walks back through a thread. */
export function listMessages(db: Db, conversationId: number, opts: { before?: number; limit?: number } = {}): MessageRow[] {
  const asked = Number.isFinite(opts.limit) ? Math.floor(opts.limit as number) : DEFAULT_PAGE;
  const limit = Math.min(Math.max(asked, 1), MAX_PAGE);
  const before = opts.before ?? null;
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT * FROM conversation_messages WHERE conversation_id = ? AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?
       ) ORDER BY id`,
    )
    .all(conversationId, before, before, limit) as MessageRaw[];
  return rows.map(toMessage);
}

// ───────────── messages ─────────────

interface NewMessage {
  conversationId: number;
  kind: MessageRow['kind'];
  direction: MessageRow['direction'];
  author: Actor;
  body: string;
  subject?: string | null;
  media?: MediaRef[];
  providerMessageId?: string | null;
  delivery?: DeliveryState | null;
  draftState?: MessageRow['draft_state'];
  at: IsoTime;
}

function insertMessage(db: Db, m: NewMessage): number {
  const a = actorColumns(m.author);
  const info = db
    .prepare(
      `INSERT INTO conversation_messages
         (conversation_id, kind, direction, author_kind, author_id, body, subject, media, provider_message_id, delivery, draft_state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      m.conversationId,
      m.kind,
      m.direction,
      a.kind,
      a.id,
      m.body,
      m.subject ?? null,
      JSON.stringify(m.media ?? []),
      m.providerMessageId || null,
      m.delivery ?? null,
      m.draftState ?? null,
      m.at,
      m.at,
    );
  return Number(info.lastInsertRowid);
}

function findPatientThread(db: Db, channel: Channel, address: string): ConversationRaw | undefined {
  return db.prepare("SELECT * FROM conversations WHERE kind = 'patient' AND channel = ? AND address = ?").get(channel, address) as
    | ConversationRaw
    | undefined;
}

/**
 * Opens the patient's thread for the channel and address without a message (a workflow or staff member writes first).
 * An existing thread is returned as it is, whatever its state or patient: linking a patient and raising identity stay
 * with updateConversation.
 */
export function openPatientConversation(
  db: Db,
  to: { channel: Channel; address: string; patient_id?: string | null },
  actor: Actor,
): { conversation: ConversationRow; created: boolean } {
  if (!addressOk(to.channel, to.address)) throw new ConversationError('invalid_address');
  const patientId = to.patient_id || null;
  // Refused before anything is written, and whether or not the thread exists: the id goes into an event's detail.
  if (patientId !== null) checkDetail('identified', { patient_id: patientId, identity: 'unverified' });
  return write(db, () => {
    const found = findPatientThread(db, to.channel, to.address);
    if (found) return { conversation: toConversation(found), created: false };
    const at = nowIso();
    const info = db
      .prepare(
        `INSERT INTO conversations (kind, channel, address, patient_id, identity, last_activity_at, created_at, updated_at)
         VALUES ('patient', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(to.channel, to.address, patientId, patientId ? 'unverified' : 'unknown', at, at, at);
    const id = Number(info.lastInsertRowid);
    writeEvent(db, id, 'created', {}, actor, at);
    // The link is recorded as updateConversation records one, so the thread's history says who linked the patient.
    if (patientId !== null) writeEvent(db, id, 'identified', { patient_id: patientId, identity: 'unverified' }, actor, at);
    return { conversation: toConversation(needConversation(db, id)), created: true };
  });
}

/** Finds or creates the patient's thread for the channel and address, and records the message in it. A repeated provider id writes nothing. */
export function recordInbound(db: Db, m: InboundMessage): InboundResult {
  if (!addressOk(m.channel, m.address)) throw new ConversationError('invalid_address');
  return write(db, () => {
    const at = nowIso();
    const patient: Actor = { kind: 'patient' };
    const found = findPatientThread(db, m.channel, m.address);

    if (found && m.provider_message_id) {
      const seen = db
        .prepare('SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND provider_message_id = ?')
        .get(found.id, m.provider_message_id);
      if (seen) return { conversation: toConversation(found), message: null, created: false, reopened: false, duplicate: true };
    }

    let id: number;
    let reopened = false;
    if (found) {
      id = found.id;
      if (found.status !== 'open') {
        db.prepare("UPDATE conversations SET status = 'open', snoozed_until = NULL WHERE id = ?").run(id);
        writeEvent(db, id, 'reopened', {}, patient, at);
        reopened = true;
      }
    } else {
      const info = db
        .prepare(
          `INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at)
           VALUES ('patient', ?, ?, ?, ?, ?)`,
        )
        .run(m.channel, m.address, at, at, at);
      id = Number(info.lastInsertRowid);
      writeEvent(db, id, 'created', {}, patient, at);
    }

    const messageId = insertMessage(db, {
      conversationId: id,
      kind: m.kind ?? 'message',
      direction: 'in',
      author: patient,
      body: m.body,
      subject: m.subject,
      media: m.media,
      providerMessageId: m.provider_message_id,
      at,
    });
    db.prepare('UPDATE conversations SET last_inbound_at = ?, last_activity_at = ?, updated_at = ? WHERE id = ?').run(at, at, at, id);
    recomputePromise(db, id, new Date(at));
    return {
      conversation: toConversation(needConversation(db, id)),
      message: messageById(db, messageId),
      created: !found,
      reopened,
      duplicate: false,
    };
  });
}

export function recordOutbound(
  db: Db,
  conversationId: number,
  m: {
    body: string;
    subject?: string | null;
    media?: MediaRef[];
    author: Actor;
    delivery: 'pending' | 'sent' | 'blocked' | 'failed';
    provider_message_id?: string | null;
    kind?: 'message' | 'call_turn';
  },
): MessageRow {
  return write(db, () => {
    needConversation(db, conversationId);
    // An inbound message's provider id is the patient's message: an outbound one claiming it is a caller's mistake,
    // refused by its code rather than left to the unique index.
    if (m.provider_message_id) {
      const inbound = db
        .prepare("SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND direction = 'in' AND provider_message_id = ?")
        .get(conversationId, m.provider_message_id);
      if (inbound) throw new ConversationError('invalid_input');
    }
    // A replayed echo (a from_me message seen again after a reconnect) names a provider id the thread already holds.
    if (m.provider_message_id) {
      const seen = db
        .prepare("SELECT * FROM conversation_messages WHERE conversation_id = ? AND direction = 'out' AND provider_message_id = ?")
        .get(conversationId, m.provider_message_id) as MessageRaw | undefined;
      if (seen) return toMessage(seen);
    }
    const at = nowIso();
    const id = insertMessage(db, {
      conversationId,
      kind: m.kind ?? 'message',
      direction: 'out',
      author: m.author,
      body: m.body,
      subject: m.subject,
      media: m.media,
      providerMessageId: m.provider_message_id,
      delivery: m.delivery,
      at,
    });
    // Only a message the provider took counts as a reply. Pending may still fail, and a blocked or failed one never
    // reached the patient; setDelivery moves last_outbound_at when a pending message is sent.
    const reached = m.delivery === 'sent';
    db.prepare(
      `UPDATE conversations SET last_activity_at = ?, updated_at = ?,
         last_outbound_at = CASE WHEN ? THEN MAX(COALESCE(last_outbound_at, ''), ?) ELSE last_outbound_at END WHERE id = ?`,
    ).run(at, at, reached ? 1 : 0, at, conversationId);
    recomputePromise(db, conversationId, new Date(at));
    return messageById(db, id);
  });
}

const DELIVERY_RANK: Partial<Record<DeliveryState, number>> = { pending: 0, sent: 1, delivered: 2, read: 3 };

function deliveryMayMove(from: DeliveryState | null, to: DeliveryState | null): boolean {
  if (from === null || to === null) return false;
  if (from === 'blocked' || from === 'failed') return false; // both end the message's life
  if (to === 'blocked') return false; // the gate records a refusal as blocked when it creates the message
  if (to === 'failed') return from === 'pending' || from === 'sent';
  return (DELIVERY_RANK[to] ?? -1) > (DELIVERY_RANK[from] ?? 99);
}

/** Forward only: pending, sent, delivered, read; failed from pending or sent. A move that is not allowed changes nothing and answers false. */
export function setDelivery(db: Db, messageId: number, delivery: MessageRow['delivery'], providerMessageId?: string): boolean {
  return write(db, () => {
    const row = db
      .prepare("SELECT conversation_id, delivery, created_at FROM conversation_messages WHERE id = ? AND direction = 'out'")
      .get(messageId) as { conversation_id: number; delivery: DeliveryState; created_at: IsoTime } | undefined;
    if (!row || !deliveryMayMove(row.delivery, delivery)) return false;
    const at = nowIso();
    db.prepare(
      'UPDATE conversation_messages SET delivery = ?, provider_message_id = COALESCE(provider_message_id, ?), updated_at = ? WHERE id = ?',
    ).run(delivery, providerMessageId ?? null, at, messageId);
    // The message first reached the provider (sent, or delivered or read when sent was never reported). It counts from
    // when it was written, not confirmed: a patient message that came in meanwhile is still newer than it (the send
    // gate's reply rule), and an older message confirmed late never moves the time back.
    if (row.delivery === 'pending' && (delivery === 'sent' || delivery === 'delivered' || delivery === 'read')) {
      db.prepare("UPDATE conversations SET last_outbound_at = MAX(COALESCE(last_outbound_at, ''), ?), updated_at = ? WHERE id = ?").run(
        row.created_at,
        at,
        row.conversation_id,
      );
    }
    // A message that was sent and then failed never reached the patient: the time goes back to the last one that did.
    if (row.delivery === 'sent' && delivery === 'failed') {
      db.prepare(
        `UPDATE conversations SET updated_at = ?, last_outbound_at = (
           SELECT MAX(created_at) FROM conversation_messages
           WHERE conversation_id = ? AND direction = 'out' AND delivery IN ('sent', 'delivered', 'read')
         ) WHERE id = ?`,
      ).run(at, row.conversation_id, row.conversation_id);
    }
    // A reply that failed to send no longer answers the patient, so the promise it had ended comes back.
    if (delivery === 'failed') recomputePromise(db, row.conversation_id, new Date(at));
    return true;
  });
}

/** One message by id; null when there is none. */
export function getMessage(db: Db, id: number): MessageRow | null {
  const row = db.prepare('SELECT * FROM conversation_messages WHERE id = ?').get(id) as MessageRaw | undefined;
  return row ? toMessage(row) : null;
}

export function findOutboundByProviderId(db: Db, channel: Channel, providerMessageId: string): MessageRow | null {
  const row = db
    .prepare(
      `SELECT m.* FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.channel = ? AND m.direction = 'out' AND m.provider_message_id = ? ORDER BY m.id LIMIT 1`,
    )
    .get(channel, providerMessageId) as MessageRaw | undefined;
  return row ? toMessage(row) : null;
}

/** A note or a draft is staff-side: it moves last_activity_at but is never patient or outbound activity. */
function addInternal(db: Db, conversationId: number, kind: 'note' | 'draft', body: string, author: Actor): MessageRow {
  return write(db, () => {
    needConversation(db, conversationId);
    const at = nowIso();
    const id = insertMessage(db, {
      conversationId,
      kind,
      direction: 'internal',
      author,
      body,
      draftState: kind === 'draft' ? 'pending' : null,
      at,
    });
    db.prepare('UPDATE conversations SET last_activity_at = ?, updated_at = ? WHERE id = ?').run(at, at, conversationId);
    writeEvent(db, conversationId, kind, { message_id: id }, author, at);
    if (kind === 'draft') recomputePromise(db, conversationId, new Date(at)); // a pending draft is an approval promise
    return messageById(db, id);
  });
}

export function addNote(db: Db, conversationId: number, body: string, author: Actor): MessageRow {
  return addInternal(db, conversationId, 'note', body, author);
}

export function addDraft(db: Db, conversationId: number, body: string, author: Actor): MessageRow {
  return addInternal(db, conversationId, 'draft', body, author);
}

/** A draft ends once, as sent or discarded; a second settle throws already_settled. */
export function settleDraft(db: Db, messageId: number, state: 'sent' | 'discarded', actor: Actor): void {
  write(db, () => {
    const row = db.prepare("SELECT conversation_id, draft_state FROM conversation_messages WHERE id = ? AND kind = 'draft'").get(messageId) as
      | { conversation_id: number; draft_state: string }
      | undefined;
    if (!row) throw new ConversationError('not_found');
    if (row.draft_state !== 'pending') throw new ConversationError('already_settled');
    const at = nowIso();
    db.prepare('UPDATE conversation_messages SET draft_state = ?, updated_at = ? WHERE id = ?').run(state, at, messageId);
    writeEvent(db, row.conversation_id, 'draft_settled', { message_id: messageId, state }, actor, at);
    recomputePromise(db, row.conversation_id, new Date(at));
  });
}

// ───────────── the assistant ─────────────

/**
 * Whether the assistant may act on the conversation at `at`: on, or paused with an end time that has come. A pause
 * keeps `assistant = 'paused'` after its time passes (nothing flips it back), so readers ask this instead of the column.
 */
export function assistantActive(c: ConversationRow, at: IsoTime): boolean {
  if (c.assistant === 'on') return true;
  if (c.assistant !== 'paused' || c.assistant_paused_until === null) return false;
  return Date.parse(c.assistant_paused_until) <= Date.parse(at);
}

// ───────────── operations items ─────────────

function teamIdByKey(db: Db, key: string): number {
  const row = db.prepare('SELECT id FROM teams WHERE key = ?').get(key) as { id: number } | undefined;
  if (!row) throw new ConversationError('unknown_team');
  return row.id;
}

/** An exception, approval, callback or delivery item. An open item with the same ops_ref is returned, not duplicated. */
export function openOperationsItem(
  db: Db,
  item: { ops_type: string; ops_ref?: string | null; title: string; payload: unknown; priority?: Priority; team_key?: string | null },
  actor: Actor,
): { conversation: ConversationRow; created: boolean } {
  return write(db, () => {
    const ref = item.ops_ref || null;
    if (ref !== null) {
      const open = db
        .prepare("SELECT * FROM conversations WHERE kind = 'operations' AND ops_ref = ? AND status != 'resolved'")
        .get(ref) as ConversationRaw | undefined;
      if (open) return { conversation: toConversation(open), created: false };
    }
    const teamId = item.team_key ? teamIdByKey(db, item.team_key) : null;
    const at = nowIso();
    const info = db
      .prepare(
        `INSERT INTO conversations (kind, ops_type, ops_ref, title, payload, priority, team_id, last_activity_at, created_at, updated_at)
         VALUES ('operations', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(item.ops_type, ref, item.title, JSON.stringify(item.payload ?? {}), item.priority ?? 'normal', teamId, at, at, at);
    const id = Number(info.lastInsertRowid);
    writeEvent(db, id, 'created', {}, actor, at);
    recomputePromise(db, id, new Date(at)); // an item is due its exception target after it opens
    return { conversation: toConversation(needConversation(db, id)), created: true };
  });
}

// ───────────── changes ─────────────

export interface ConversationPatch {
  status?: ConversationStatus;
  snoozed_until?: IsoTime | null;
  priority?: Priority;
  team_id?: number | null;
  assignee_id?: number | null;
  assistant?: 'on' | 'paused' | 'off';
  assistant_paused_until?: IsoTime | null;
  patient_id?: string | null;
  identity?: Identity;
}

/**
 * The value a timed state ends up with: its until-time belongs to the one state that uses it (snoozed, paused) and is
 * cleared when the state moves away. Asking for a time while the resulting state is another one is invalid_input.
 */
function untilFor(state: string, timedState: string, asked: IsoTime | null | undefined, was: string, current: IsoTime | null): IsoTime | null {
  if (state !== timedState) {
    // A time with no state to use it would be dropped without a word; null (no time) is always fine.
    if (asked !== undefined && asked !== null) throw new ConversationError('invalid_input');
    return null;
  }
  if (asked !== undefined) return asked;
  return was === timedState ? current : null;
}

/** Changes the fields in the patch that differ from the row, one event per changed field; nothing changed writes nothing. */
export function updateConversation(db: Db, id: number, patch: ConversationPatch, actor: Actor): ConversationRow {
  return write(db, () => {
    const cur = needConversation(db, id);
    const set: Record<string, string | number | null> = {};
    const events: { type: string; detail: EventDetail }[] = [];

    const status = patch.status ?? cur.status;
    const snoozedUntil = untilFor(status, 'snoozed', patch.snoozed_until, cur.status, cur.snoozed_until);
    if (status !== cur.status || snoozedUntil !== cur.snoozed_until) {
      set.status = status;
      set.snoozed_until = snoozedUntil;
      events.push({ type: 'status', detail: { from: cur.status, to: status, ...(status === 'snoozed' ? { until: snoozedUntil } : {}) } });
    }

    if (patch.priority !== undefined && patch.priority !== cur.priority) {
      set.priority = patch.priority;
      events.push({ type: 'priority', detail: { from: cur.priority, to: patch.priority } });
    }

    if (patch.team_id !== undefined && patch.team_id !== cur.team_id) {
      const key = (teamId: number | null): string | null => {
        if (teamId === null) return null;
        const row = db.prepare('SELECT key FROM teams WHERE id = ?').get(teamId) as { key: string } | undefined;
        if (!row) throw new ConversationError('unknown_team');
        return row.key;
      };
      const to = key(patch.team_id);
      set.team_id = patch.team_id;
      events.push({ type: 'team', detail: { from: key(cur.team_id), to } });
    }

    if (patch.assignee_id !== undefined && patch.assignee_id !== cur.assignee_id) {
      if (patch.assignee_id !== null) {
        // The owner has no staff row, so only an active staff member can hold a conversation.
        const staff = db.prepare('SELECT 1 FROM agents WHERE id = ? AND active = 1').get(patch.assignee_id);
        if (!staff) throw new ConversationError('not_staff');
      }
      set.assignee_id = patch.assignee_id;
      events.push({ type: 'assignee', detail: { from: cur.assignee_id, to: patch.assignee_id } });
    }

    const assistant = patch.assistant ?? cur.assistant;
    const pausedUntil = untilFor(assistant, 'paused', patch.assistant_paused_until, cur.assistant, cur.assistant_paused_until);
    if (assistant !== cur.assistant || pausedUntil !== cur.assistant_paused_until) {
      set.assistant = assistant;
      set.assistant_paused_until = pausedUntil;
      events.push({ type: 'assistant', detail: { from: cur.assistant, to: assistant, ...(assistant === 'paused' ? { until: pausedUntil } : {}) } });
    }

    const patientId = patch.patient_id !== undefined ? patch.patient_id : cur.patient_id;
    const identity = patch.identity ?? cur.identity;
    if (patientId !== cur.patient_id || identity !== cur.identity) {
      set.patient_id = patientId;
      set.identity = identity;
      events.push({ type: 'identified', detail: { patient_id: patientId, identity } });
    }

    if (events.length === 0) return toConversation(cur);

    const at = nowIso();
    // The column names come from the literals above, never from the caller.
    const columns = Object.keys(set);
    db.prepare(`UPDATE conversations SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(
      ...columns.map((c) => set[c] as string | number | null),
      at,
      id,
    );
    for (const e of events) writeEvent(db, id, e.type, e.detail, actor, at);
    // Status, priority, team and the assistant all move the promise; the events above are part of what it reads.
    recomputePromise(db, id, new Date(at));
    return toConversation(needConversation(db, id));
  });
}

// ───────────── labels ─────────────

function labelIdByKey(db: Db, key: string): number {
  const row = db.prepare('SELECT id FROM labels WHERE key = ?').get(key) as { id: number } | undefined;
  if (!row) throw new ConversationError('unknown_label');
  return row.id;
}

/** Idempotent: attaching a label the conversation already has writes nothing. */
export function addLabel(db: Db, conversationId: number, labelKey: string, actor: Actor): void {
  write(db, () => {
    needConversation(db, conversationId);
    const labelId = labelIdByKey(db, labelKey);
    const info = db.prepare('INSERT OR IGNORE INTO conversation_labels (conversation_id, label_id) VALUES (?, ?)').run(conversationId, labelId);
    if (info.changes === 0) return;
    const at = nowIso();
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(at, conversationId);
    writeEvent(db, conversationId, 'label_added', { label: labelKey }, actor, at);
  });
}

export function removeLabel(db: Db, conversationId: number, labelKey: string, actor: Actor): void {
  write(db, () => {
    needConversation(db, conversationId);
    const labelId = labelIdByKey(db, labelKey);
    const info = db.prepare('DELETE FROM conversation_labels WHERE conversation_id = ? AND label_id = ?').run(conversationId, labelId);
    if (info.changes === 0) return;
    const at = nowIso();
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(at, conversationId);
    writeEvent(db, conversationId, 'label_removed', { label: labelKey }, actor, at);
  });
}
