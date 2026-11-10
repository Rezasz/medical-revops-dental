import { describe, expect, it } from 'vitest';
import type { PracticeProfile } from '../contracts.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { inSendWindow, nextWindowStart } from './window.js';

/** An instant on the practice's wall clock: Phoenix is UTC−7 all year. */
const phx = (date: string, time: string): Date => new Date(`${date}T${time}:00-07:00`);
const profile = (holidays: string[] = []): PracticeProfile => ({ ...structuredClone(DEFAULT_PRACTICE_PROFILE), holidays });

// 2026-11-09 is a Monday, 2026-11-14 a Saturday, 2026-11-15 a Sunday.
describe('the send window', () => {
  it('Mon–Fri 08:00–19:00 and Sat 09:00–13:00 in Phoenix', () => {
    const p = profile();
    const cases: [string, string, boolean][] = [
      ['2026-11-09', '07:59', false],
      ['2026-11-09', '08:00', true],
      ['2026-11-09', '18:59', true],
      ['2026-11-09', '19:00', false],
      ['2026-11-13', '18:59', true], // Friday
      ['2026-11-14', '08:59', false],
      ['2026-11-14', '09:00', true],
      ['2026-11-14', '12:59', true],
      ['2026-11-14', '13:00', false],
      ['2026-11-15', '12:00', false], // Sunday noon
    ];
    for (const [date, time, open] of cases) expect(inSendWindow(phx(date, time), p), `${date} ${time}`).toBe(open);
    // The window is the practice's, not the server's: 15:00 UTC is 08:00 in Phoenix.
    expect(inSendWindow(new Date('2026-11-09T15:00:00Z'), p)).toBe(true);
    expect(inSendWindow(new Date('2026-11-09T14:59:00Z'), p)).toBe(false);

    // Inside the window the next window is now; before it, the opening that day; after it, the next day's.
    expect(nextWindowStart(phx('2026-11-09', '10:15'), p)).toEqual(phx('2026-11-09', '10:15'));
    expect(nextWindowStart(phx('2026-11-09', '07:59'), p)).toEqual(phx('2026-11-09', '08:00'));
    expect(nextWindowStart(phx('2026-11-09', '19:00'), p)).toEqual(phx('2026-11-10', '08:00'));
    expect(nextWindowStart(phx('2026-11-13', '19:00'), p)).toEqual(phx('2026-11-14', '09:00'));
    expect(nextWindowStart(phx('2026-11-14', '13:00'), p)).toEqual(phx('2026-11-16', '08:00'));
    expect(nextWindowStart(phx('2026-11-15', '12:00'), p)).toEqual(phx('2026-11-16', '08:00'));
  });

  it('holidays are closed and the next window skips them', () => {
    // Thanksgiving (Thursday 26th), and a long weekend: Saturday 28th and Monday 30th.
    const p = profile(['2026-11-26', '2026-11-28', '2026-11-30']);
    expect(inSendWindow(phx('2026-11-26', '12:00'), p)).toBe(false);
    expect(inSendWindow(phx('2026-11-27', '12:00'), p)).toBe(true);
    expect(nextWindowStart(phx('2026-11-25', '19:00'), p)).toEqual(phx('2026-11-27', '08:00'));
    expect(nextWindowStart(phx('2026-11-26', '09:00'), p)).toEqual(phx('2026-11-27', '08:00'));
    expect(nextWindowStart(phx('2026-11-27', '19:30'), p)).toEqual(phx('2026-12-01', '08:00'));
    // The same days without the holidays.
    expect(inSendWindow(phx('2026-11-26', '12:00'), profile())).toBe(true);
    expect(nextWindowStart(phx('2026-11-27', '19:30'), profile())).toEqual(phx('2026-11-28', '09:00'));
  });
});
