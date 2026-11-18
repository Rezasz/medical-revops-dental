// One trace per turn (FD-30 rule 10): the steps in order with their time since the turn started, saved on the turn's
// assistant_turns row. The trace may hold message text, a detector's match and the classifier's reason, so it is read
// in the app and the Playground only; logs carry the conversation id, the outcome, error classes and milliseconds.

import type { IsoTime, Policy, TurnOutcome, TurnStep } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';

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
