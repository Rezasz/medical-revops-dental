import { describe, expect, it } from 'vitest';
import { callOutcome, type OutcomeFacts } from '../../calls/finish.js';
import { callsPart } from './calls.js';
import { byEpisode, fakeContext, planAll, threadOf } from './fake-context.js';
import type { HistoryAction } from './types.js';

// The calls part (FD-78 Part 2).

type Row = Extract<HistoryAction, { kind: 'row' }>;
const ctx = fakeContext();
const all = planAll(ctx, callsPart).flatMap((d) => d.actions);
const calls = [...byEpisode(all).values()].filter((l) => l.some((a) => a.kind === 'row' && a.table === 'calls'));

/** The facts `callOutcome` reads, taken from the call's own events as the real end of a call takes them. */
function factsOf(list: HistoryAction[]): OutcomeFacts {
  const row = (list.find((a) => a.kind === 'row' && a.table === 'calls') as Row).values;
  const ended = list.find((a) => a.kind === 'event' && a.type === 'call_ended') as HistoryAction;
  const inside = list.filter((a) => a.kind === 'event' && a.at.getTime() < ended.at.getTime());
  const handoffs = inside.filter((a) => a.kind === 'event' && a.type === 'handoff').map((a) => (a as Extract<HistoryAction, { kind: 'event' }>).detail.via as string);
  const visits = inside.filter((a) => a.kind === 'event' && a.type === 'visit_booked').map((a) => (a as Extract<HistoryAction, { kind: 'event' }>).detail);
  const actions = JSON.parse(row.actions as string) as { name: string; ok: boolean }[];
  const facts = JSON.parse(row.facts as string) as { voicemail?: boolean; forwarded?: boolean };
  return {
    direction: row.direction as 'inbound',
    answered_by: row.answered_by as OutcomeFacts['answered_by'],
    handoff_vias: handoffs,
    booked: visits.some((v) => v.rescheduled === false),
    rescheduled: visits.some((v) => v.rescheduled === true),
    new_patient: actions.some((a) => a.name === 'register_new_patient' && a.ok),
    callback: false,
    forwarded: facts.forwarded === true,
    voicemail: facts.voicemail === true,
  };
}

describe('the calls planner', () => {
  it('call outcomes from callOutcome', () => {
    expect(calls.length).toBeGreaterThan(900);
    const seen = new Map<string, number>();
    for (const list of calls) {
      const row = (list.find((a) => a.kind === 'row' && a.table === 'calls') as Row).values;
      const ended = list.find((a) => a.kind === 'event' && a.type === 'call_ended') as Extract<HistoryAction, { kind: 'event' }>;
      const outcome = callOutcome(factsOf(list));
      expect(row.outcome, list[0]?.episode).toBe(outcome);
      expect(ended.detail.outcome, list[0]?.episode).toBe(outcome);
      seen.set(outcome, (seen.get(outcome) ?? 0) + 1);
      // the record's own shape
      expect(row.provider_call_id).toBe(`demo:${list[0]?.episode}`);
      expect(row.state).toBe('ended');
      expect(row.handled_by === 'agent' || row.handled_by === 'staff' || row.handled_by === null).toBe(true);
      expect(Date.parse(row.ended_at as string) - Date.parse(row.started_at as string)).toBe((row.duration_s as number) * 1000);
      const started = list.find((a) => a.kind === 'event' && a.type === 'call_started') as HistoryAction;
      expect(started.at.toISOString()).toBe(row.started_at);
      expect(ended.at.toISOString()).toBe(row.ended_at);
      // the agent's calls carry spoken turns on the voice thread; the desk's carry none
      const spoken = list.filter((a) => (a.kind === 'inbound' || a.kind === 'outbound') && a.call_turn === true);
      // a greeting and the caller's words at least; an answered call has the assistant's turn too
      if (row.handled_by === 'agent') expect(spoken.length, list[0]?.episode).toBeGreaterThanOrEqual(row.outcome === 'voicemail' ? 2 : 3);
      else expect(spoken.length).toBe(0);
      expect(threadOf(list)?.channel).toBe('voice');
      // every turn and the booking fall inside the call
      for (const a of spoken) {
        expect(a.at.getTime()).toBeGreaterThanOrEqual(started.at.getTime());
        expect(a.at.getTime()).toBeLessThanOrEqual(ended.at.getTime());
      }
    }
    for (const outcome of ['booked', 'new_patient_booked', 'handed_off', 'urgent_handoff', 'voicemail', 'missed', 'answered']) expect(seen.get(outcome) ?? 0, outcome).toBeGreaterThan(0);
    // a voicemail or a missed call is handed to the front office after the call ends, as the real end does
    for (const list of calls) {
      const row = (list.find((a) => a.kind === 'row' && a.table === 'calls') as Row).values;
      if (row.outcome !== 'voicemail' && row.outcome !== 'missed') continue;
      const ended = list.find((a) => a.kind === 'event' && a.type === 'call_ended') as HistoryAction;
      const handoff = list.find((a) => a.kind === 'event' && a.type === 'handoff') as Extract<HistoryAction, { kind: 'event' }>;
      expect(handoff.at.getTime()).toBeGreaterThan(ended.at.getTime());
      expect(handoff.detail.via).toBe(row.outcome === 'missed' ? 'missed_call' : 'voicemail');
    }
  });

  it('unknown callers use free numbers, and with fewer than 10 free they use web chat instead', () => {
    const own = new Set(ctx.patients.flatMap((p) => (p.phone === null ? [] : [p.phone])));
    const unknown = calls.map((l) => threadOf(l)).filter((t) => t !== null && !own.has(t.address));
    expect(unknown.length).toBeGreaterThan(50);
    for (const t of unknown) {
      expect(t?.patient_id).toBeNull();
      expect(ctx.freeNumbers).toContain(t?.address);
    }
    const few = fakeContext({ free: 6 });
    expect(few.freeNumbers.length).toBe(6);
    const planned = planAll(few, callsPart).flatMap((d) => d.actions);
    const phones = new Set(few.patients.flatMap((p) => (p.phone === null ? [] : [p.phone])));
    for (const a of planned) if (a.kind === 'open' || a.kind === 'inbound') if (a.channel === 'voice') expect(phones.has(a.address), 'a voice thread of an unknown number').toBe(true);
    const chats = [...byEpisode(planned).values()].filter((l) => threadOf(l)?.channel === 'webchat');
    expect(chats.length).toBeGreaterThan(50);
    for (const l of chats) expect(threadOf(l)?.address).toMatch(/^wc_[A-Za-z0-9_-]{22}$/);
  });
});
