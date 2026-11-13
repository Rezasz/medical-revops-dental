import { describe, expect, it } from 'vitest';
import { byEpisode, fakeContext, planAll, threadOf } from './fake-context.js';
import { fillsPart } from './fills.js';
import type { HistoryAction } from './types.js';

// The fills part (FD-78 Part 2).

type Row = Extract<HistoryAction, { kind: 'row' }>;
const ctx = fakeContext();
const all = planAll(ctx, fillsPart).flatMap((d) => d.actions);

describe('the fills planner', () => {
  it('a filled fill ends in the booking its accepted offer made; an unfilled one opens no thread', () => {
    const eps = [...byEpisode(all).values()];
    expect(eps.length).toBeGreaterThan(15);
    const refs = new Set<string>();
    for (const list of eps) {
      const fill = list.find((a) => a.kind === 'row' && a.table === 'waitlist_fills') as Row;
      const offers = list.filter((a): a is Row => a.kind === 'row' && a.table === 'waitlist_offers');
      expect(refs.has(fill.values.ref as string), 'a fill reference is unique').toBe(false);
      refs.add(fill.values.ref as string);
      expect(fill.values.ref).toMatch(/^gap:\d{4}-\d{2}-\d{2}:[^:]+:\d{2}:\d{2}$/);
      for (const o of offers) {
        expect(JSON.parse(o.values.slot as string)).toMatchObject({ date: fill.values.date, start: fill.values.start, provider_id: fill.values.provider_id });
        expect(['declined', 'expired', 'accepted']).toContain(o.values.state);
      }
      expect(new Set(offers.map((o) => o.values.entry_id)).size, 'one offer per waitlist entry').toBe(offers.length);
      if (fill.values.state === 'filled') {
        const accepted = offers.filter((o) => o.values.state === 'accepted');
        expect(accepted.length).toBe(1);
        expect(accepted[0]?.values.patient_id).toBe(ctx.bookings.find((b) => b.appointment_id === fill.values.booked_appointment_id)?.patient_id);
        // the accepted offer's thread: the offer, the patient's yes, the booking, the confirmation
        const th = threadOf(list);
        expect(th?.channel).toBe('sms');
        const yes = list.findIndex((a) => a.kind === 'inbound');
        const booked = list.findIndex((a) => a.kind === 'event' && a.type === 'visit_booked');
        expect(yes).toBeGreaterThan(list.findIndex((a) => a.kind === 'outbound'));
        expect(booked).toBeGreaterThan(yes);
        // the earlier offers had no thread of their own
        for (const o of offers.filter((x) => x.values.state !== 'accepted')) expect(o.values.conversation_id).toBeNull();
      } else {
        expect(fill.values.state).toBe('unfilled');
        expect(['no_match', 'too_late', 'taken_elsewhere']).toContain(fill.values.reason);
        expect(threadOf(list)).toBeNull();
        expect(offers.every((o) => o.values.state !== 'accepted')).toBe(true);
      }
    }
  });

  it('every offer slot carries the end and room of the visit it offers', () => {
    expect(all.some((a) => a.kind === 'row' && a.table === 'waitlist_offers')).toBe(true);
    for (const [id, list] of byEpisode(all)) {
      const fill = list.find((a) => a.kind === 'row' && a.table === 'waitlist_fills') as Row;
      for (const o of list.filter((a): a is Row => a.kind === 'row' && a.table === 'waitlist_offers')) {
        const slot = JSON.parse(o.values.slot as string) as Record<string, string>;
        expect(slot.end, `${id} offers a slot with no end`).toBe(fill.values.end);
        // the end and the room are a real booking's in the mirror: the same start, end, provider and room
        expect(ctx.bookings.some((b) => b.start === slot.start && b.end === slot.end && b.provider_id === slot.provider_id && b.operatory_id === slot.operatory_id), `${id} offers a slot no booking has`).toBe(true);
      }
    }
  });
});
