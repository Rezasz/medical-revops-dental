// Booking a callback, recording its outcome and the sweep (plan FD-32). A booking is one IMMEDIATE transaction with no
// await in it: it checks the slot, reserves the callback's id, opens the team's "callback" item and sets the callback
// promise on the item and on the patient's conversation. The Dentrix notes are written after it; one that fails stays
// pending and the sweep retries it with its own key. Logs carry callback and offer ids, states and error classes only.

import {
  type CallbackHours,
  type CallbackOutcome,
  type CallbackView,
  type IsoTime,
  type PracticeProfile,
  PRACTICE_TIME_ZONE,
} from '../contracts.js';
import { openOperationsItem, updateConversation } from '../conversations/core.js';
import { setExplicitPromise } from '../conversations/promises.js';
import type { Actor } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow, nowIso } from '../lib/clock.js';
import { addDays, zonedInstant, type LocalDate } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { callbackHoursSchema, callbackLabel } from './slots.js';

export const CALLBACK_HOURS_KEY = 'callback_hours';
export const DEFAULT_CALLBACK_HOURS: CallbackHours = { teams: {}, lead_minutes: 30 };
/** A pick claims its slot only while the slot still starts at least this far ahead. */
export const PICK_MARGIN_MS = 5 * 60_000;
export const SWEEP_INTERVAL_MS = 60_000;
// The sweep writes at most this many notes a round; the rest wait for the next.
const SWEEP_NOTES = 50;

export type CallbackErrorCode = 'not_found' | 'callback_done' | 'slot_taken' | 'offer_closed' | 'unknown_team' | 'callback_exists';

/** A refused booking or outcome. Carries the code only. */
export class CallbackError extends Error {
  override name = 'CallbackError';
  readonly code: CallbackErrorCode;
  constructor(code: CallbackErrorCode) {
    super(code);
    this.code = code;
  }
}

const OUTCOME_WORDS: Record<CallbackOutcome, string> = {
  reached: 'reached',
  no_answer: 'no answer',
  voicemail: 'left a voicemail',
  wrong_number: 'wrong number',
  cancelled: 'cancelled by the patient',
};

interface CallbackRaw {
  id: number;
  offer_id: number | null;
  source: 'offer' | 'staff';
  conversation_id: number;
  item_id: number;
  team_key: string;
  at: IsoTime;
  patient_id: string | null;
  phone: string;
  state: 'booked' | 'done';
  outcome: CallbackOutcome | null;
  note_state: 'none' | 'pending' | 'written';
  outcome_note_state: 'none' | 'pending' | 'written';
  done_by: number | null;
  created_at: IsoTime;
  updated_at: IsoTime;
}

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

const viewOf = (r: CallbackRaw): CallbackView => ({
  id: r.id,
  at: r.at,
  team_key: r.team_key,
  patient_id: r.patient_id,
  conversation_id: r.conversation_id,
  item_id: r.item_id,
  state: r.state,
  outcome: r.outcome,
  note_state: r.note_state,
  source: r.source,
});

const rowOf = (db: Db, id: number): CallbackRaw | null => (db.prepare('SELECT * FROM callbacks WHERE id = ?').get(id) as CallbackRaw | undefined) ?? null;

// ───────────── the hours ─────────────

/** The saved callback hours, or a fresh copy of the default when none are saved or the saved ones do not validate. */
export function getCallbackHours(db: Db): CallbackHours {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CALLBACK_HOURS_KEY) as string | undefined;
  let parsed: unknown;
  try {
    parsed = value === undefined ? undefined : (JSON.parse(value) as unknown);
  } catch {
    parsed = undefined;
  }
  const r = callbackHoursSchema.safeParse(parsed);
  return r.success ? r.data : structuredClone(DEFAULT_CALLBACK_HOURS);
}

/** Validates the shape, then saves. The caller checks the team keys (callbackHoursFor). */
export function saveCallbackHours(db: Db, h: CallbackHours): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    CALLBACK_HOURS_KEY,
    JSON.stringify(callbackHoursSchema.parse(h)),
  );
}

// ───────────── slots in the store ─────────────

/** The team's booked callbacks per slot, from `from` on. */
export function bookedCounts(db: Db, teamKey: string, from: IsoTime): Map<IsoTime, number> {
  const rows = db
    .prepare("SELECT at, count(*) AS n FROM callbacks WHERE team_key = ? AND state = 'booked' AND at >= ? GROUP BY at")
    .all(teamKey, from) as { at: IsoTime; n: number }[];
  return new Map(rows.map((r) => [r.at, r.n]));
}

/** Whether a pick may still claim the slot: it starts at least PICK_MARGIN_MS ahead and holds fewer than per_slot. */
export function slotFree(db: Db, hours: CallbackHours, teamKey: string, at: IsoTime, now: Date): boolean {
  const perSlot = Object.hasOwn(hours.teams, teamKey) ? (hours.teams[teamKey]?.per_slot ?? 0) : 0;
  if (!(Date.parse(at) >= now.getTime() + PICK_MARGIN_MS)) return false;
  const n = db.prepare("SELECT count(*) FROM callbacks WHERE team_key = ? AND at = ? AND state = 'booked'").pluck().get(teamKey, at) as number;
  return n < perSlot;
}

/**
 * The conversation's booked callback whose time is still ahead, or null: the one predicate for "one booked callback per
 * thread" (a staff Call back refuses another; the assistant's money offer repeats its time). A callback whose time has
 * passed without an outcome blocks nothing: staff record its outcome through FD-32's route.
 */
export function bookedAhead(db: Db, conversationId: number, now: Date): { id: number; at: IsoTime } | null {
  return (
    (db.prepare("SELECT id, at FROM callbacks WHERE conversation_id = ? AND state = 'booked' AND at > ? ORDER BY at, id LIMIT 1").get(conversationId, now.toISOString()) as
      | { id: number; at: IsoTime }
      | undefined) ?? null
  );
}

const teamName = (db: Db, key: string): string | null => (db.prepare('SELECT name FROM teams WHERE key = ?').pluck().get(key) as string | undefined) ?? null;

// ───────────── booking ─────────────

export interface BookInput {
  conversation_id: number;
  team_key: string;
  at: IsoTime;
  phone: string;
  patient_id: string | null;
  source: 'offer' | 'staff';
  offer_id?: number;
}

/**
 * The booking a pick makes, shared with FD-65's staff bookings: the callbacks row, the team's item, the callback
 * promise on the item and on the patient's conversation, then the Dentrix note. A pick's slot must still be free
 * (slotFree) and its offer open, checked and claimed in the same transaction: else `slot_taken` or `offer_closed`, and
 * nothing is written. A staff booking has no offer and skips the slot check (staff chose the time), but refuses a
 * second booked callback on the thread (`callback_exists`).
 */
export async function bookCallback(deps: AppDeps, input: BookInput, actor: Actor, signal?: AbortSignal): Promise<CallbackView> {
  const { db } = deps;
  const p = getPracticeProfile(db, deps.log);
  const name = teamName(db, input.team_key);
  if (name === null) throw new CallbackError('unknown_team');
  const at = new Date(Date.parse(input.at)).toISOString(); // one format, so stored times compare as text

  const row = db
    .transaction((): CallbackRaw => {
      const now = clockNow();
      if (input.source === 'offer') {
        const offer = db.prepare('SELECT conversation_id, team_key, state FROM callback_offers WHERE id = ?').get(input.offer_id ?? 0) as
          | { conversation_id: number; team_key: string; state: string }
          | undefined;
        if (!offer || offer.state !== 'open' || offer.conversation_id !== input.conversation_id || offer.team_key !== input.team_key) {
          throw new CallbackError('offer_closed');
        }
        if (!slotFree(db, getCallbackHours(db), input.team_key, at, now)) throw new CallbackError('slot_taken');
      }
      // One booked callback per thread, checked under the same write lock that takes the id: two staff at once book one.
      if (input.source === 'staff' && bookedAhead(db, input.conversation_id, now) !== null) throw new CallbackError('callback_exists');
      // The write lock is held from here to the commit, so no other writer can take this id.
      const id = (db.prepare('SELECT coalesce(max(id), 0) + 1 FROM callbacks').pluck().get() as number) ?? 1;
      const title = `${name} callback ${callbackLabel(at, now, p, 'en')}`;
      const item = openOperationsItem(
        db,
        {
          ops_type: 'callback',
          ops_ref: `callback:${id}`,
          title,
          payload: { callback_id: id, patient_id: input.patient_id, phone: input.phone, at },
          priority: 'normal',
          team_key: input.team_key,
        },
        actor,
      ).conversation;
      const stamp = now.toISOString();
      db.prepare(
        `INSERT INTO callbacks (id, offer_id, source, conversation_id, item_id, team_key, at, patient_id, phone, state, outcome, note_state,
           outcome_note_state, done_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', NULL, ?, 'none', NULL, ?, ?)`,
      ).run(
        id,
        input.source === 'offer' ? (input.offer_id ?? null) : null,
        input.source,
        input.conversation_id,
        item.id,
        input.team_key,
        at,
        input.patient_id,
        input.phone,
        input.patient_id === null ? 'none' : 'pending',
        stamp,
        stamp,
      );
      if (input.source === 'offer') db.prepare("UPDATE callback_offers SET state = 'picked', updated_at = ? WHERE id = ?").run(stamp, input.offer_id);
      // The callback time is when the patient hears back: the hand-off's reply promise must not breach while it waits.
      setExplicitPromise(db, item.id, { kind: 'callback', due_at: at }, actor);
      setExplicitPromise(db, input.conversation_id, { kind: 'callback', due_at: at }, actor);
      return rowOf(db, id) as CallbackRaw;
    })
    .immediate();
  deps.log.info({ callback_id: row.id, offer_id: row.offer_id, state: row.state }, 'callback booked');

  await writeNote(deps, row, 'booked', signal);
  return viewOf(rowOf(db, row.id) as CallbackRaw);
}

// ───────────── the Dentrix notes ─────────────

/**
 * The booking's note or the outcome's, with its own idempotency key, so a retry never writes it twice. The text is
 * the item's title (and the outcome's words), fixed at booking. A note that cannot be written stays pending.
 */
async function writeNote(deps: AppDeps, row: CallbackRaw, which: 'booked' | 'outcome', signal?: AbortSignal): Promise<boolean> {
  const column = which === 'booked' ? 'note_state' : 'outcome_note_state';
  if (row.patient_id === null || row[column] !== 'pending') return false;
  try {
    const pms = deps.connectors.forRole('pms');
    if (!pms) {
      deps.log.warn({ callback_id: row.id, note: which, code: 'no_pms' }, 'callback note not written');
      return false;
    }
    const title = deps.db.prepare('SELECT title FROM conversations WHERE id = ?').pluck().get(row.item_id) as string;
    const text = which === 'booked' ? title : `${title} — ${OUTCOME_WORDS[row.outcome as CallbackOutcome]}`;
    const r = await pms.call(
      'add_patient_note',
      {
        patient_id: row.patient_id,
        text,
        author: which === 'booked' && row.source === 'offer' ? 'assistant' : 'staff',
        category: 'callback',
        idempotency_key: which === 'booked' ? `callback:${row.id}` : `callback-outcome:${row.id}`,
      },
      signal,
    );
    if (!r.ok) {
      deps.log.warn({ callback_id: row.id, note: which, code: r.code }, 'callback note not written');
      deferRetry(deps.db, row.id);
      return false;
    }
    deps.db.prepare(`UPDATE callbacks SET ${column} = 'written', updated_at = ? WHERE id = ? AND ${column} = 'pending'`).run(nowIso(), row.id);
    return true;
  } catch (err) {
    // noqa: BLE001 — the booking or outcome stands; a note that cannot be written now stays pending for the sweep.
    deps.log.warn({ callback_id: row.id, note: which, err_class: classOf(err) }, 'callback note not written');
    deferRetry(deps.db, row.id);
    return false;
  }
}

/** A note that failed goes to the back of the sweep's queue (it picks by updated_at), so notes behind it get their turn. */
function deferRetry(db: Db, id: number): void {
  db.prepare('UPDATE callbacks SET updated_at = ? WHERE id = ?').run(nowIso(), id);
}

// ───────────── outcomes ─────────────

/**
 * Staff record how the call went: the callback becomes done with the outcome and `done_by`, its item is resolved,
 * the callback promise is cleared on the item and on the patient's conversation, and the outcome note is written. A
 * done callback is `callback_done`; an unknown id `not_found`.
 */
export async function recordOutcome(deps: AppDeps, id: number, outcome: CallbackOutcome, actor: Actor, signal?: AbortSignal): Promise<CallbackView> {
  const { db } = deps;
  const row = db
    .transaction((): CallbackRaw => {
      const cur = rowOf(db, id);
      if (!cur) throw new CallbackError('not_found');
      if (cur.state === 'done') throw new CallbackError('callback_done');
      db.prepare(
        "UPDATE callbacks SET state = 'done', outcome = ?, done_by = ?, outcome_note_state = ?, updated_at = ? WHERE id = ?",
      ).run(outcome, actor.kind === 'staff' ? actor.id : null, cur.patient_id === null ? 'none' : 'pending', nowIso(), id);
      updateConversation(db, cur.item_id, { status: 'resolved' }, actor);
      setExplicitPromise(db, cur.item_id, null, actor);
      setExplicitPromise(db, cur.conversation_id, null, actor);
      return rowOf(db, id) as CallbackRaw;
    })
    .immediate();
  deps.log.info({ callback_id: id, state: row.state, outcome }, 'callback outcome');
  await writeNote(deps, row, 'outcome', signal);
  return viewOf(rowOf(db, id) as CallbackRaw);
}

// ───────────── the day's list ─────────────

/** The callbacks due on a practice-local date, in time order: FD-35's Today. */
export function listCallbacks(db: Db, date: LocalDate, _p: PracticeProfile): CallbackView[] {
  const from = zonedInstant(date, '00:00', PRACTICE_TIME_ZONE).toISOString();
  const to = zonedInstant(addDays(date, 1), '00:00', PRACTICE_TIME_ZONE).toISOString();
  const rows = db.prepare('SELECT * FROM callbacks WHERE at >= ? AND at < ? ORDER BY at, id').all(from, to) as CallbackRaw[];
  return rows.map(viewOf);
}

// ───────────── the sweep ─────────────

/** One round: open offers whose slots have all started expire; pending notes are retried. */
export async function sweepCallbacks(deps: AppDeps, signal?: AbortSignal): Promise<{ expired: number; written: number }> {
  const { db } = deps;
  const at = nowIso();
  const open = db.prepare("SELECT id, slots FROM callback_offers WHERE state = 'open'").all() as { id: number; slots: string }[];
  let expired = 0;
  const expire = db.prepare("UPDATE callback_offers SET state = 'expired', updated_at = ? WHERE id = ? AND state = 'open'");
  for (const o of open) {
    const slots = JSON.parse(o.slots) as IsoTime[];
    if (slots.every((s) => Date.parse(s) <= Date.parse(at))) expired += expire.run(at, o.id).changes;
  }
  let written = 0;
  const PENDING = "(note_state = 'pending' OR outcome_note_state = 'pending')";
  // With no Dentrix connection no note can be written: one line a round, and no row is tried (or stamped).
  if (deps.connectors.forRole('pms') === null) {
    const waiting = db.prepare(`SELECT count(*) FROM callbacks WHERE ${PENDING}`).pluck().get() as number;
    if (expired > 0 || waiting > 0) deps.log.warn({ expired, pending: waiting, written, ...(waiting > 0 ? { code: 'no_pms' } : {}) }, 'callback sweep');
    return { expired, written };
  }
  // Oldest attempt first: a note that fails is stamped (deferRetry), so the rows behind it are reached next round.
  const pending = db.prepare(`SELECT * FROM callbacks WHERE ${PENDING} ORDER BY updated_at, id LIMIT ?`).all(SWEEP_NOTES) as CallbackRaw[];
  for (const row of pending) {
    if (signal?.aborted) break;
    if (await writeNote(deps, row, 'booked', signal)) written += 1;
    if (await writeNote(deps, row, 'outcome', signal)) written += 1;
  }
  if (expired > 0 || pending.length > 0) deps.log.info({ expired, pending: pending.length, written }, 'callback sweep');
  return { expired, written };
}

/** The sweep every `intervalMs` (services.ts starts it with the other background jobs). Never keeps the process alive. */
export function startCallbackSweep(deps: AppDeps, opts: { intervalMs?: number } = {}): { stop(): Promise<void> } {
  const abort = new AbortController();
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (running) return;
    running = sweepCallbacks(deps, abort.signal)
      .then(() => undefined)
      .catch((err: unknown) => deps.log.error({ err_class: classOf(err) }, 'callback sweep failed'))
      .finally(() => {
        running = null;
      });
  }, opts.intervalMs ?? SWEEP_INTERVAL_MS);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      abort.abort();
      // A round in flight finishes (its note calls see the abort) before the database closes.
      await running;
    },
  };
}
