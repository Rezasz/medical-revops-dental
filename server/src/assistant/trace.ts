// One trace per turn (FD-30 rule 10): the steps in order with their time since the turn started, saved on the turn's
// assistant_turns row. The trace may hold message text, a detector's match and the classifier's reason, so it is read
// in the app and the Playground only; logs carry the conversation id, the outcome, error classes and milliseconds.

import type { IsoTime, Policy, TurnOutcome, TurnStep } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import { COMPLETING } from './scenarios.js';

export class Trace {
  readonly steps: TurnStep[] = [];
  private readonly t0 = performance.now();

  add(kind: TurnStep['kind'], detail: unknown): void {
    this.steps.push({ at_ms: this.ms(), kind, detail });
  }

  ms(): number {
    return Math.round(performance.now() - this.t0);
  }
}

/** The turn's row, written as it starts so the turn has its id; finishTurn completes it. */
export function startTurn(db: Db, conversationId: number): number {
  const info = db
    .prepare("INSERT INTO assistant_turns (conversation_id, started_at, outcome, trace) VALUES (?, ?, 'skipped', '[]')")
    .run(conversationId, nowIso());
  return Number(info.lastInsertRowid);
}

export interface TurnRecord {
  outcome: TurnOutcome;
  scenario_key: string | null;
  policy: Policy | null;
  language: string | null;
  steps: TurnStep[];
  tokens_in: number | null;
  tokens_out: number | null;
  latency_ms: number;
}

export function finishTurn(db: Db, turnId: number, r: TurnRecord): void {
  db.prepare(
    `UPDATE assistant_turns SET finished_at = ?, outcome = ?, scenario_key = ?, policy = ?, language = ?, trace = ?, tokens_in = ?,
       tokens_out = ?, latency_ms = ? WHERE id = ?`,
  ).run(nowIso(), r.outcome, r.scenario_key, r.policy, r.language, JSON.stringify(r.steps), r.tokens_in, r.tokens_out, r.latency_ms, turnId);
}

/** The newest message id an earlier turn took as its input (its first step's `input_to`); 0 when none. */
export function lastInputTo(db: Db, conversationId: number): number {
  const v = db
    .prepare(
      `SELECT max(CAST(json_extract(s.value, '$.detail.input_to') AS INTEGER))
         FROM assistant_turns t, json_each(t.trace) s
        WHERE t.conversation_id = ? AND json_extract(s.value, '$.detail.input_to') IS NOT NULL`,
    )
    .pluck()
    .get(conversationId) as number | null;
  return v ?? 0;
}

export interface Offered {
  slot_id: string;
  label: string;
}

/**
 * The options of the conversation's latest successful find_slots in a turn started since `since`: what the patient
 * last saw offered (FD-29 signs each slot for this conversation for 30 minutes).
 */
export function lastOffer(db: Db, conversationId: number, since: IsoTime): Offered[] {
  const rows = db
    .prepare('SELECT trace FROM assistant_turns WHERE conversation_id = ? AND started_at >= ? ORDER BY id DESC LIMIT 20')
    .pluck()
    .all(conversationId, since) as string[];
  for (const raw of rows) {
    const steps = parseJson<TurnStep[]>(raw, []);
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const options = offerIn(steps[i]);
      if (options) return options;
    }
  }
  return [];
}

/**
 * FD-162: lastOffer's offer with the ids of the messages its own turn sent through the gate (its `gate` steps), so the
 * engine can tell whether the newest message the patient got is that offer's reply. Null with no offer since `since`.
 */
export function lastOfferSent(db: Db, conversationId: number, since: IsoTime): { options: Offered[]; message_ids: number[] } | null {
  const rows = db
    .prepare('SELECT trace FROM assistant_turns WHERE conversation_id = ? AND started_at >= ? ORDER BY id DESC LIMIT 20')
    .pluck()
    .all(conversationId, since) as string[];
  for (const raw of rows) {
    const steps = parseJson<TurnStep[]>(raw, []);
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const options = offerIn(steps[i]);
      if (!options) continue;
      const ids = steps.flatMap((s) => {
        const id = s.kind === 'gate' ? (s.detail as { message_id?: unknown } | null)?.message_id : undefined;
        return typeof id === 'number' ? [id] : [];
      });
      return { options, message_ids: ids };
    }
  }
  return null;
}

/** An offer with the scenario and via of the turn that made it (FD-129 item 10): what the pick hint names. */
export interface PlacedOffer {
  options: Offered[];
  scenario_key: string;
  via: string;
}

/**
 * A turn's newest find_slots offer, read from the last step back as lastOffer reads it, with the scenario and via of
 * the turn's own placement before it: the policy step runPolicy writes with a string scenario_key. Null with no offer,
 * or when the turn placed no scenario before it.
 */
export function placedOffer(steps: readonly TurnStep[]): PlacedOffer | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const options = offerIn(steps[i]);
    if (!options) continue;
    for (let j = i - 1; j >= 0; j -= 1) {
      const placed = placementIn(steps[j]);
      if (placed) return { options, ...placed };
    }
    return null;
  }
  return null;
}

/**
 * lastOffer's offer with the placement of the turn that made it. The newest turn since `since` that holds an offer
 * decides, and nothing older is read: its offer is the last one the patient saw.
 */
export function lastPlacedOffer(db: Db, conversationId: number, since: IsoTime): PlacedOffer | null {
  const rows = db
    .prepare('SELECT trace FROM assistant_turns WHERE conversation_id = ? AND started_at >= ? ORDER BY id DESC LIMIT 20')
    .pluck()
    .all(conversationId, since) as string[];
  for (const raw of rows) {
    const steps = parseJson<TurnStep[]>(raw, []);
    if (steps.some((s) => offerIn(s) !== null)) return placedOffer(steps);
  }
  return null;
}

/** The scenario a thread is in (FD-161), with the via of the turn that placed it. */
export interface ActiveScenario {
  scenario_key: string;
  via: string;
}

/**
 * The scenario a finished turn leaves its thread in: the one it placed, when the turn replied and neither completed the
 * work (an action of COMPLETING succeeded, dry or not), nor handed off (in code, or the model's hand_off). Null
 * otherwise: a draft and a blocked or failed reply hand off, so only a reply keeps it.
 */
export function activeIn(outcome: TurnOutcome, steps: readonly TurnStep[]): ActiveScenario | null {
  if (outcome !== 'replied') return null;
  let placed: ActiveScenario | null = null;
  for (const step of steps) {
    if (step.kind === 'handoff') return null;
    if (step.kind === 'action') {
      const d = step.detail as { name?: unknown; result?: { ok?: unknown } } | null;
      if (d?.result?.ok === true && typeof d.name === 'string' && ((COMPLETING as readonly string[]).includes(d.name) || d.name === 'hand_off')) return null;
    }
    placed ??= placementIn(step);
  }
  return placed;
}

/**
 * The conversation's active scenario: the newest finished turn since `since` that took input decides (a turn that took
 * none, such as a no_input skip, is passed over). It ends, as people or the practice took the thread up since that turn:
 * - on a resolve after the turn started;
 * - on a message to the patient no assistant turn sent, after the turn started (FD-161 fix 1, review B1 and N2): a
 *   workflow's step or a staff reply, so the reply to a newer workflow message falls to the workflow's hint as before.
 *   A blocked or failed one never reached the patient; a system message counts only once the turn is over, since the
 *   turn's own opt-in confirmation is the system's;
 * - on a change of the conversation's patient after the turn (review N3): the turn's own registration links inside it.
 */
export function lastActiveScenario(db: Db, conversationId: number, since: IsoTime): ActiveScenario | null {
  const rows = db
    .prepare(
      'SELECT started_at, finished_at, outcome, trace FROM assistant_turns WHERE conversation_id = ? AND finished_at IS NOT NULL AND started_at >= ? ORDER BY id DESC LIMIT 20',
    )
    .all(conversationId, since) as { started_at: IsoTime; finished_at: IsoTime; outcome: TurnOutcome; trace: string }[];
  for (const row of rows) {
    const steps = parseJson<TurnStep[]>(row.trace, []);
    if (!steps.some((s) => s.kind === 'identified')) continue;
    const active = activeIn(row.outcome, steps);
    if (active === null) return null;
    const resolved = db
      .prepare("SELECT 1 FROM conversation_events WHERE conversation_id = ? AND type = 'status' AND json_extract(detail, '$.to') = 'resolved' AND at >= ?")
      .get(conversationId, row.started_at);
    const othersWrote = db
      .prepare(
        `SELECT 1 FROM conversation_messages
          WHERE conversation_id = ? AND direction = 'out' AND kind IN ('message', 'call_turn') AND author_kind != 'assistant'
            AND (delivery IS NULL OR delivery NOT IN ('blocked', 'failed'))
            AND created_at >= ? AND (author_kind != 'system' OR created_at > ?)
         UNION ALL
         SELECT 1 FROM workflow_run_steps WHERE conversation_id = ? AND outcome = 'sent' AND at >= ?`,
      )
      .get(conversationId, row.started_at, row.finished_at, conversationId, row.started_at);
    if (resolved !== undefined || othersWrote !== undefined || relinkedAfter(db, conversationId, row.finished_at)) return null;
    return active;
  }
  return null;
}

/** The conversation's patient changed after `at`: an `identified` event naming another patient than the one before it. */
function relinkedAfter(db: Db, conversationId: number, at: IsoTime): boolean {
  const events = db
    .prepare("SELECT at, json_extract(detail, '$.patient_id') AS patient_id FROM conversation_events WHERE conversation_id = ? AND type = 'identified' ORDER BY id")
    .all(conversationId) as { at: IsoTime; patient_id: string | null }[];
  let patient: string | null = null;
  for (const e of events) {
    if (e.at > at && e.patient_id !== patient) return true;
    patient = e.patient_id;
  }
  return false;
}

/** A policy step's placed scenario and via, or null when the step is anything else or placed no scenario. */
function placementIn(step: TurnStep | undefined): { scenario_key: string; via: string } | null {
  if (step?.kind !== 'policy') return null;
  const d = step.detail as { scenario_key?: unknown; via?: unknown } | null;
  return typeof d?.scenario_key === 'string' && typeof d.via === 'string' ? { scenario_key: d.scenario_key, via: d.via } : null;
}

/** A find_slots action step's options, or null when the step is anything else. */
export function offerIn(step: TurnStep | undefined): Offered[] | null {
  if (step?.kind !== 'action') return null;
  const d = step.detail as { name?: unknown; dry_run?: unknown; result?: { ok?: unknown; value?: { options?: unknown } } } | null;
  if (d?.name !== 'find_slots' || d.result?.ok !== true || !Array.isArray(d.result.value?.options)) return null;
  const options = d.result.value.options.filter(
    (o): o is Offered => typeof o === 'object' && o !== null && typeof (o as Offered).slot_id === 'string' && typeof (o as Offered).label === 'string',
  );
  return options.length > 0 ? options.map((o) => ({ slot_id: o.slot_id, label: o.label })) : null;
}
