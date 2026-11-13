import { describe, expect, it } from 'vitest';
import { addDays } from '../../lib/time.js';
import { episodesPart } from './episodes.js';
import { byEpisode, fakeContext, planAll, threadOf } from './fake-context.js';
import { HISTORY_PARTS } from './parts.js';
import { practiceDay } from './plan.js';
import type { HistoryAction } from './types.js';

// The conversations part and the bookings that every part writes (FD-78 Part 2).

const ctx = fakeContext();
const all: HistoryAction[] = HISTORY_PARTS.flatMap((p) => planAll(ctx, p).flatMap((d) => d.actions));
const booked = all.filter((a): a is Extract<HistoryAction, { kind: 'event' }> => a.kind === 'event' && a.type === 'visit_booked');

describe('the conversations planner', () => {
  it('bookings carry their appointment, time and via', () => {
    const patients = new Map(ctx.patients.map((p) => [p.id, p]));
    const scenarios = new Set(ctx.scenarios.map((s) => s.key));
    const eps = byEpisode(all);
    // exactly one visit_booked for each booking Dentrix holds, at the minute the booking was made
    expect(ctx.bookings.length).toBeGreaterThan(300);
    const events = new Map(booked.map((e) => [e.detail.appointment_id as string, e]));
    expect(events.size).toBe(booked.length);
    expect(events.size).toBe(ctx.bookings.length);
    const vias = new Set<string>();
    for (const b of ctx.bookings) {
      const e = events.get(b.appointment_id);
      expect(e, b.appointment_id).toBeTruthy();
      const event = e as Extract<HistoryAction, { kind: 'event' }>;
      expect(event.at.toISOString(), b.appointment_id).toBe(new Date(b.created_at).toISOString());
      expect(event.detail.rescheduled).toBe(false);
      const via = event.detail.via as string;
      vias.add(via.startsWith('wf:') || via === 'online_booking' || via === 'cancellation_fill' ? via : scenarios.has(via) ? 'scenario' : via);
      // the via: a scenario key, wf:recall after a recall text, the waitlist's own, or the booking page's
      if (b.booked_by === 'online') expect(via).toBe('online_booking');
      else expect(via === 'wf:recall' || via === 'cancellation_fill' || scenarios.has(via), `${b.appointment_id} via ${via}`).toBe(true);
      // the episode is the patient's, and happens on the day of the booking
      const list = eps.get(event.episode) as HistoryAction[];
      expect(new Set(list.map((a) => practiceDay(a.at)))).toEqual(new Set([practiceDay(b.created_at)]));
      const th = threadOf(list);
      expect(th?.patient_id, b.appointment_id).toBe(b.patient_id);
      const patient = patients.get(b.patient_id);
      if (th?.channel === 'sms') expect(th.address).toBe(patient?.phone);
      if (th?.channel === 'voice') expect(th.address).toBe(patient?.phone);
      if (via === 'wf:recall') {
        // a recall text went out first, from the recall workflow, and the run says it booked
        const send = list.find((a) => a.kind === 'outbound' && a.author.kind === 'workflow' && a.author.key === 'recall');
        expect(send, b.appointment_id).toBeTruthy();
        expect((send as HistoryAction).at.getTime()).toBeLessThan(event.at.getTime());
        expect(b.type === 'prophy' || b.type === 'perio_maint').toBe(true);
        const run = list.find((a) => a.kind === 'row' && a.table === 'workflow_runs') as Extract<HistoryAction, { kind: 'row' }>;
        expect(run.values).toMatchObject({ exit_reason: 'booked', goal_ref: b.appointment_id, goal_at: b.created_at });
      }
      if (via === 'cancellation_fill') {
        const fill = list.find((a) => a.kind === 'row' && a.table === 'waitlist_fills') as Extract<HistoryAction, { kind: 'row' }>;
        expect(fill.values).toMatchObject({ state: 'filled', booked_appointment_id: b.appointment_id, provider_id: b.provider_id, date: b.date, start: b.start });
      }
    }
    // every kind of via is written
    expect(vias).toEqual(new Set(['scenario', 'wf:recall', 'online_booking', 'cancellation_fill']));
    // a patient not in the context is left out: the planner only writes about patients the app knows
    const without = fakeContext({ patients: 40, bookingsPerDay: 6 });
    const stranger = { ...without.bookings[0], appointment_id: 'appt_stranger', patient_id: 'pat_unknown' } as (typeof without.bookings)[number];
    const withStranger = { ...without, bookings: [...without.bookings, stranger] };
    const planned = withStranger.bookings.length > 0 ? planAll(withStranger, episodesPart).flatMap((d) => d.actions) : [];
    expect(planned.some((a) => a.kind === 'event' && a.detail.appointment_id === 'appt_stranger')).toBe(false);
  });

  it('staff answer inside the promise or after it, and a late answer is swept first', () => {
    const eps = byEpisode(planAll(ctx, episodesPart).flatMap((d) => d.actions));
    let late = 0;
    let onTime = 0;
    for (const list of eps.values()) {
      const handoff = list.find((a) => a.kind === 'event' && a.type === 'handoff') as Extract<HistoryAction, { kind: 'event' }> | undefined;
      if (!handoff) continue;
      const staff = list.find((a) => a.kind === 'outbound' && a.author.kind === 'staff') as HistoryAction;
      const wait = (staff.at.getTime() - handoff.at.getTime()) / 60_000;
      // the target in open minutes: 5 urgent, 30 clinical, 15 otherwise; a handed-off thread starts and ends inside open time
      const target = handoff.priority === 'urgent' ? 5 : handoff.detail.team === 'clinical' ? 30 : 15;
      const sweep = list.find((a) => a.kind === 'sweep');
      if (sweep) {
        late += 1;
        expect(wait, handoff.episode).toBeGreaterThan(target);
        expect(sweep.at.getTime()).toBeGreaterThan(handoff.at.getTime() + target * 60_000);
        expect(sweep.at.getTime()).toBeLessThan(staff.at.getTime());
      } else {
        onTime += 1;
        expect(wait, handoff.episode).toBeLessThan(target);
      }
    }
    expect(late).toBeGreaterThan(20);
    expect(onTime).toBeGreaterThan(200);
  });

  it('plans nothing on a day after the window, and a closed day hands nothing off', () => {
    for (const { day, actions } of planAll(ctx, episodesPart)) {
      expect(day <= ctx.to).toBe(true);
      const w = new Date(`${day}T12:00:00Z`).getUTCDay();
      if (w === 0 || w === 6) expect(actions.some((a) => a.kind === 'draft' || (a.kind === 'event' && a.type === 'handoff')), day).toBe(false);
    }
    expect(addDays(ctx.to, 1) > ctx.to).toBe(true);
  });
});
