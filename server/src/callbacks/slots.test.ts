import { describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE, type CallbackHours, type PracticeProfile } from '../contracts.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { callbackHoursFor, callbackHoursSchema, callbackLabel, openSlots, readPick } from './slots.js';

// The default practice is open Mon–Fri 07:30–16:30. 2026-11-10 is a Tuesday.
const P: PracticeProfile = DEFAULT_PRACTICE_PROFILE;
const phx = (date: string, time: string): string => zonedInstant(date, time, PRACTICE_TIME_ZONE).toISOString();
const at = (date: string, time: string): Date => new Date(phx(date, time));
const NONE: ReadonlyMap<string, number> = new Map();
const TEAMS = ['front_office', 'billing', 'clinical'];

const hours = (days: CallbackHours['teams'][string]['days'], o: { per_slot?: number; lead_minutes?: number } = {}): CallbackHours => ({
  teams: { billing: { days, per_slot: o.per_slot ?? 1 } },
  lead_minutes: o.lead_minutes ?? 30,
});

describe('callback slots', () => {
  it("slots are the 15-minute starts inside the team's hours, after the lead time", () => {
    // Ranges out of order still come back in time order; `to` is exclusive.
    const h = hours({ tue: [['13:00', '14:00'], ['09:00', '10:00']] }, { per_slot: 2 });
    expect(openSlots(h, 'billing', at('2026-11-10', '09:10'), P, NONE)).toEqual([phx('2026-11-10', '09:45'), phx('2026-11-10', '13:00')]);
    expect(openSlots(h, 'billing', at('2026-11-10', '09:10'), P, NONE, 6)).toEqual(
      ['09:45', '13:00', '13:15', '13:30', '13:45'].map((t) => phx('2026-11-10', t)),
    );
    // A slot exactly at now plus the lead time is offered.
    expect(openSlots(h, 'billing', at('2026-11-10', '09:15'), P, NONE, 1)).toEqual([phx('2026-11-10', '09:45')]);
    // The lead time is the settings'.
    const longer = hours({ tue: [['09:00', '10:00'], ['13:00', '14:00']] }, { lead_minutes: 240 });
    expect(openSlots(longer, 'billing', at('2026-11-10', '09:10'), P, NONE)).toEqual([phx('2026-11-10', '13:15'), phx('2026-11-10', '13:30')]);
  });

  it("after the day's hours the next open day's first slots are offered, skipping closed days and holidays", () => {
    const tueWed = hours({ tue: [['13:00', '14:00']], wed: [['13:00', '14:00']] });
    expect(openSlots(tueWed, 'billing', at('2026-11-10', '15:00'), P, NONE)).toEqual([phx('2026-11-11', '13:00'), phx('2026-11-11', '13:15')]);
    // The last slot of today, then the next open day's first.
    expect(openSlots({ ...tueWed, lead_minutes: 15 }, 'billing', at('2026-11-10', '13:25'), P, NONE)).toEqual([phx('2026-11-10', '13:45'), phx('2026-11-11', '13:00')]);

    // Friday evening: Saturday and Sunday are closed (team hours on Saturday do not open it), Monday is a holiday.
    const holiday: PracticeProfile = { ...P, holidays: ['2026-11-16'] };
    const week = hours({ mon: [['10:00', '11:00']], tue: [['10:00', '11:00']], sat: [['10:00', '11:00']], fri: [['10:00', '11:00']] });
    expect(openSlots(week, 'billing', at('2026-11-13', '15:00'), holiday, NONE)).toEqual([phx('2026-11-17', '10:00'), phx('2026-11-17', '10:15')]);
    expect(openSlots(week, 'billing', at('2026-11-13', '15:00'), P, NONE)).toEqual([phx('2026-11-16', '10:00'), phx('2026-11-16', '10:15')]);
    // Only today and the next open day: a team whose next hours are two open days away offers nothing.
    expect(openSlots(hours({ thu: [['13:00', '14:00']] }), 'billing', at('2026-11-10', '15:00'), P, NONE)).toEqual([]);
  });

  it('a slot holding per_slot callbacks is skipped', () => {
    const h = hours({ tue: [['13:00', '14:00']] }, { per_slot: 2 });
    const booked = new Map([
      [phx('2026-11-10', '13:00'), 2],
      [phx('2026-11-10', '13:15'), 1],
      [phx('2026-11-10', '13:30'), 3],
    ]);
    expect(openSlots(h, 'billing', at('2026-11-10', '10:00'), P, booked)).toEqual([phx('2026-11-10', '13:15'), phx('2026-11-10', '13:45')]);
    const one = hours({ tue: [['13:00', '13:30']] }, { per_slot: 1 });
    expect(openSlots(one, 'billing', at('2026-11-10', '10:00'), P, new Map([[phx('2026-11-10', '13:00'), 1]]))).toEqual([phx('2026-11-10', '13:15')]);
  });

  it('a team with no hours has no slots', () => {
    const now = at('2026-11-10', '08:00');
    expect(openSlots({ teams: {}, lead_minutes: 30 }, 'billing', now, P, NONE)).toEqual([]);
    expect(openSlots(hours({}), 'billing', now, P, NONE)).toEqual([]);
    expect(openSlots(hours({ tue: [] }), 'billing', now, P, NONE)).toEqual([]);
    expect(openSlots(hours({ tue: [['13:00', '14:00']] }), 'clinical', now, P, NONE)).toEqual([]);
  });

  it('callback hours refuse ranges off the quarter hour, reversed or overlapping, and unknown teams', () => {
    const schema = callbackHoursFor(TEAMS);
    const ok = (h: unknown) => schema.safeParse(h).success;
    const team = (days: unknown, per_slot = 1) => ({ teams: { billing: { days, per_slot } }, lead_minutes: 30 });

    expect(ok(team({ mon: [['09:00', '10:00'], ['10:00', '11:45']], fri: [['13:15', '16:30']] }))).toBe(true);
    expect(ok({ teams: {}, lead_minutes: 30 })).toBe(true);
    expect(ok({ teams: { billing: { days: {}, per_slot: 5 }, front_office: { days: { tue: [['08:00', '08:15']] }, per_slot: 1 } }, lead_minutes: 240 })).toBe(true);

    expect(ok(team({ mon: [['09:10', '10:00']] }))).toBe(false);
    expect(ok(team({ mon: [['09:00', '10:05']] }))).toBe(false);
    expect(ok(team({ mon: [['10:00', '09:00']] }))).toBe(false);
    expect(ok(team({ mon: [['10:00', '10:00']] }))).toBe(false);
    expect(ok(team({ mon: [['09:00', '10:00'], ['09:45', '11:00']] }))).toBe(false);
    expect(ok(team({ mon: [['13:00', '15:00'], ['09:00', '13:15']] }))).toBe(false);
    expect(ok(team({ mon: [['9:00', '10:00']] }))).toBe(false);
    expect(ok(team({ funday: [['09:00', '10:00']] }))).toBe(false);
    expect(ok(team({}, 0))).toBe(false);
    expect(ok(team({}, 6))).toBe(false);
    expect(ok({ ...team({}), lead_minutes: 14 })).toBe(false);
    expect(ok({ ...team({}), lead_minutes: 241 })).toBe(false);
    expect(ok({ teams: { marketing: { days: {}, per_slot: 1 } }, lead_minutes: 30 })).toBe(false);

    // The shape alone (what a saved value is read with) refuses the same ranges.
    expect(callbackHoursSchema.safeParse(team({ mon: [['09:00', '10:00'], ['09:45', '11:00']] })).success).toBe(false);
    expect(callbackHoursSchema.safeParse(team({ mon: [['09:00', '10:00']] })).success).toBe(true);
  });

  it('labels say today, tomorrow or the date, in English and Spanish', () => {
    const now = at('2026-11-10', '10:00');
    expect(callbackLabel(phx('2026-11-10', '14:15'), now, P, 'en')).toBe('today at 2:15 PM');
    expect(callbackLabel(phx('2026-11-10', '14:15'), now, P, 'es')).toBe('hoy a las 2:15 p. m.');
    expect(callbackLabel(phx('2026-11-10', '13:15'), now, P, 'es')).toBe('hoy a la 1:15 p. m.');
    expect(callbackLabel(phx('2026-11-10', '12:00'), now, P, 'en')).toBe('today at 12:00 PM');
    expect(callbackLabel(phx('2026-11-11', '09:00'), now, P, 'en')).toBe('tomorrow at 9:00 AM');
    expect(callbackLabel(phx('2026-11-11', '09:00'), now, P, 'es')).toBe('mañana a las 9:00 a. m.');
    expect(callbackLabel(phx('2026-11-12', '13:00'), now, P, 'en')).toBe('Thu, Nov 12 at 1:00 PM');
    expect(callbackLabel(phx('2026-11-12', '13:00'), now, P, 'es')).toBe('jue 12 nov a la 1:00 p. m.');
    // Late in the evening, practice time decides the day (UTC is already tomorrow).
    expect(callbackLabel(phx('2026-11-11', '08:00'), at('2026-11-10', '22:30'), P, 'en')).toBe('tomorrow at 8:00 AM');
  });

  it('readPick reads a number, a word or a matching time, and nothing else', () => {
    const two = [phx('2026-11-10', '13:00'), phx('2026-11-10', '14:15')];
    const one = [phx('2026-11-10', '14:15')];
    const read = (text: string, slots: readonly string[] = two) => readPick(text, slots, P);

    for (const [text, index] of [
      ['1', 0],
      ['2!', 1],
      ['uno', 0],
      ['the second one', 1],
      ['2:15', 1],
      ['a las 2:15', 1],
      ['2:15 pm', 1],
      ['2:15 p.m.', 1],
      ['2:15 p. m.', 1],
      ['at 2:15', 1],
      ['2.15', 1],
      ['1:00', 0],
      ['14:15', 1],
      ['First.', 0],
      ['the first', 0],
      ['first one', 0],
      ['the first one', 0],
      ['one', 0],
      ['two', 1],
      ['dos', 1],
      ['Primero', 0],
      ['la primera', 0],
      ['el segundo', 1],
      ['Option 1', 0],
      ['opción 2', 1],
      ['  1 👍 ', 0],
    ] as const) {
      expect(read(text), text).toBe(index);
    }
    expect(read('1', one)).toBe(0);
    expect(read('2:15 PM', one)).toBe(0);

    for (const text of ['2', 'two', 'the second one', 'option 2']) expect(read(text, one), text).toBeNull();
    for (const text of ['1 or 2', 'can you call at 3?', '3:00', '2:15 am', '', '👍', '12', 'yes', '1 2', 'one more question', '2:75']) {
      expect(read(text), text).toBeNull();
    }
    // A time that matches two offered slots is not a pick.
    expect(read('2:15', [phx('2026-11-10', '14:15'), phx('2026-11-11', '14:15')])).toBeNull();
    expect(read('2:15', [phx('2026-11-10', '02:15'), phx('2026-11-10', '14:15')])).toBeNull();
    expect(read('2:15 am', [phx('2026-11-10', '02:15'), phx('2026-11-10', '14:15')])).toBe(0);
  });
});
