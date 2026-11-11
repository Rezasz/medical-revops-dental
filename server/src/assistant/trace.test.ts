import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import type { TurnStep } from '../contracts.js';
import { recordInbound } from '../conversations/core.js';
import { setClockForTests } from '../lib/clock.js';
import { finishTurn, lastInputTo, lastOffer, offerIn, startTurn, Trace } from './trace.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

let clockMs = Date.parse('2026-11-10T10:00:00-07:00');
const tick = (ms: number) => (clockMs += ms);

function setup() {
  tmp = tmpDb();
  setClockForTests(() => clockMs);
  const id = recordInbound(tmp.db, { channel: 'sms', address: '+16025550181', body: 'Hello' }).conversation.id;
  return { db: tmp.db, id };
}

const offerStep = (options: { slot_id: string; label: string }[], ok = true): TurnStep => ({
  at_ms: 1,
  kind: 'action',
  detail: { name: 'find_slots', dry_run: false, args: { type: 'prophy' }, result: ok ? { ok: true, value: { options } } : { ok: false, error: 'unavailable' }, ms: 3 },
});
const A = { slot_id: 'aaa.sig', label: 'Tue, Nov 17 at 9:00 AM with Dr. Vale' };
const B = { slot_id: 'bbb.sig', label: 'Wed, Nov 18 at 2:30 PM with Dr. Vale' };

function record(db: TmpDb['db'], id: number, steps: TurnStep[]): number {
  const turn = startTurn(db, id);
  finishTurn(db, turn, { outcome: 'replied', scenario_key: 'book_visit', policy: 'auto', language: 'en', steps, tokens_in: 10, tokens_out: 5, latency_ms: 42 });
  return turn;
}

describe('the turn trace', () => {
  it('a turn row is written as it starts and completed with its steps, tokens and latency', () => {
    const { db, id } = setup();
    const trace = new Trace();
    trace.add('identified', { tier: 'verified', input_to: 7 });
    trace.add('policy', { policy: 'auto' });
    expect(trace.steps.map((s) => s.kind)).toEqual(['identified', 'policy']);
    expect(trace.steps[1]!.at_ms).toBeGreaterThanOrEqual(trace.steps[0]!.at_ms);

    const turn = startTurn(db, id);
    expect(db.prepare('SELECT outcome, trace, finished_at FROM assistant_turns WHERE id = ?').get(turn)).toEqual({ outcome: 'skipped', trace: '[]', finished_at: null });
    tick(500);
    finishTurn(db, turn, { outcome: 'replied', scenario_key: 'hours', policy: 'auto', language: 'en', steps: trace.steps, tokens_in: 120, tokens_out: 30, latency_ms: 500 });
    const row = db.prepare('SELECT * FROM assistant_turns WHERE id = ?').get(turn) as Record<string, unknown>;
    expect(row).toMatchObject({ conversation_id: id, outcome: 'replied', scenario_key: 'hours', policy: 'auto', language: 'en', tokens_in: 120, tokens_out: 30, latency_ms: 500 });
    expect(JSON.parse(row.trace as string)).toEqual(trace.steps);
    expect(Date.parse(row.finished_at as string) - Date.parse(row.started_at as string)).toBe(500);
  });

  it("the last input an earlier turn took is the largest input_to in the conversation's traces", () => {
    const { db, id } = setup();
    expect(lastInputTo(db, id)).toBe(0);
    record(db, id, [{ at_ms: 0, kind: 'identified', detail: { tier: 'unknown', input_to: 4 } }]);
    record(db, id, [{ at_ms: 0, kind: 'identified', detail: { tier: 'unknown', input_to: 9 } }]);
    record(db, id, [{ at_ms: 0, kind: 'policy', detail: { skipped: 'no_input' } }]);
    expect(lastInputTo(db, id)).toBe(9);
    const other = recordInbound(db, { channel: 'sms', address: '+16025550182', body: 'Hi' }).conversation.id;
    expect(lastInputTo(db, other)).toBe(0);
  });

  it("the offer is the newest successful find_slots in the conversation's turns since a time", () => {
    const { db, id } = setup();
    const since = new Date(clockMs - 1).toISOString();
    expect(lastOffer(db, id, since)).toEqual([]);
    record(db, id, [offerStep([A])]);
    tick(60_000);
    record(db, id, [offerStep([A, B]), offerStep([], false)]);
    expect(lastOffer(db, id, since)).toEqual([A, B]);
    // A turn started before `since` no longer counts.
    expect(lastOffer(db, id, new Date(clockMs + 1).toISOString())).toEqual([]);
    expect(offerIn({ at_ms: 0, kind: 'reply', detail: { text: 'x' } })).toBeNull();
    expect(offerIn(offerStep([], false))).toBeNull();
    expect(offerIn(offerStep([{ slot_id: 'x', label: 'y' }]))).toEqual([{ slot_id: 'x', label: 'y' }]);
  });
});
