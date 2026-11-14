// Reply-time promises (spec §6.11, §11.1): every conversation that waits on a person carries one due time, counted in
// business minutes so the clock pauses while the practice is closed. The promise is derived from the conversation's
// state and kept in its promise columns by recomputePromise, which core.ts calls in the same transaction as every
// change that can move it; a sweeper marks the ones whose due has passed.

import { z } from 'zod';
import {
  PRACTICE_TIME_ZONE,
  type ConversationRow,
  type EventDetail,
  type IsoTime,
  type PracticeProfile,
  type Priority,
  type PromiseKind,
  type PromiseTarget,
  type PromiseTargets,
} from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow } from '../lib/clock.js';
import { addDays, localParts, weekdayOf, zonedInstant } from '../lib/time.js';
import { addBusinessDays, addBusinessMinutes, businessMinutesBetween } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { addEvent, assistantActive, getConversation } from './core.js';
import { ConversationError, type Actor } from './types.js';

export type { PromiseTarget, PromiseTargets };

// ───────────── targets ─────────────

export const DEFAULT_PROMISE_TARGETS: PromiseTargets = {
  first_reply: { minutes: 15 },
  urgent_first_reply: { minutes: 5 },
  clinical_first_reply: { minutes: 30 },
  next_reply: { minutes: 30 },
  resolution: { business_days: 1 },
  approval: { minutes: 15 },
  exception: { business_days: 1 },
};

export const PROMISE_TARGET_NAMES = Object.keys(DEFAULT_PROMISE_TARGETS) as (keyof PromiseTargets)[];

// Whole numbers, exactly one of the two units: minutes 1-10080 (a week), business days 1-10.
const targetSchema = z.union([
  z.strictObject({ minutes: z.number().int().min(1).max(10_080) }),
  z.strictObject({ business_days: z.number().int().min(1).max(10) }),
]);

export const promiseTargetsSchema = z.strictObject({
  first_reply: targetSchema,
  urgent_first_reply: targetSchema,
  clinical_first_reply: targetSchema,
  next_reply: targetSchema,
  resolution: targetSchema,
  approval: targetSchema,
  exception: targetSchema,
});

export const TARGETS_KEY = 'promise_targets';

/** The saved targets. A target that is missing or no longer valid takes its default, so a damaged row never stops a reply. */
export function getPromiseTargets(db: Db): PromiseTargets {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(TARGETS_KEY) as { value: string } | undefined;
  const saved = parseJson<Record<string, unknown>>(row?.value, {});
  const out = structuredClone(DEFAULT_PROMISE_TARGETS);
  if (saved === null || typeof saved !== 'object') return out;
  for (const name of PROMISE_TARGET_NAMES) {
    const parsed = targetSchema.safeParse(saved[name]);
    if (parsed.success) out[name] = parsed.data;
  }
  return out;
}

/** Validates, then saves. Throws on an invalid set and saves nothing. */
export function setPromiseTargets(db: Db, t: PromiseTargets): void {
  const valid = promiseTargetsSchema.parse(t);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    TARGETS_KEY,
    JSON.stringify(valid),
  );
}

// ───────────── deriving the promise ─────────────

export interface PromiseFacts {
  /**
   * The start of the chain while the assistant is not active: when it last left `on`, or the conversation was reopened,
   * or, when that is earlier, the open hand-off as it stood when the assistant last left `on` (a hand-off that then
   * pauses the assistant keeps one clock).
   */
  handed_off_at: IsoTime | null;
  last_staff_reply_at: IsoTime | null;
  oldest_unanswered_inbound_at: IsoTime | null;
  oldest_pending_draft_at: IsoTime | null;
  team_key: string | null;
  explicit: { kind: 'callback' | 'due'; due_at: IsoTime } | null;
  /**
   * The open hand-off (PM consults 16, 17 and 22): the earliest `handoff` event after the last resolution, the latest
   * staff reply, the latest `promise_set` and the latest change of whether the assistant is on. The assistant's return
   * settles a hand-off, except an unanswered urgent chain (a `card:emergency` hand-off anywhere in it, or the conversation
   * urgent), which stays open from the chain's earliest hand-off until a staff reply, a resolution or a `promise_set`
   * (PM consult 24). While the assistant is not active it is a hand-off made since it left `on`, and owes its own first
   * reply once staff have answered the chain (rule C).
   */
  open_handoff_at: IsoTime | null;
  /**
   * Whether the captured or the open hand-off carries an emergency (a `card:emergency` hand-off in the chain). While it
   * is unanswered, every first reply it owes keeps the urgent target, whatever the priority is now (PM consult 24).
   */
  open_handoff_emergency: boolean;
}

export interface DerivedPromise {
  kind: PromiseKind;
  due_at: IsoTime;
}

/**
 * The start plus a target, on the practice's open time. A profile that never opens cannot count business time; the
 * promise then runs on the wall clock rather than a message failing to be recorded.
 */
function dueAfter(start: Date, target: PromiseTarget, p: PracticeProfile): Date {
  try {
    return 'minutes' in target ? addBusinessMinutes(start, target.minutes, p) : addBusinessDays(start, target.business_days, p);
  } catch {
    // degrade seam: addBusiness* throws only for a profile with no open day
    const ms = 'minutes' in target ? target.minutes * 60_000 : target.business_days * 86_400_000;
    return new Date(start.getTime() + ms);
  }
}

/** The first-reply target a promise is made under: urgent beats clinical beats the plain one. */
function firstReplyTarget(priority: Priority, teamKey: string | null, targets: PromiseTargets): PromiseTarget {
  return priority === 'urgent' ? targets.urgent_first_reply : teamKey === 'clinical' ? targets.clinical_first_reply : targets.first_reply;
}

/**
 * The earliest due among the promises that apply, none for a resolved conversation (the rules are in the plan, FD-23).
 * `now` only decides whether a paused assistant's pause has run out: it defaults to the clock.
 */
export function derivePromise(
  c: ConversationRow,
  facts: PromiseFacts,
  targets: PromiseTargets,
  p: PracticeProfile,
  now: Date = clockNow(),
): DerivedPromise | null {
  if (c.status === 'resolved') return null;
  if (facts.explicit) return { kind: facts.explicit.kind, due_at: facts.explicit.due_at };

  // Listed in the order a tie is settled: the earlier one in this list wins.
  const found: DerivedPromise[] = [];
  const push = (kind: PromiseKind, start: IsoTime, target: PromiseTarget): void => {
    found.push({ kind, due_at: dueAfter(new Date(start), target, p).toISOString() });
  };

  if (facts.oldest_pending_draft_at) push('approval', facts.oldest_pending_draft_at, targets.approval);

  const active = assistantActive(c, now.toISOString());
  // An unanswered emergency keeps the urgent target after a later hand-off sets the priority back (PM consult 24).
  const priority: Priority = facts.open_handoff_emergency ? 'urgent' : c.priority;
  if (c.kind === 'patient' && active && facts.open_handoff_at !== null) {
    // A hand-off that left the assistant on (the money card, a media message, a draft): a person still owes the patient
    // a first reply (spec §11.1).
    push('first_reply', facts.open_handoff_at, firstReplyTarget(priority, facts.team_key, targets));
  }
  if (c.kind === 'patient' && !active) {
    const handed = facts.handed_off_at ?? c.created_at;
    const replied = facts.last_staff_reply_at !== null && facts.last_staff_reply_at >= handed;
    if (!replied) {
      // An open hand-off here is later than the start, under the same target: the chain keeps one clock, the earlier.
      push('first_reply', handed, firstReplyTarget(priority, facts.team_key, targets));
    } else {
      // A hand-off since staff answered the chain (a code emergency while paused or off) owes its own first reply,
      // beside what the chain owes; the earlier due wins (PM consults 22 and 23).
      if (facts.open_handoff_at !== null) push('first_reply', facts.open_handoff_at, firstReplyTarget(priority, facts.team_key, targets));
      if (facts.oldest_unanswered_inbound_at) {
        push('next_reply', facts.oldest_unanswered_inbound_at, targets.next_reply);
      } else {
        push('resolution', handed, targets.resolution);
      }
    }
  }

  if (c.kind === 'operations') push('due', c.created_at, targets.exception);

  let best: DerivedPromise | null = null;
  for (const f of found) if (best === null || f.due_at < best.due_at) best = f;
  return best;
}

// A reply the gate blocked, or that failed to send, never reached the patient: it answers nothing (see the reply query).
const STAFF_AUTHORS = "('staff', 'break_glass', 'business_phone')";

type OpenHandoff = { at: IsoTime; emergency: boolean };

/** Reads the facts derivePromise needs from the conversation's messages and events. */
function readFacts(db: Db, c: ConversationRow, now: Date): PromiseFacts {
  const events = db
    .prepare(
      "SELECT id, at, type, detail FROM conversation_events WHERE conversation_id = ? AND type IN ('assistant', 'status', 'reopened', 'promise_set', 'handoff') ORDER BY id",
    )
    .all(c.id) as { id: number; at: IsoTime; type: string; detail: string }[];
  const reply = db
    .prepare(`SELECT id, created_at FROM conversation_messages WHERE conversation_id = ? AND direction = 'out' AND author_kind IN ${STAFF_AUTHORS} AND (delivery IS NULL OR delivery NOT IN ('blocked', 'failed')) ORDER BY id DESC LIMIT 1`)
    .get(c.id) as { id: number; created_at: IsoTime } | undefined;

  // One pass over the events, in order.
  let inactiveSince: IsoTime | null = null; // when the assistant last left `on`; null while it is on
  let pauseEnds: IsoTime | null = null; // the end of the pause that is running, when it has one
  let resolved = false;
  let reopenedAt: IsoTime | null = null;
  let explicit: PromiseFacts['explicit'] = null;
  // The open hand-off (rule A): the earliest unanswered `handoff` since the last resolution, staff reply, promise_set
  // and change of whether the assistant is on. `emergency` says an emergency card is among the unanswered hand-offs,
  // which keeps it urgent after a later hand-off sets the priority back to normal (PM consult 24).
  let open: OpenHandoff | null = null;
  // The open hand-off as it stood when the assistant last left `on`: the chain's start when that is earlier.
  let captured: OpenHandoff | null = null;
  // The assistant's return settles the hand-offs, except an unanswered urgent chain: staff switching the assistant on
  // is not an answer to an emergency (rule B). The chain's earliest hand-off (the captured one, when set) keeps the
  // clock, and an emergency anywhere in it keeps the chain urgent (PM consult 24).
  // A lapse (a pause that ran out with no event that ended it) settles nothing: the assistant's return answers no one,
  // since the engine runs only on a new message, so an unanswered hand-off stays open whatever its priority and keeps
  // its clock (PM consult 41, FD-131). Only a staff `on` is the rule-B return.
  const backOn = (lapse: boolean): void => {
    inactiveSince = null;
    pauseEnds = null;
    const first = captured ?? open;
    const emergency = (captured?.emergency ?? false) || (open?.emergency ?? false);
    open = first !== null && (lapse || emergency || c.priority === 'urgent') ? { at: first.at, emergency } : null;
    captured = null;
  };
  for (const e of events) {
    const d = parseJson<EventDetail>(e.detail, {});
    // A pause that had ended by this event means the assistant was back on before it.
    if (inactiveSince !== null && pauseEnds !== null && pauseEnds <= e.at) backOn(true);
    if (e.type === 'handoff') {
      // A staff reply at or after a hand-off's time answers it, so only a later hand-off is still open. A later one joins
      // the open hand-off: the clock stays on the earlier, and an emergency among them keeps it urgent (PM consult 24).
      if (reply === undefined || e.at > reply.created_at) {
        const emergency = d.via === 'card:emergency';
        if (open === null) open = { at: e.at, emergency };
        else if (emergency) open.emergency = true;
      }
    } else if (e.type === 'assistant') {
      const until = d.to === 'paused' && typeof d.until === 'string' ? d.until : null;
      if (d.to === 'off' || (d.to === 'paused' && (until === null || until > e.at))) {
        // Only leaving `on` moves the open hand-off: a pause or an off while the assistant is already not on changes
        // neither it nor the chain's start (PM consult 22).
        if (inactiveSince === null) {
          inactiveSince = e.at;
          captured = open;
          open = null;
        }
        pauseEnds = until;
      } else if (inactiveSince !== null) {
        // `on` (staff, rule B), or a pause whose end is already past (a lapse): the assistant is back on.
        backOn(d.to === 'paused');
      }
    } else if (e.type === 'status') {
      if (d.to === 'resolved') {
        resolved = true;
        explicit = null; // an explicit promise ends with the conversation
        open = captured = null; // and so do the hand-offs: a reopen does not bring them back
      } else {
        if (resolved) reopenedAt = e.at;
        resolved = false;
      }
    } else if (e.type === 'reopened') {
      // The same event wakes a snoozed conversation; only a resolved one starts again.
      if (resolved) reopenedAt = e.at;
      resolved = false;
    } else if (e.type === 'promise_set') {
      // A callback's pick sets one and its outcome clears one: either way the hand-offs before it are settled.
      open = captured = null;
      if (d.kind === 'callback' || d.kind === 'due') {
        if (typeof d.due_at === 'string') explicit = { kind: d.kind, due_at: d.due_at };
      } else if (d.kind === null) {
        explicit = null;
      }
    }
  }

  // The column decides whether the assistant is active; the events only say since when. No event (a conversation
  // that began without the assistant) counts from its creation.
  const active = assistantActive(c, now.toISOString());
  if (active && inactiveSince !== null) backOn(true); // a pause found run out at `now`
  let handed: IsoTime | null = inactiveSince ?? (active ? null : c.created_at);
  if (reopenedAt !== null && (handed === null || reopenedAt > handed)) handed = reopenedAt;
  // A hand-off that then pauses the assistant keeps one clock, from the hand-off rather than the pause a moment later.
  if (handed !== null && captured !== null && captured.at < handed) handed = captured.at;
  const inbound = db
    .prepare("SELECT created_at FROM conversation_messages WHERE conversation_id = ? AND direction = 'in' AND id > ? ORDER BY id LIMIT 1")
    .get(c.id, reply?.id ?? 0) as { created_at: IsoTime } | undefined;
  const draft = db
    .prepare("SELECT MIN(created_at) AS at FROM conversation_messages WHERE conversation_id = ? AND kind = 'draft' AND draft_state = 'pending'")
    .get(c.id) as { at: IsoTime | null };
  const team =
    c.team_id === null ? undefined : (db.prepare('SELECT key FROM teams WHERE id = ?').get(c.team_id) as { key: string } | undefined);

  return {
    handed_off_at: handed,
    last_staff_reply_at: reply?.created_at ?? null,
    oldest_unanswered_inbound_at: inbound?.created_at ?? null,
    oldest_pending_draft_at: draft.at,
    team_key: team?.key ?? null,
    explicit,
    open_handoff_at: open?.at ?? null,
    open_handoff_emergency: (captured?.emergency ?? false) || (open?.emergency ?? false),
  };
}

/** Whether an emergency hand-off is still unanswered on this conversation: the one definition the hand-off and priority actions hold to. */
export function hasOpenEmergency(db: Db, c: ConversationRow, now: Date): boolean {
  return readFacts(db, c, now).open_handoff_emergency;
}

const SYSTEM: Actor = { kind: 'system' };

/**
 * Re-derives the conversation's promise and writes the promise columns. A changed kind or due clears the breach
 * stamp and writes one `promise` event; nothing changed writes nothing. Joins the caller's transaction.
 */
export function recomputePromise(db: Db, conversationId: number, now: Date): ConversationRow {
  return db
    .transaction((): ConversationRow => {
      const c = getConversation(db, conversationId);
      if (!c) throw new ConversationError('not_found');
      const derived = derivePromise(c, readFacts(db, c, now), getPromiseTargets(db), getPracticeProfile(db), now);
      const kind = derived?.kind ?? null;
      const due = derived?.due_at ?? null;
      if (kind === c.promise_kind && due === c.promise_due_at) return c;
      db.prepare('UPDATE conversations SET promise_kind = ?, promise_due_at = ?, promise_breached_at = NULL WHERE id = ?').run(kind, due, conversationId);
      addEvent(db, conversationId, 'promise', kind === null ? { kind: null } : { kind, due_at: due }, SYSTEM, now.toISOString());
      return getConversation(db, conversationId) as ConversationRow;
    })
    .immediate();
}

/** Sets (or, with null, clears) the promise a person or workflow chose: a callback time, an item's due. */
export function setExplicitPromise(db: Db, conversationId: number, p: { kind: 'callback' | 'due'; due_at: IsoTime } | null, actor: Actor): void {
  let due: IsoTime | null = null;
  if (p !== null) {
    const ms = typeof p.due_at === 'string' ? Date.parse(p.due_at) : Number.NaN;
    if ((p.kind !== 'callback' && p.kind !== 'due') || !Number.isFinite(ms)) throw new ConversationError('invalid_input');
    due = new Date(ms).toISOString(); // one format, so stored times compare as text
  }
  db.transaction(() => {
    const at = clockNow();
    addEvent(db, conversationId, 'promise_set', p === null ? { kind: null } : { kind: p.kind, due_at: due }, actor, at.toISOString());
    recomputePromise(db, conversationId, at);
  }).immediate();
}

// ───────────── state ─────────────

const AT_RISK_MINUTES = 5;
const AT_RISK_SHARE = 0.25;

const BACK_WALK_DAYS = 3660;

/**
 * The full length of a business-day target in open minutes, measured back from the due: the same wall time on the
 * n-th open day before the due's own day, to the due. Null when there is no such day. A due that addBusinessDays moved
 * into the day's hours reads back from where it landed, not from where the promise began.
 */
function businessDaysLength(due: Date, days: number, p: PracticeProfile): number | null {
  const { date: dueDate, time } = localParts(due, PRACTICE_TIME_ZONE);
  let date = dueDate;
  let left = days;
  for (let i = 0; i < BACK_WALK_DAYS && left > 0; i += 1) {
    date = addDays(date, -1);
    if (!p.holidays.includes(date) && p.hours[weekdayOf(date)]) left -= 1;
  }
  if (left > 0) return null;
  const extra = due.getTime() - zonedInstant(dueDate, time, PRACTICE_TIME_ZONE).getTime(); // the seconds the wall time drops
  const start = new Date(zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime() + extra);
  return businessMinutesBetween(start, due, p);
}

/** The full length of the promise in open minutes, for the 25% rule; null when it has no target (a callback). */
function targetMinutes(
  kind: PromiseKind,
  priority: Priority,
  teamKey: string | null,
  targets: PromiseTargets,
  due: Date,
  p: PracticeProfile,
): number | null {
  const target = kind === 'first_reply' ? firstReplyTarget(priority, teamKey, targets)
    : kind === 'next_reply' ? targets.next_reply
    : kind === 'resolution' ? targets.resolution
    : kind === 'approval' ? targets.approval
    : kind === 'due' ? targets.exception
    : null;
  if (target === null) return null;
  if ('minutes' in target) return target.minutes;
  return businessDaysLength(due, target.business_days, p);
}

/**
 * Where the promise stands at `now`. `breached` once the sweeper stamped it or the due has passed; `at_risk` with five
 * open minutes or fewer left, or a quarter of the target the promise was made under (the priority and the team's key
 * say which first-reply target that is; the targets default to the standard ones).
 * `business_minutes_left` rounds up, and is 0 once breached.
 */
export function promiseState(
  c: Pick<ConversationRow, 'promise_kind' | 'promise_due_at' | 'promise_breached_at' | 'priority'> & { team_key: string | null },
  now: Date,
  p: PracticeProfile,
  targets: PromiseTargets = DEFAULT_PROMISE_TARGETS,
): { state: 'none' | 'on_track' | 'at_risk' | 'breached'; business_minutes_left: number | null } {
  if (c.promise_kind === null || c.promise_due_at === null) return { state: 'none', business_minutes_left: null };
  const due = new Date(c.promise_due_at);
  if (c.promise_breached_at !== null || due.getTime() < now.getTime()) return { state: 'breached', business_minutes_left: 0 };
  const left = businessMinutesBetween(now, due, p);
  const total = targetMinutes(c.promise_kind, c.priority, c.team_key, targets, due, p);
  const atRisk = left <= AT_RISK_MINUTES || (total !== null && left <= total * AT_RISK_SHARE);
  return { state: atRisk ? 'at_risk' : 'on_track', business_minutes_left: Math.ceil(left) };
}

// ───────────── the sweeper ─────────────

/**
 * One sweep at `now`; answers how many breaches it marked. First it re-derives the promises of conversations whose
 * assistant pause has run out (nothing writes at that moment, and the assistant answers again). Then it stamps every
 * unresolved conversation whose due has passed, once, with one `promise_breached` event. The stamp is a single
 * guarded UPDATE in its own transaction: a reply that moved the promise a moment ago is not stamped.
 */
export function sweepPromises(db: Db, now: Date): number {
  const at = now.toISOString();
  const lapsed = db
    .prepare(
      `SELECT id FROM conversations WHERE kind = 'patient' AND status != 'resolved' AND assistant = 'paused'
         AND assistant_paused_until IS NOT NULL AND assistant_paused_until <= ?
         AND promise_kind IN ('first_reply', 'next_reply', 'resolution')`,
    )
    .pluck()
    .all(at) as number[];
  for (const id of lapsed) recomputePromise(db, id, now);

  const late = db
    .prepare(
      `SELECT id, promise_kind AS kind, promise_due_at AS due FROM conversations
       WHERE status != 'resolved' AND promise_due_at IS NOT NULL AND promise_breached_at IS NULL AND promise_due_at < ?`,
    )
    .all(at) as { id: number; kind: PromiseKind; due: IsoTime }[];
  let marked = 0;
  for (const c of late) {
    marked += db
      .transaction((): number => {
        const info = db
          .prepare(
            `UPDATE conversations SET promise_breached_at = ?
             WHERE id = ? AND status != 'resolved' AND promise_breached_at IS NULL AND promise_kind = ? AND promise_due_at = ?`,
          )
          .run(at, c.id, c.kind, c.due);
        if (info.changes === 0) return 0;
        addEvent(db, c.id, 'promise_breached', { kind: c.kind }, SYSTEM, at);
        return 1;
      })
      .immediate();
  }
  return marked;
}

/** Sweeps every minute (or `everyMs`) on the practice clock, so a demo-time jump moves it. The timer never keeps the process alive. */
export function startPromiseSweeper(deps: AppDeps, everyMs = 60_000): { stop(): void } {
  const timer = setInterval(() => {
    try {
      sweepPromises(deps.db, clockNow());
    } catch (err) {
      // the error class only: a message could carry a row's text
      deps.log.error({ err: err instanceof Error ? err.name : 'error' }, 'promise sweep failed');
    }
  }, everyMs);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}
