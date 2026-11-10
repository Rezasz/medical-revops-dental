import { describe, expect, it } from 'vitest';
import type { PracticeProfile, SchedulingRules, SlotRequest } from '../contracts.js';
import type { BlockKind, FreeInterval, Provider } from '../integrations/contracts/pms.js';
import type { LocalDate } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { DEFAULT_SCHEDULING_RULES } from './rules.js';
import { findSlots, isSlotAllowed, reserveReleased, type SlotContext } from './slots.js';

// Invented providers: the finder reads kinds and ids, never names.
const DENTIST = 'prov_d1';
const HYGIENIST = 'prov_h1';
const PROVIDERS: Provider[] = [
  { id: DENTIST, name: 'Dr. Vale', kind: 'dentist', title: 'DDS', color: '#000000' },
  { id: HYGIENIST, name: 'Sam Orrin', kind: 'hygienist', title: 'RDH', color: '#ffffff' },
];

// 2026-11-10T15:30Z is 08:30 on a Tuesday in Phoenix (UTC-7, no daylight saving).
const NOW = new Date('2026-11-10T15:30:00Z');
const TODAY: LocalDate = '2026-11-10';
const TOMORROW: LocalDate = '2026-11-11'; // Wednesday
const MONDAY: LocalDate = '2026-11-16';

type Row = readonly [provider: string, operatory: string, start: string, end: string, kind: BlockKind, hold: string | null];
// The day template of the Dentrix dataset (FD-8), written out here: the finder is tested on what Dentrix would report
// for a day with nothing booked.
const TEMPLATE: readonly Row[] = [
  [DENTIST, 'op_1', '08:00', '10:00', 'major_production', null],
  [DENTIST, 'op_1', '10:00', '11:00', 'restorative', null],
  [DENTIST, 'op_1', '11:00', '12:00', 'emergency_reserve', '13:00'],
  [DENTIST, 'op_1', '13:00', '15:00', 'major_production', null],
  [DENTIST, 'op_1', '15:00', '16:00', 'emergency_reserve', '13:00'],
  [HYGIENIST, 'op_hyg', '07:30', '12:00', 'hygiene', null],
  [HYGIENIST, 'op_hyg', '13:00', '16:30', 'hygiene', null],
];

function dayFree(date: LocalDate, rows: readonly Row[] = TEMPLATE): FreeInterval[] {
  return rows.map(([provider_id, operatory_id, start, end, block_kind, hold_until], i) => ({
    provider_id,
    operatory_id,
    block_id: `blk_${date}_${i + 1}`,
    block_kind,
    hold_until,
    date,
    start,
    end,
  }));
}
const days = (...dates: LocalDate[]): FreeInterval[] => dates.flatMap((d) => dayFree(d));

function ctx(over: Omit<Partial<SlotContext>, 'rules' | 'profile'> & { rules?: Partial<SchedulingRules>; profile?: Partial<PracticeProfile> } = {}): SlotContext {
  const { rules, profile, ...rest } = over;
  return {
    rules: { ...structuredClone(DEFAULT_SCHEDULING_RULES), ...rules },
    profile: { ...structuredClone(DEFAULT_PRACTICE_PROFILE), ...profile },
    providers: PROVIDERS,
    now: NOW,
    ...rest,
  };
}

const req = (over: Partial<SlotRequest> & Pick<SlotRequest, 'type'>): SlotRequest => ({ from: TOMORROW, to: TOMORROW, ...over });
const starts = (slots: { start: string }[]): string[] => slots.map((s) => s.start);
const hm = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

describe('the default rules the finder reads', () => {
  it('are the practice defaults, so these tests mean the real ones', () => {
    const byType = new Map(DEFAULT_SCHEDULING_RULES.types.map((r) => [r.type, r]));
    expect(byType.get('prophy')).toMatchObject({ minutes: 60, provider: { kind: 'hygienist' }, blocks: ['hygiene'], min_notice_minutes: 120 });
    expect(byType.get('emergency')).toMatchObject({ minutes: 30, provider: { kind: 'dentist' }, blocks: ['emergency_reserve'], min_notice_minutes: 30 });
  });
});

describe('findSlots', () => {
  it('offers at most three slots, earliest first, an hour apart on the same day', () => {
    const slots = findSlots(dayFree(TOMORROW), req({ type: 'prophy' }), ctx());
    expect(slots).toHaveLength(3);
    expect(starts(slots)).toEqual(['07:30', '08:30', '09:30']);
    expect(slots.map((s) => s.end)).toEqual(['08:30', '09:30', '10:30']);
    expect(new Set(slots.map((s) => s.provider_id))).toEqual(new Set([HYGIENIST]));
    // The candidates at every quarter hour are there, but within an hour of one already offered they are skipped.
    const more = findSlots(dayFree(TOMORROW), req({ type: 'prophy' }), ctx({ rules: { max_offers: 5 } }));
    expect(starts(more)).toEqual(['07:30', '08:30', '09:30', '10:30', '13:00']);
    // The knobs are the practice's: no spread, two offers.
    const quarter = findSlots(dayFree(TOMORROW), req({ type: 'prophy' }), ctx({ rules: { max_offers: 2, spread_minutes: 0 } }));
    expect(starts(quarter)).toEqual(['07:30', '07:45']);
  });

  it('a type is offered only in its blocks and with its provider', () => {
    const week = days('2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20');
    const wide = { max_offers: 500, spread_minutes: 0 };
    const q = (type: SlotRequest['type'], over: Partial<SlotRequest> = {}) => findSlots(week, req({ type, from: MONDAY, to: '2026-11-20', ...over }), ctx({ rules: wide }));

    const prophy = q('prophy');
    expect(prophy.length).toBeGreaterThan(20);
    for (const s of prophy) expect([s.block_kind, s.provider_id]).toEqual(['hygiene', HYGIENIST]);

    const root = q('root_canal');
    expect(root.length).toBeGreaterThan(10);
    for (const s of root) expect([s.block_kind, s.provider_id]).toEqual(['major_production', DENTIST]);

    // Restorative types: restorative blocks, plus the reserve only once released (not on a future day).
    for (const s of q('filling')) expect([s.block_kind, s.provider_id]).toEqual(['restorative', DENTIST]);

    // A provider filter narrows; one the type does not use gives nothing.
    expect(q('prophy', { provider_id: DENTIST })).toEqual([]);
    expect(q('prophy', { provider_id: 'prov_nobody' })).toEqual([]);
    expect(q('prophy', { provider_id: HYGIENIST }).length).toBe(prophy.length);

    // A rule can name one provider by id instead of a role.
    const byId = ctx({
      rules: { ...wide, types: DEFAULT_SCHEDULING_RULES.types.map((r) => (r.type === 'filling' ? { ...r, provider: { id: DENTIST } } : r)) },
    });
    expect(findSlots(week, req({ type: 'filling', from: MONDAY, to: '2026-11-20' }), byId).length).toBeGreaterThan(0);
    const wrongId = ctx({
      rules: { ...wide, types: DEFAULT_SCHEDULING_RULES.types.map((r) => (r.type === 'filling' ? { ...r, provider: { id: 'prov_nobody' } } : r)) },
    });
    expect(findSlots(week, req({ type: 'filling', from: MONDAY, to: '2026-11-20' }), wrongId)).toEqual([]);

    // Free time whose provider is not in the provider list is no one's.
    expect(findSlots(dayFree(TOMORROW), req({ type: 'prophy' }), ctx({ providers: [PROVIDERS[0]!] }))).toEqual([]);
  });

  it("a slot fits the type's length inside one free interval", () => {
    const hyg = (start: string, end: string, id: number): FreeInterval => ({
      provider_id: HYGIENIST,
      operatory_id: 'op_hyg',
      block_id: `blk_${id}`,
      block_kind: 'hygiene',
      hold_until: null,
      date: TOMORROW,
      start,
      end,
    });
    const find = (free: FreeInterval[]) => findSlots(free, req({ type: 'prophy' }), ctx());
    // 45 minutes is short for a 60-minute cleaning; exactly 60 fits.
    expect(find([hyg('10:00', '10:45', 1)])).toEqual([]);
    expect(find([hyg('10:00', '11:00', 1)])).toMatchObject([{ start: '10:00', end: '11:00', block_id: 'blk_1', operatory_id: 'op_hyg' }]);
    // Two touching intervals are two pieces of free time, not one hour.
    expect(find([hyg('10:00', '10:30', 1), hyg('10:30', '11:00', 2)])).toEqual([]);
    // A start is on a quarter hour: 10:05 begins at 10:15, which needs the interval to run to 11:15.
    expect(find([hyg('10:05', '11:10', 1)])).toEqual([]);
    expect(find([hyg('10:05', '11:15', 1)])).toMatchObject([{ start: '10:15', end: '11:15' }]);
    // Every offered slot lies wholly inside the free interval it came from.
    const free = dayFree(TOMORROW);
    for (const s of findSlots(free, req({ type: 'prophy' }), ctx({ rules: { max_offers: 50, spread_minutes: 0 } }))) {
      const from = free.find((f) => f.block_id === s.block_id)!;
      expect(hm(s.start)).toBeGreaterThanOrEqual(hm(from.start));
      expect(hm(s.end)).toBeLessThanOrEqual(hm(from.end));
      expect(hm(s.end) - hm(s.start)).toBe(60);
      expect(hm(s.start) % 15).toBe(0);
    }
  });

  it('held reserve time is kept for emergencies until its release', () => {
    const reserveOnly: Row[] = TEMPLATE.filter((r) => r[4] === 'emergency_reserve');
    const free = [...dayFree(TODAY, reserveOnly), ...dayFree(TOMORROW, reserveOnly)];
    const filling = (nowIso: string) => findSlots(free, req({ type: 'filling', from: TODAY, to: TOMORROW }), ctx({ now: new Date(nowIso), rules: { max_offers: 10 } }));
    // 12:30 in Phoenix: the 15:00 reserve is held until 13:00, so a filling does not get it.
    expect(filling('2026-11-10T19:30:00Z')).toEqual([]);
    // 13:00: released, with the two hours of notice a filling needs: 15:00 is the first start it may have. Tomorrow's
    // reserve is never offered to it.
    const released = filling('2026-11-10T20:00:00Z');
    expect(released.map((s) => [s.date, s.start, s.block_kind])).toEqual([[TODAY, '15:00', 'emergency_reserve']]);
    // An emergency uses it at 12:30, held or not.
    const emergency = findSlots(free, req({ type: 'emergency', from: TODAY, to: TODAY }), ctx({ now: new Date('2026-11-10T19:30:00Z') }));
    expect(emergency.map((s) => [s.date, s.start])).toEqual([[TODAY, '15:00']]);
    // A reserve with no release time is never let go.
    const noRelease = dayFree(TODAY, [[DENTIST, 'op_1', '15:00', '16:00', 'emergency_reserve', null]]);
    expect(findSlots(noRelease, req({ type: 'filling', from: TODAY, to: TODAY }), ctx({ now: new Date('2026-11-10T20:00:00Z') }))).toEqual([]);
  });

  it('emergencies use today\'s reserve, then other doctor time today, then the next open day', () => {
    const today = dayFree(TODAY);
    const both = [...today, ...dayFree(TOMORROW)];
    const emergency = (free: FreeInterval[], over: Partial<SlotRequest> = {}, c: SlotContext = ctx()) =>
      findSlots(free, req({ type: 'emergency', from: TODAY, to: '2026-11-13', ...over }), c);

    // Today: both reserve blocks first, then other doctor time; never tomorrow while today has room.
    const first = emergency(both);
    expect(first.map((s) => [s.date, s.start, s.block_kind])).toEqual([
      [TODAY, '11:00', 'emergency_reserve'],
      [TODAY, '15:00', 'emergency_reserve'],
      [TODAY, '09:00', 'major_production'],
    ]);
    expect(first.every((s) => s.provider_id === DENTIST)).toBe(true);

    // Nothing left today: the next open day, its reserve first, then its other doctor time.
    const tomorrowOnly = emergency(dayFree(TOMORROW));
    expect(tomorrowOnly.map((s) => [s.date, s.start, s.block_kind])).toEqual([
      [TOMORROW, '11:00', 'emergency_reserve'],
      [TOMORROW, '15:00', 'emergency_reserve'],
      [TOMORROW, '08:00', 'major_production'],
    ]);

    // Today has one reserve slot left: it comes first, then the next day fills the rest.
    const lateToday = dayFree(TODAY, [[DENTIST, 'op_1', '15:00', '15:30', 'emergency_reserve', '13:00']]);
    const mixed = emergency([...lateToday, ...dayFree(TOMORROW)]);
    expect(mixed.map((s) => [s.date, s.start])).toEqual([
      [TODAY, '15:00'],
      [TOMORROW, '11:00'],
      [TOMORROW, '15:00'],
    ]);

    // Only today and the next open day: Friday evening's next open day is Monday, so Tuesday is never searched.
    const friday = ctx({ now: new Date('2026-11-14T00:00:00Z') }); // Friday 17:00 in Phoenix, after closing
    const monday = dayFree(MONDAY, [[DENTIST, 'op_1', '11:00', '12:00', 'emergency_reserve', '13:00']]);
    const slots = findSlots([...monday, ...dayFree('2026-11-17')], req({ type: 'emergency', from: '2026-11-13', to: '2026-11-18' }), friday);
    expect(slots.map((s) => [s.date, s.start])).toEqual([[MONDAY, '11:00']]);

    // On a Saturday today is closed: nothing is offered for it and Monday is the next open day.
    const saturday = ctx({ now: new Date('2026-11-14T17:00:00Z') }); // Saturday 10:00
    const weekend = findSlots([...dayFree('2026-11-14'), ...dayFree(MONDAY)], req({ type: 'emergency', from: '2026-11-14', to: '2026-11-18' }), saturday);
    expect(weekend.length).toBeGreaterThan(0);
    expect(weekend.every((s) => s.date === MONDAY)).toBe(true);

    // Nothing at all: no offer (the caller waitlists with emergency priority).
    expect(emergency([])).toEqual([]);
    expect(emergency(dayFree('2026-11-20'))).toEqual([]);
  });

  it('production blocks are kept for production types', () => {
    const dentistDay = dayFree(TOMORROW);
    // crown_seat is not a production type: a later restorative slot ranks ahead of an earlier major_production one.
    const seat = findSlots(dentistDay, req({ type: 'crown_seat' }), ctx());
    expect(seat.map((s) => [s.start, s.block_kind])).toEqual([
      ['10:00', 'restorative'],
      ['08:00', 'major_production'],
      ['09:00', 'major_production'],
    ]);
    // crown_prep is: no such preference, the earliest wins.
    const prep = findSlots(dentistDay, req({ type: 'crown_prep' }), ctx());
    expect(prep.map((s) => [s.start, s.block_kind])).toEqual([
      ['08:00', 'major_production'],
      ['13:00', 'major_production'],
    ]);
  });

  it('preferences rank, never filter', () => {
    const week = days('2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20');
    const base = { type: 'prophy', from: MONDAY, to: '2026-11-20' } as const;
    const plain = findSlots(week, req(base), ctx());
    expect(plain.map((s) => [s.date, s.start])).toEqual([[MONDAY, '07:30'], [MONDAY, '08:30'], [MONDAY, '09:30']]);
    // Nothing stated, nothing matched.
    expect(plain.every((s) => s.matches_preference === false)).toBe(true);

    const tuesdayAfternoon = findSlots(week, req({ ...base, prefer: { days: ['tue'], from: '12:00', to: '17:00' } }), ctx());
    expect(tuesdayAfternoon.map((s) => [s.date, s.start, s.matches_preference])).toEqual([
      ['2026-11-17', '13:00', true],
      ['2026-11-17', '14:00', true],
      ['2026-11-17', '15:00', true],
    ]);

    // With a preference nothing matches, the earliest are still offered, marked as not matching.
    const none = findSlots(week, req({ ...base, prefer: { days: ['sat'] } }), ctx());
    expect(none.map((s) => [s.date, s.start, s.matches_preference])).toEqual([
      [MONDAY, '07:30', false],
      [MONDAY, '08:30', false],
      [MONDAY, '09:30', false],
    ]);

    // Every stated part must hold: Tuesday mornings do not match "Tuesday afternoons".
    const partial = findSlots(week, req({ ...base, prefer: { days: ['tue'], from: '12:00' }, }), ctx({ rules: { max_offers: 4 } }));
    expect(partial.filter((s) => s.matches_preference).every((s) => s.date === '2026-11-17' && s.start >= '12:00')).toBe(true);
    expect(partial[0]?.matches_preference).toBe(true);
    // A slot must end by the preferred "to" as well as start after "from".
    const early = findSlots(week, req({ ...base, to: MONDAY, prefer: { to: '14:00' } }), ctx({ rules: { max_offers: 50, spread_minutes: 0 } }));
    const matched = early.filter((x) => x.matches_preference).map((x) => x.start);
    expect(matched).toContain('13:00');
    expect(matched).not.toContain('13:15');
    expect(early.find((x) => x.start === '13:15')?.matches_preference).toBe(false);
    // Matches come first, so the unmatched 13:15 ranks after every morning slot.
    expect(starts(early).indexOf('13:15')).toBeGreaterThan(starts(early).indexOf('11:00'));
  });

  it('opening hours, holidays and notice are respected', () => {
    // A holiday offers nothing.
    expect(findSlots(dayFree(TOMORROW), req({ type: 'prophy' }), ctx({ profile: { holidays: [TOMORROW] } }))).toEqual([]);
    // Free time outside the opening hours is not offered: Wednesday opens 09:00 and closes 12:00.
    const short = ctx({ profile: { hours: { ...DEFAULT_PRACTICE_PROFILE.hours, wed: { open: '09:00', close: '12:00' } } }, rules: { max_offers: 20, spread_minutes: 0 } });
    const inHours = findSlots(dayFree(TOMORROW), req({ type: 'prophy' }), short);
    expect(starts(inHours)[0]).toBe('09:00');
    expect(inHours.every((s) => s.start >= '09:00' && s.end <= '12:00')).toBe(true);
    // A closed weekday offers nothing even when Dentrix reports free time on it.
    expect(findSlots(dayFree('2026-11-14'), req({ type: 'prophy', from: '2026-11-14', to: '2026-11-14' }), ctx())).toEqual([]);

    // Notice: at 08:30 a cleaning needs two hours, so nothing starts before 10:30 today.
    const today = findSlots(dayFree(TODAY), req({ type: 'prophy', from: TODAY, to: TODAY }), ctx({ rules: { max_offers: 20, spread_minutes: 0 } }));
    expect(starts(today)[0]).toBe('10:30');
    // A cleaning 60 minutes from now is not offered; an emergency 30 minutes from now is.
    const nine30: FreeInterval[] = [
      { provider_id: HYGIENIST, operatory_id: 'op_hyg', block_id: 'blk_a', block_kind: 'hygiene', hold_until: null, date: TODAY, start: '09:30', end: '10:30' },
    ];
    expect(findSlots(nine30, req({ type: 'prophy', from: TODAY, to: TODAY }), ctx())).toEqual([]);
    const nine: FreeInterval[] = [
      { provider_id: DENTIST, operatory_id: 'op_1', block_id: 'blk_b', block_kind: 'emergency_reserve', hold_until: '13:00', date: TODAY, start: '09:00', end: '09:30' },
      { provider_id: DENTIST, operatory_id: 'op_1', block_id: 'blk_c', block_kind: 'emergency_reserve', hold_until: '13:00', date: TODAY, start: '08:45', end: '09:15' },
    ];
    expect(findSlots(nine, req({ type: 'emergency', from: TODAY, to: TODAY }), ctx()).map((s) => s.start)).toEqual(['09:00']);
  });

  it('declined times are not offered again', () => {
    const first = findSlots(dayFree(TOMORROW), req({ type: 'prophy' }), ctx());
    expect(starts(first)).toEqual(['07:30', '08:30', '09:30']);
    const again = findSlots(dayFree(TOMORROW), req({ type: 'prophy', exclude: [{ date: TOMORROW, start: '07:30' }] }), ctx());
    expect(starts(again)).not.toContain('07:30');
    expect(starts(again)).toEqual(['07:45', '08:45', '09:45']);
    // A time on another day is not excluded by it.
    const otherDay = findSlots(dayFree(TOMORROW), req({ type: 'prophy', exclude: [{ date: TODAY, start: '07:30' }] }), ctx());
    expect(starts(otherDay)).toEqual(['07:30', '08:30', '09:30']);
  });

  it('answers nothing for an empty or backwards range and does not change its input', () => {
    const free = dayFree(TOMORROW);
    const copy = structuredClone(free);
    expect(findSlots(free, req({ type: 'prophy', from: '2026-11-12', to: TOMORROW }), ctx())).toEqual([]);
    expect(findSlots([], req({ type: 'prophy' }), ctx())).toEqual([]);
    findSlots(free, req({ type: 'prophy' }), ctx());
    expect(free).toEqual(copy);
  });
});

describe('reserveReleased', () => {
  const held = { date: TODAY, hold_until: '13:00' };

  it('is held until its release time on its own date, and let go from then on', () => {
    // 12:59:59 and 13:00:00 in Phoenix (UTC-7).
    expect(reserveReleased(held, new Date('2026-11-10T19:59:59Z'))).toBe(false);
    expect(reserveReleased(held, new Date('2026-11-10T20:00:00Z'))).toBe(true);
    expect(reserveReleased(held, new Date('2026-11-10T22:00:00Z'))).toBe(true);
  });

  it('is never released for another date, even past the release time', () => {
    const late = new Date('2026-11-10T22:00:00Z'); // 15:00 on the 10th
    expect(reserveReleased({ date: TOMORROW, hold_until: '13:00' }, late)).toBe(false);
    expect(reserveReleased({ date: '2026-11-09', hold_until: '13:00' }, late)).toBe(false);
    // Read on the practice's wall clock: 23:00 on the 10th is already the 11th in UTC.
    expect(reserveReleased({ date: TOMORROW, hold_until: '13:00' }, new Date('2026-11-11T06:00:00Z'))).toBe(false);
    expect(reserveReleased(held, new Date('2026-11-11T06:00:00Z'))).toBe(true);
  });

  it('is never released without a release time', () => {
    expect(reserveReleased({ date: TODAY, hold_until: null }, new Date('2026-11-10T22:00:00Z'))).toBe(false);
  });
});

describe('isSlotAllowed', () => {
  it('isSlotAllowed accepts what findSlots could offer and refuses the rest', () => {
    const free = dayFree(TOMORROW);
    const wide = ctx({ rules: { max_offers: 200, spread_minutes: 0 } });
    const types = ['prophy', 'crown_prep', 'crown_seat', 'filling', 'consult', 'emergency'] as const;
    // Every candidate findSlots knows of, with rank, spread and max_offers out of the way, is allowed; and so is every
    // offer under the real rules (which skips some of them for spread).
    let checked = 0;
    for (const type of types) {
      for (const s of [...findSlots(free, req({ type }), wide), ...findSlots(free, req({ type }), ctx())]) {
        expect(isSlotAllowed(free, s, type, ctx()), `${type} ${s.start}`).toBe(true);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(40);
    // 07:45 is never offered under the real rules (within an hour of 07:30) but findSlots could offer it.
    expect(starts(findSlots(free, req({ type: 'prophy' }), ctx()))).not.toContain('07:45');
    const hyg = { date: TOMORROW, provider_id: HYGIENIST, operatory_id: 'op_hyg', block_id: `blk_${TOMORROW}_6` };
    expect(isSlotAllowed(free, { ...hyg, start: '07:45', end: '08:45' }, 'prophy', ctx())).toBe(true);

    const prep = { date: TOMORROW, provider_id: DENTIST, operatory_id: 'op_1', block_id: `blk_${TOMORROW}_1`, start: '08:00', end: '09:30' };
    expect(isSlotAllowed(free, prep, 'crown_prep', ctx())).toBe(true);
    const refused: Record<string, boolean> = {
      // the rules: a block the type may not use, another provider kind, its length, the step
      'prophy in a production block': isSlotAllowed(free, { ...prep, start: '08:00', end: '09:00' }, 'prophy', ctx()),
      'crown prep in a hygiene block': isSlotAllowed(free, { ...hyg, start: '07:30', end: '09:00' }, 'crown_prep', ctx()),
      'too short for the type': isSlotAllowed(free, { ...prep, end: '09:00' }, 'crown_prep', ctx()),
      'too long for the type': isSlotAllowed(free, { ...hyg, start: '07:30', end: '09:00' }, 'prophy', ctx()),
      'off the step': isSlotAllowed(free, { ...hyg, start: '07:40', end: '08:40' }, 'prophy', ctx()),
      // Dentrix: time it does not report free, or free time that is not that block, room or day
      'not free': isSlotAllowed(free.filter((f) => f.block_id !== hyg.block_id), { ...hyg, start: '07:30', end: '08:30' }, 'prophy', ctx()),
      'past the free interval': isSlotAllowed(free, { ...hyg, start: '11:30', end: '12:30' }, 'prophy', ctx()),
      'another block id': isSlotAllowed(free, { ...hyg, block_id: `blk_${TOMORROW}_7`, start: '07:30', end: '08:30' }, 'prophy', ctx()),
      'another room': isSlotAllowed(free, { ...hyg, operatory_id: 'op_2', start: '07:30', end: '08:30' }, 'prophy', ctx()),
      'another provider': isSlotAllowed(free, { ...hyg, provider_id: DENTIST, start: '07:30', end: '08:30' }, 'prophy', ctx()),
      'another day': isSlotAllowed(free, { ...hyg, date: '2026-11-12', start: '07:30', end: '08:30' }, 'prophy', ctx()),
      lunch: isSlotAllowed(dayFree(TOMORROW, [[DENTIST, 'op_1', '12:00', '13:00', 'lunch', null]]), { ...prep, block_id: `blk_${TOMORROW}_1`, start: '12:00', end: '12:30' }, 'consult', ctx()),
      // the clock: notice, a held reserve, a holiday, a closed day
      'inside the notice': isSlotAllowed(dayFree(TODAY), { ...hyg, date: TODAY, block_id: `blk_${TODAY}_6`, start: '09:30', end: '10:30' }, 'prophy', ctx()),
      'held reserve': isSlotAllowed(free, { ...prep, block_id: `blk_${TOMORROW}_3`, start: '11:00', end: '12:00' }, 'filling', ctx()),
      holiday: isSlotAllowed(free, { ...hyg, start: '07:30', end: '08:30' }, 'prophy', ctx({ profile: { holidays: [TOMORROW] } })),
      'closed day': isSlotAllowed(dayFree('2026-11-14'), { ...hyg, date: '2026-11-14', block_id: 'blk_2026-11-14_6', start: '07:30', end: '08:30' }, 'prophy', ctx()),
      'an emergency a day too far': isSlotAllowed(dayFree('2026-11-12'), { ...prep, date: '2026-11-12', block_id: 'blk_2026-11-12_3', start: '11:00', end: '11:30' }, 'emergency', ctx()),
    };
    expect(refused).toEqual(Object.fromEntries(Object.keys(refused).map((k) => [k, false])));
    // The same reserve is an emergency's to take.
    expect(isSlotAllowed(free, { ...prep, block_id: `blk_${TOMORROW}_3`, start: '11:00', end: '11:30' }, 'emergency', ctx())).toBe(true);
  });
});
