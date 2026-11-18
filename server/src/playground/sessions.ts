// The Playground's store and the subject a turn plays (spec §6.6, FD-34). A session holds the channel, the address it
// plays from and the player: a chosen fictional patient from FD-18's mirror, linked and verified, or a new number on
// file nowhere, unknown. The subject FD-30's runDry gets is built here, from the stored session only (PM consult 10):
// no request supplies a conversation, an address, an identity or an assistant state. Its conversation id is the negative
// session id, so a write that slipped through the dry run would fail on its foreign key.

import type { TurnSubject } from '../assistant/engine.js';
import { activeIn, offerIn, placedOffer } from '../assistant/trace.js';
import type { ConversationRow, IsoTime, MessageRow, PlaygroundChannel, PlaygroundMessage, PlaygroundTurn, TurnResult, TurnStep } from '../contracts.js';
import { findCrmPatientsByAddress, getCrmPatient } from '../crm/read.js';
import { parseJson, tx, type Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';

/** Each person keeps at most this many sessions: creating one more deletes their oldest. */
export const SESSION_CAP = 20;
/** The messages a turn's history carries, as FD-30 reads a real conversation's. */
export const PLAYGROUND_HISTORY = 30;
/** The turns read for the last offer, as FD-30's lastOffer reads a real conversation's. */
const OFFER_TURNS = 20;
/** A new number: +1 602 555 and four digits, or new.<four digits>@example.com. */
const NEW_NUMBER_PREFIX = '+1602555';
const DRAWS = 10_000;

export interface StoredSession {
  id: number;
  staff_id: number | null;
  channel: PlaygroundChannel;
  address: string;
  patient_id: string | null;
  assistant: 'on' | 'paused';
  scenario_key: string | null;
  created_at: IsoTime;
  updated_at: IsoTime;
}

type PlayerError = { error: 'unknown_patient' | 'no_address' };

const SESSION_COLUMNS = 'id, staff_id, channel, address, patient_id, assistant, scenario_key, created_at, updated_at';

// ───────────── the subject ─────────────

/** The row a dry turn reads: a patient conversation, open, with every field the session does not set neutral. */
function conversationRow(s: {
  id: number;
  channel: PlaygroundChannel;
  address: string;
  patient_id: string | null;
  assistant: 'on' | 'paused';
  created_at: IsoTime;
  updated_at: IsoTime;
}): ConversationRow {
  return {
    id: s.id,
    kind: 'patient',
    channel: s.channel,
    address: s.address,
    patient_id: s.patient_id,
    // The player has said who they are: a chosen patient is linked and verified in advance; a new number is nobody.
    identity: s.patient_id === null ? 'unknown' : 'verified',
    ops_type: null,
    ops_ref: null,
    title: null,
    payload: {},
    status: 'open',
    snoozed_until: null,
    priority: 'normal',
    team_id: null,
    assignee_id: null,
    assistant: s.assistant,
    // A paused session stays paused until Start over.
    assistant_paused_until: null,
    promise_kind: null,
    promise_due_at: null,
    promise_breached_at: null,
    last_inbound_at: null,
    last_outbound_at: null,
    last_activity_at: s.updated_at,
    created_at: s.created_at,
    updated_at: s.updated_at,
  };
}

const pad4 = (n: number): string => String(n).padStart(4, '0');

/** The chosen patient's address on the channel: their mobile, their email, or a visitor id of the session's own. */
function patientAddress(db: Db, channel: PlaygroundChannel, patientId: string, sessionId: number): string | PlayerError {
  const p = getCrmPatient(db, patientId);
  if (!p) return { error: 'unknown_patient' };
  if (channel === 'webchat') return `pg-${sessionId}`;
  if (channel === 'email') {
    const email = p.email?.trim().toLowerCase() ?? '';
    return email.includes('@') ? email : { error: 'no_address' };
  }
  return normalisePhone(p.phone) ?? { error: 'no_address' };
}

/** A new number from `seed` on: the first the mirror holds no patient with. Website chat plays a visitor id. */
function newAddress(db: Db, channel: PlaygroundChannel, seed: number, sessionId: number): string | PlayerError {
  if (channel === 'webchat') return `pg-${sessionId}`;
  for (let k = 0; k < DRAWS; k += 1) {
    const n = pad4((((seed + k) % DRAWS) + DRAWS) % DRAWS);
    const address = channel === 'email' ? `new.${n}@example.com` : `${NEW_NUMBER_PREFIX}${n}`;
    if (findCrmPatientsByAddress(db, channel, address).length === 0) return address;
  }
  return { error: 'no_address' };
}

/**
 * The row subjectFor builds, for any negative id (FD-42 replays with it): the player's address drawn now, the assistant
 * on. `seed` picks where a new number's draw starts.
 */
export function playerConversation(
  db: Db,
  p: { id: number; channel: PlaygroundChannel; patient_id: string | null },
  seed: number,
): ConversationRow | PlayerError {
  const sessionId = Math.abs(p.id);
  const address = p.patient_id === null ? newAddress(db, p.channel, seed, sessionId) : patientAddress(db, p.channel, p.patient_id, sessionId);
  if (typeof address !== 'string') return address;
  const at = nowIso();
  return conversationRow({ id: p.id, channel: p.channel, address, patient_id: p.patient_id, assistant: 'on', created_at: at, updated_at: at });
}

/** A session message as FD-14's message row: in is the patient, out the assistant's would-be reply. */
export function playerMessage(conversationId: number, id: number, m: { direction: 'in' | 'out'; body: string; at: IsoTime }): MessageRow {
  return {
    id,
    conversation_id: conversationId,
    kind: 'message',
    direction: m.direction,
    author_kind: m.direction === 'in' ? 'patient' : 'assistant',
    author_id: null,
    body: m.body,
    subject: null,
    media: [],
    provider_message_id: null,
    delivery: m.direction === 'in' ? null : 'sent',
    draft_state: null,
    created_at: m.at,
    updated_at: m.at,
  };
}

/**
 * The session's latest offer: the newest of its last 20 turns that holds a successful find_slots, read from the last
 * step back, with that turn's time, exactly as FD-30's lastOffer reads assistant_turns. The engine applies the 30 minutes.
 * When that turn placed a scenario, the offer carries its scenario and via, for the pick hint (FD-129 item 10).
 */
function lastPlaygroundOffer(db: Db, sessionId: number): TurnSubject['offered'] {
  const rows = db
    .prepare('SELECT steps, created_at FROM playground_turns WHERE session_id = ? ORDER BY id DESC LIMIT ?')
    .all(sessionId, OFFER_TURNS) as { steps: string; created_at: IsoTime }[];
  for (const row of rows) {
    const steps = parseJson<TurnStep[]>(row.steps, []);
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const options = offerIn(steps[i]);
      if (!options) continue;
      const placed = placedOffer(steps);
      return { at: row.created_at, options, ...(placed ? { scenario_key: placed.scenario_key, via: placed.via } : {}) };
    }
  }
  return undefined;
}

/**
 * The session's active scenario (FD-161), read from its newest turn as FD-30's lastActiveScenario reads a conversation's,
 * with that turn's time; the engine applies SCENARIO_HOLD_MS. A session has no resolve: Start over is a new session.
 */
function lastPlaygroundActive(db: Db, sessionId: number): TurnSubject['active'] {
  const row = db.prepare('SELECT outcome, steps, created_at FROM playground_turns WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(sessionId) as
    | { outcome: PlaygroundTurn['outcome']; steps: string; created_at: IsoTime }
    | undefined;
  const active = row ? activeIn(row.outcome, parseJson<TurnStep[]>(row.steps, [])) : null;
  return row && active ? { at: row.created_at, ...active } : undefined;
}

/**
 * What runDry plays: the stored session as a conversation with id −session id, its last 30 messages, the input, and
 * the latest offer of its turns when there is one (FD-110: the store holds no assistant turn for that id), and its active
 * scenario when it has one (FD-161).
 */
export function subjectFor(db: Db, sessionId: number, input: string[]): TurnSubject {
  const s = readSession(db, sessionId);
  if (!s) throw new Error('playground session not found');
  const id = -s.id;
  const recent = db
    .prepare('SELECT id, direction, body, at FROM playground_messages WHERE session_id = ? ORDER BY id DESC LIMIT ?')
    .all(s.id, PLAYGROUND_HISTORY) as { id: number; direction: 'in' | 'out'; body: string; at: IsoTime }[];
  const offered = lastPlaygroundOffer(db, s.id);
  const active = lastPlaygroundActive(db, s.id);
  return {
    conversation: conversationRow({ ...s, id }),
    history: recent.reverse().map((m) => playerMessage(id, m.id, m)),
    input,
    ...(offered ? { offered } : {}),
    ...(active ? { active } : {}),
  };
}

// ───────────── the store ─────────────

function readSession(db: Db, id: number): StoredSession | null {
  return (db.prepare(`SELECT ${SESSION_COLUMNS} FROM playground_sessions WHERE id = ?`).get(id) as StoredSession | undefined) ?? null;
}

/**
 * A new session for the person (staffId null: the owner). The address is drawn and stored with it; a refusal leaves no
 * row. Their sessions past the newest 20 are deleted, with their messages and turns.
 */
export function createSession(
  db: Db,
  o: { staffId: number | null; channel: PlaygroundChannel; patient_id: string | null; scenario_key: string | null },
  seed: number,
): { session: StoredSession } | PlayerError {
  class Refused extends Error {
    constructor(readonly code: PlayerError['error']) {
      super(code);
    }
  }
  try {
    return tx(db, () => {
      const at = nowIso();
      const id = Number(
        db
          .prepare(
            'INSERT INTO playground_sessions (staff_id, channel, address, patient_id, scenario_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(o.staffId, o.channel, '', o.patient_id, o.scenario_key, at, at).lastInsertRowid,
      );
      const row = playerConversation(db, { id: -id, channel: o.channel, patient_id: o.patient_id }, seed);
      if ('error' in row) throw new Refused(row.error);
      db.prepare('UPDATE playground_sessions SET address = ? WHERE id = ?').run(row.address, id);
      db.prepare(
        `DELETE FROM playground_sessions WHERE staff_id IS ? AND id NOT IN
           (SELECT id FROM playground_sessions WHERE staff_id IS ? ORDER BY id DESC LIMIT ?)`,
      ).run(o.staffId, o.staffId, SESSION_CAP);
      return { session: readSession(db, id) as StoredSession };
    });
  } catch (err) {
    if (err instanceof Refused) return { error: err.code };
    throw err;
  }
}

/** The person's session; null when there is none or it is someone else's. */
export function getSession(db: Db, staffId: number | null, id: number): StoredSession | null {
  const s = readSession(db, id);
  return s && s.staff_id === staffId ? s : null;
}

/** The person's sessions, newest first. */
export function listSessions(db: Db, staffId: number | null): StoredSession[] {
  return db.prepare(`SELECT ${SESSION_COLUMNS} FROM playground_sessions WHERE staff_id IS ? ORDER BY id DESC LIMIT ?`).all(staffId, SESSION_CAP) as StoredSession[];
}

/** Deletes the person's session with its messages and turns; false when it is not theirs. */
export function deleteSession(db: Db, staffId: number | null, id: number): boolean {
  return db.prepare('DELETE FROM playground_sessions WHERE id = ? AND staff_id IS ?').run(id, staffId).changes > 0;
}

export function addMessage(db: Db, sessionId: number, m: { direction: 'in' | 'out'; body: string; turn_id: number | null }): PlaygroundMessage {
  const at = nowIso();
  const id = Number(
    db.prepare('INSERT INTO playground_messages (session_id, direction, body, turn_id, at) VALUES (?, ?, ?, ?, ?)').run(sessionId, m.direction, m.body, m.turn_id, at)
      .lastInsertRowid,
  );
  db.prepare('UPDATE playground_sessions SET updated_at = ? WHERE id = ?').run(at, sessionId);
  return { id, direction: m.direction, body: m.body, turn_id: m.turn_id, at };
}

/** Removes one message of a session (the inbound one of a turn that failed). */
export function deleteMessage(db: Db, messageId: number): void {
  db.prepare('DELETE FROM playground_messages WHERE id = ?').run(messageId);
}

export function listSessionMessages(db: Db, sessionId: number): PlaygroundMessage[] {
  return db.prepare('SELECT id, direction, body, turn_id, at FROM playground_messages WHERE session_id = ? ORDER BY id').all(sessionId) as PlaygroundMessage[];
}

/** The scenario a turn's policy step placed it in; null when none was. */
function scenarioOf(steps: readonly TurnStep[]): string | null {
  for (const s of steps) {
    const key = s.kind === 'policy' && typeof s.detail === 'object' && s.detail !== null ? (s.detail as { scenario_key?: unknown }).scenario_key : undefined;
    if (typeof key === 'string') return key;
  }
  return null;
}

/** Whether a handoff step of the turn paused the assistant. */
export function pausedBy(steps: readonly TurnStep[]): boolean {
  return steps.some((s) => s.kind === 'handoff' && typeof s.detail === 'object' && s.detail !== null && (s.detail as { paused?: unknown }).paused === true);
}

interface TurnRaw {
  id: number;
  outcome: PlaygroundTurn['outcome'];
  scenario_key: string | null;
  steps: string;
  tokens_in: number | null;
  tokens_out: number | null;
  latency_ms: number;
}

const turnOf = (r: TurnRaw): PlaygroundTurn => ({ ...r, steps: parseJson<TurnStep[]>(r.steps, []) });

/** Stores a turn's result as runDry returned it; its id. */
export function addTurn(db: Db, sessionId: number, r: TurnResult): PlaygroundTurn {
  const scenario = scenarioOf(r.steps);
  const id = Number(
    db
      .prepare('INSERT INTO playground_turns (session_id, outcome, scenario_key, steps, tokens_in, tokens_out, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(sessionId, r.outcome, scenario, JSON.stringify(r.steps), r.tokens_in, r.tokens_out, r.latency_ms, nowIso()).lastInsertRowid,
  );
  return { id, outcome: r.outcome, scenario_key: scenario, steps: r.steps, tokens_in: r.tokens_in, tokens_out: r.tokens_out, latency_ms: r.latency_ms };
}

export function listTurns(db: Db, sessionId: number): PlaygroundTurn[] {
  return (
    db.prepare('SELECT id, outcome, scenario_key, steps, tokens_in, tokens_out, latency_ms FROM playground_turns WHERE session_id = ? ORDER BY id').all(sessionId) as TurnRaw[]
  ).map(turnOf);
}

/** Links the turn's inbound message to it. */
export function setMessageTurn(db: Db, messageId: number, turnId: number): void {
  db.prepare('UPDATE playground_messages SET turn_id = ? WHERE id = ?').run(turnId, messageId);
}

/** The engine's hand-off paused the assistant: it stays paused for this session until Start over. */
export function pauseSession(db: Db, sessionId: number): void {
  db.prepare("UPDATE playground_sessions SET assistant = 'paused', updated_at = ? WHERE id = ?").run(nowIso(), sessionId);
}
