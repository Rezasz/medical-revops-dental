import { describe, expect, it } from 'vitest';
import type { BlockKind, FreeInterval } from '../integrations/contracts/pms.js';
import type { LocalDate } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { openChairTime } from './openTime.js';
import { DEFAULT_SCHEDULING_RULES } from './rules.js';

const DENTIST = 'prov_d1';
const HYGIENIST = 'prov_h1';
const TODAY: LocalDate = '2026-11-10'; // Tuesday
const TOMORROW: LocalDate = '2026-11-11';

type Row = readonly [provider: string, start: string, end: string, kind: BlockKind, hold: string | null];
const TEMPLATE: readonly Row[] = [
  [DENTIST, '08:00', '10:00', 'major_production', null],
  [DENTIST, '10:00', '11:00', 'restorative', null],
  [DENTIST, '11:00', '12:00', 'emergency_reserve', '13:00'],
  [DENTIST, '12:00', '13:00', 'lunch', null],
  [DENTIST, '13:00', '15:00', 'major_production', null],
  [DENTIST, '15:00', '16:00', 'emergency_reserve', '13:00'],
  [HYGIENIST, '07:30', '12:00', 'hygiene', null],
  [HYGIENIST, '12:00', '13:00', 'lunch', null],
  [HYGIENIST, '13:00', '16:30', 'hygiene', null],
];
const free = (date: LocalDate, rows: readonly Row[] = TEMPLATE): FreeInterval[] =>
  rows.map(([provider_id, start, end, block_kind, hold_until], i) => ({
    provider_id,
    operatory_id: provider_id === DENTIST ? 'op_1' : 'op_hyg',
    block_id: `blk_${date}_${i}`,
    block_kind,
    hold_until,
    date,
    start,
    end,
  }));

const at = (iso: string, profile = DEFAULT_PRACTICE_PROFILE) => ({ rules: DEFAULT_SCHEDULING_RULES, profile, now: new Date(iso) });
const minutes = (open: ReturnType<typeof openChairTime>) => Object.fromEntries(open.map((o) => [o.provider_id, o.minutes]));

describe('openChairTime', () => {
  it('counts free chair time per provider without lunch, past time or held reserve', () => {
    // 10:30 in Phoenix. Hygiene: 10:30-12:00 and 13:00-16:30 (90 + 210). Dentist: restorative 10:30-11:00 (30), the
    // 11:00 reserve is held until 13:00 and the 15:00 one too, lunch is no one's time, 13:00-15:00 is 120.
    const open = openChairTime(free(TODAY), TODAY, at('2026-11-10T17:30:00Z'));
    expect(minutes(open)).toEqual({ [DENTIST]: 150, [HYGIENIST]: 300 });
    const dentist = open.find((o) => o.provider_id === DENTIST)!;
    expect(dentist.intervals).toEqual([
      { start: '10:30', end: '11:00', block_kind: 'restorative' },
      { start: '13:00', end: '15:00', block_kind: 'major_production' },
    ]);
    // The minutes are the intervals' own: nothing counted twice or left out.
    for (const o of open) {
      const sum = o.intervals.reduce((n, i) => n + Number(i.end.slice(0, 2)) * 60 + Number(i.end.slice(3)) - Number(i.start.slice(0, 2)) * 60 - Number(i.start.slice(3)), 0);
      expect(o.minutes).toBe(sum);
    }
  });

  it('released reserve time counts, held reserve time on later days does not', () => {
    // 13:30: the morning reserve is past and the afternoon one is released since 13:00.
    const released = openChairTime(free(TODAY), TODAY, at('2026-11-10T20:30:00Z'));
    expect(minutes(released)[DENTIST]).toBe(90 + 60);
    expect(released.find((o) => o.provider_id === DENTIST)!.intervals).toContainEqual({ start: '15:00', end: '16:00', block_kind: 'emergency_reserve' });
    // Tomorrow, early: all the dentist's real time, no reserve.
    const later = openChairTime(free(TOMORROW), TOMORROW, at('2026-11-10T17:30:00Z'));
    expect(minutes(later)).toEqual({ [DENTIST]: 120 + 60 + 120, [HYGIENIST]: 270 + 210 });
    // Tomorrow's reserve stays held even when today's release time has passed: 13:30 today, none of it counts.
    const laterPast = openChairTime(free(TOMORROW), TOMORROW, at('2026-11-10T20:30:00Z'));
    expect(laterPast.find((o) => o.provider_id === DENTIST)!.intervals.map((i) => i.block_kind)).not.toContain('emergency_reserve');
    // A reserve with no release time is held.
    const noRelease = openChairTime(free(TODAY, [[DENTIST, '15:00', '16:00', 'emergency_reserve', null]]), TODAY, at('2026-11-10T20:30:00Z'));
    expect(noRelease).toEqual([]);
  });

  it('keeps to opening hours, closed days, holidays and past days', () => {
    const early = { ...DEFAULT_PRACTICE_PROFILE, hours: { ...DEFAULT_PRACTICE_PROFILE.hours, wed: { open: '09:00', close: '15:00' } } };
    const open = openChairTime(free(TOMORROW), TOMORROW, at('2026-11-10T17:30:00Z', early));
    // 09:00-10:00 + 10:00-11:00 + 13:00-15:00 for the dentist, 09:00-12:00 + 13:00-15:00 for the hygienist.
    expect(minutes(open)).toEqual({ [DENTIST]: 60 + 60 + 120, [HYGIENIST]: 180 + 120 });
    expect(openChairTime(free(TOMORROW), TOMORROW, at('2026-11-10T17:30:00Z', { ...DEFAULT_PRACTICE_PROFILE, holidays: [TOMORROW] }))).toEqual([]);
    expect(openChairTime(free('2026-11-14'), '2026-11-14', at('2026-11-10T17:30:00Z'))).toEqual([]); // a Saturday
    expect(openChairTime(free('2026-11-09'), '2026-11-09', at('2026-11-10T17:30:00Z'))).toEqual([]); // yesterday
    // Only the asked date counts, and a provider with nothing open is left out.
    expect(openChairTime([...free(TODAY), ...free(TOMORROW)], TOMORROW, at('2026-11-10T17:30:00Z')).length).toBe(2);
    expect(openChairTime(free(TODAY), TODAY, at('2026-11-10T23:30:00Z'))).toEqual([]); // 16:30, closed
  });

  it("starts today's time at the next step boundary at or after now, so a gap keeps one start as the minutes pass", () => {
    const hygiene: readonly Row[] = [[HYGIENIST, '10:00', '12:00', 'hygiene', null]];
    const firstStart = (iso: string) => openChairTime(free(TODAY, hygiene), TODAY, at(iso))[0]?.intervals[0]?.start;
    expect(firstStart('2026-11-10T17:37:00Z')).toBe('10:45'); // 10:37
    expect(firstStart('2026-11-10T17:45:00Z')).toBe('10:45'); // 10:45 exactly
    expect(firstStart('2026-11-10T17:46:00Z')).toBe('11:00'); // 10:46
    // The minutes follow the rounded start: 10:45 to 12:00.
    expect(openChairTime(free(TODAY, hygiene), TODAY, at('2026-11-10T17:37:00Z'))[0]?.minutes).toBe(75);
    // Another day starts at the free interval's own start.
    expect(openChairTime(free(TOMORROW, hygiene), TOMORROW, at('2026-11-10T17:37:00Z'))[0]?.intervals[0]?.start).toBe('10:00');
  });
});
