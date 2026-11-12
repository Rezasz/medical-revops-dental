import { describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { exceptionDue } from './due.js';

// The default profile is Mon–Fri 07:30–16:30. Pure: every time is handed in, none is read from the clock.
const P = DEFAULT_PRACTICE_PROFILE;
const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const TUE_10 = at('2026-11-10', '10:00');

describe('exceptionDue', () => {
  it('one business day, or the visit − 24 h when sooner, never inside 30 business minutes', () => {
    // No visit, or one far off: one business day on.
    expect(exceptionDue(TUE_10, null, P)).toEqual(at('2026-11-11', '10:00'));
    expect(exceptionDue(TUE_10, at('2026-11-16', '08:00'), P)).toEqual(at('2026-11-11', '10:00'));
    // A visit Thursday 08:00: its eve at 08:00 comes before tomorrow 10:00.
    expect(exceptionDue(TUE_10, at('2026-11-12', '08:00'), P)).toEqual(at('2026-11-11', '08:00'));
    // A visit tomorrow 09:00: its eve is already past, so the floor of 30 business minutes holds.
    expect(exceptionDue(TUE_10, at('2026-11-11', '09:00'), P)).toEqual(at('2026-11-10', '10:30'));
    // Friday 16:00: one business day is Monday 16:00; the floor (16:30 closing) is earlier, so Monday stands.
    expect(exceptionDue(at('2026-11-13', '16:00'), null, P)).toEqual(at('2026-11-16', '16:00'));
    // Saturday: the floor counts from Monday's opening, so a visit Monday 09:00 (eve Sunday) is due Monday 08:00.
    expect(exceptionDue(at('2026-11-14', '11:00'), at('2026-11-16', '09:00'), P)).toEqual(at('2026-11-16', '08:00'));
  });
});
