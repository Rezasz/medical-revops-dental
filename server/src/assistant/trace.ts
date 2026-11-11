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
