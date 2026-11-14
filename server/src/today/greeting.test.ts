import { describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { zonedInstant } from '../lib/time.js';
import { headline, newItems, subline, type ItemFact } from './greeting.js';

const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
// The last closing before Wednesday 2026-11-11 07:05 is Tuesday 16:30.
const SINCE = phx('2026-11-10', '16:30');
const ALL = { all: true } as const;

let seq = 0;
const fact = (over: Partial<ItemFact> & { at: Date }): ItemFact => {
  const { at, ...rest } = over;
  seq += 1;
  return { conversation_id: seq, open: true, team_id: 1, assignee_id: null, began_at: at.toISOString(), title: `Title ${seq}`, label: `Label ${seq}`, ...rest };
};

describe('the greeting', () => {
  it('new means open and begun since the last closing: a handoff, a pending draft, an exception', () => {
    const needAfter = fact({ at: phx('2026-11-10', '20:00'), conversation_id: 11 });
    const needBefore = fact({ at: phx('2026-11-10', '15:59'), conversation_id: 12 });
    const draftLate = fact({ at: phx('2026-11-11', '06:40'), conversation_id: 13 });
    const excAt = fact({ at: SINCE, conversation_id: 21 });
    const excBefore = fact({ at: new Date(SINCE.getTime() - 1), conversation_id: 22 });
    const excEarly = fact({ at: phx('2026-11-10', '23:10'), conversation_id: 23 });
    const g = newItems([draftLate, needBefore, needAfter], [excBefore, excEarly, excAt], SINCE, ALL);
    // Begun at or after the closing counts, oldest first, and the exception from the minute before does not.
    expect(g.new_items.map((i) => [i.conversation_id, i.kind])).toEqual([
      [21, 'exception'],
      [11, 'needs_person'],
      [23, 'exception'],
      [13, 'needs_person'],
    ]);
    expect(g.new_total).toBe(4);
    expect(g.older_open).toBe(2);
    expect(g.new_items[0]).toEqual({ conversation_id: 21, kind: 'exception', title: excAt.title, label: excAt.label, at: SINCE.toISOString() });

    // The list keeps the first six; the total counts them all.
    const many = Array.from({ length: 8 }, (_, i) => fact({ at: new Date(SINCE.getTime() + (i + 1) * 60_000), conversation_id: 100 + i }));
    const capped = newItems(many, [], SINCE, ALL);
    expect(capped.new_items.map((i) => i.conversation_id)).toEqual([100, 101, 102, 103, 104, 105]);
    expect(capped.new_total).toBe(8);
    expect(capped.older_open).toBe(0);
  });

  it('workflow tasks, callbacks and resolved items never count', () => {
    const resolved = fact({ at: phx('2026-11-10', '20:00'), open: false, conversation_id: 31 });
    const resolvedExc = fact({ at: phx('2026-11-10', '21:00'), open: false, conversation_id: 32 });
    const live = fact({ at: phx('2026-11-10', '22:00'), conversation_id: 33 });
    const g = newItems([resolved], [resolvedExc, live], SINCE, ALL);
    expect(g.new_items.map((i) => i.conversation_id)).toEqual([33]);
    expect(g.new_total).toBe(1);
    // A resolved item that began before the closing is not "still open from before" either.
    const oldResolved = fact({ at: phx('2026-11-09', '10:00'), open: false, conversation_id: 34 });
    expect(newItems([oldResolved], [], SINCE, ALL)).toMatchObject({ new_total: 0, older_open: 0 });
    // The pure function is only handed needs and exceptions: workflow tasks and callbacks are left out by the loader
    // (extras.test.ts writes both and reads them back through todayFor).
  });

  it('admins see every team; staff see their teams and their own', () => {
    const billing = fact({ at: phx('2026-11-10', '20:00'), team_id: 1, conversation_id: 41 });
    const clinical = fact({ at: phx('2026-11-10', '20:05'), team_id: 2, conversation_id: 42 });
    const mineElsewhere = fact({ at: phx('2026-11-10', '20:10'), team_id: 2, assignee_id: 7, conversation_id: 43 });
    const noTeam = fact({ at: phx('2026-11-10', '20:15'), team_id: null, conversation_id: 44 });
    const clinicalOlder = fact({ at: phx('2026-11-10', '09:00'), team_id: 2, conversation_id: 45 });
    const billingOlder = fact({ at: phx('2026-11-10', '09:00'), team_id: 1, conversation_id: 46 });
    const needs = [billing, clinical, mineElsewhere, noTeam, clinicalOlder, billingOlder];

    const admin = newItems(needs, [], SINCE, ALL);
    expect(admin.new_items.map((i) => i.conversation_id)).toEqual([41, 42, 43, 44]);
    expect(admin.older_open).toBe(2);

    const staff = newItems(needs, [], SINCE, { teams: [1], staff_id: 7 });
    // Their team's, and the one assigned to them in another team; not the other team's, not one with no team.
    expect(staff.new_items.map((i) => i.conversation_id)).toEqual([41, 43]);
    expect(staff.new_total).toBe(2);
    expect(staff.older_open).toBe(1);

    const stranger = newItems(needs, [], SINCE, { teams: [], staff_id: 99 });
    expect(stranger).toMatchObject({ new_items: [], new_total: 0, older_open: 0 });
  });

  it('headline and subline: none, one, three; overnight or since Friday', () => {
    expect(headline('Marisol', 7, 3)).toBe('Good morning, Marisol — 3 items need you');
    expect(headline('Marisol', 7, 1)).toBe('Good morning, Marisol — 1 item needs you');
    expect(headline('Marisol', 7, 0)).toBe('Good morning, Marisol.');
    expect(headline(null, 7, 2)).toBe('Good morning — 2 items need you');
    expect(headline(null, 7, 0)).toBe('Good morning.');
    expect(headline('Marisol', 11, 0)).toBe('Good morning, Marisol.');
    expect(headline('Marisol', 12, 0)).toBe('Good afternoon, Marisol.');
    expect(headline('Marisol', 16, 4)).toBe('Good afternoon, Marisol — 4 items need you');
    expect(headline('Marisol', 17, 4)).toBe('Good evening, Marisol — 4 items need you');

    // Wednesday 07:05 after Tuesday's closing: overnight.
    const wed = phx('2026-11-11', '07:05');
    expect(subline({ handled: 41, since: SINCE, now: wed, needs: 2, exceptions: 3 })).toBe(
      'Your assistant handled 41 conversations overnight. 2 need a person and 3 exceptions are waiting.',
    );
    expect(subline({ handled: 1, since: SINCE, now: wed, needs: 1, exceptions: 1 })).toBe(
      'Your assistant handled 1 conversation overnight. 1 needs a person and 1 exception is waiting.',
    );
    // A zero part is left out; both zero says so.
    expect(subline({ handled: 5, since: SINCE, now: wed, needs: 2, exceptions: 0 })).toBe('Your assistant handled 5 conversations overnight. 2 need a person.');
    expect(subline({ handled: 5, since: SINCE, now: wed, needs: 0, exceptions: 3 })).toBe('Your assistant handled 5 conversations overnight. 3 exceptions are waiting.');
    expect(subline({ handled: 0, since: SINCE, now: wed, needs: 0, exceptions: 0 })).toBe(
      'Your assistant handled 0 conversations overnight. Nothing is waiting on a person.',
    );
    // Monday morning, since Friday's closing: not overnight.
    const fri = phx('2026-11-06', '16:30');
    const mon = phx('2026-11-09', '07:05');
    expect(subline({ handled: 12, since: fri, now: mon, needs: 2, exceptions: 1 })).toBe(
      'Your assistant handled 12 conversations since 4:30 PM Friday. 2 need a person and 1 exception is waiting.',
    );
    // The same evening or an afternoon after a night: since yesterday, not overnight.
    expect(subline({ handled: 3, since: SINCE, now: phx('2026-11-11', '13:00'), needs: 0, exceptions: 0 })).toBe(
      'Your assistant handled 3 conversations since 4:30 PM yesterday. Nothing is waiting on a person.',
    );
    expect(subline({ handled: 3, since: phx('2026-11-11', '08:00'), now: phx('2026-11-11', '13:00'), needs: 0, exceptions: 0 })).toBe(
      'Your assistant handled 3 conversations since 8:00 AM. Nothing is waiting on a person.',
    );
  });
});
