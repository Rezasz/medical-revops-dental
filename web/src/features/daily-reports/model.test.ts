import { describe, expect, it } from 'vitest';
import { BODY, failing, LIVE, REPORT, SOURCES } from './fixtures';
import { callFirstText, clockLabel, fillRows, huddleLines, huddleTiles, minutesLabel, nextLine, preparedLine, pulsing, untilLabel } from './model';

describe('minutes and clock times', () => {
  it('minutes as 2h 10m: under an hour in minutes, whole hours without minutes (never 130m)', () => {
    expect([0, 5, 45, 59, 60, 61, 130, 210, 600].map(minutesLabel)).toEqual(['0m', '5m', '45m', '59m', '1h', '1h 1m', '2h 10m', '3h 30m', '10h']);
    expect(minutesLabel(130)).not.toBe('130m');
  });

  it('clock times in the practice day: 7:30 AM, 1:00 PM, and "1 PM" on the hour for an until', () => {
    expect(['00:05', '07:30', '12:00', '13:00', '16:45'].map(clockLabel)).toEqual(['12:05 AM', '7:30 AM', '12:00 PM', '1:00 PM', '4:45 PM']);
    expect(['13:00', '13:30', '07:00'].map(untilLabel)).toEqual(['1 PM', '1:30 PM', '7 AM']);
  });
});

describe('huddle tiles and lines from a body', () => {
  it('three tiles from the totals and the balance count, each with the source it reads', () => {
    expect(huddleTiles(BODY, SOURCES)).toEqual([
      { id: 'unconfirmed', value: '2', label: 'Unconfirmed visits', failed: false },
      { id: 'insurance', value: '1', label: 'Insurance unverified', failed: false },
      { id: 'balances', value: '2', label: 'Open balances', failed: false },
    ]);
    // A failed source blanks its tiles only.
    expect(huddleTiles(BODY, failing('eligibility')).map((t) => [t.id, t.failed])).toEqual([['unconfirmed', false], ['insurance', true], ['balances', false]]);
    expect(huddleTiles(BODY, failing('mirror')).map((t) => [t.id, t.failed])).toEqual([['unconfirmed', true], ['insurance', false], ['balances', true]]);
  });

  it('the call-first words: a waitlist match, or the days overdue, and a missing name reads as a patient', () => {
    expect(callFirstText({ patient_id: 'p', name: 'Odalys Fenwick', why: 'waitlist', days_overdue: null })).toBe('Call first: Odalys Fenwick (waitlist)');
    expect(callFirstText({ patient_id: 'p', name: 'Odalys Fenwick', why: 'recall_overdue', days_overdue: 90 })).toBe('Call first: Odalys Fenwick (90 days overdue)');
    expect(callFirstText({ patient_id: 'p', name: 'Odalys Fenwick', why: 'recall_overdue', days_overdue: 1 })).toBe('Call first: Odalys Fenwick (1 day overdue)');
    expect(callFirstText({ patient_id: 'p', name: null, why: 'waitlist', days_overdue: null })).toBe('Call first: a patient (waitlist)');
    expect(callFirstText(null)).toBeNull();
  });

  it('the fill-the-open-time rows: a mono time, who, who to call and the minutes; the emergency row reads held until 1 PM', () => {
    const rows = fillRows(BODY);
    expect(rows.map((r) => [r.time, r.who, r.call, r.minutes, r.note])).toEqual([
      ['1:00 PM', 'Major production · Dr. Test', null, '2h', null],
      ['9:30 AM', 'Hygiene · Hyg Test', 'Call first: Wilhelmina Strand (waitlist)', '1h', null],
      ['11:00 AM', 'Emergency reserve · Dr. Test', null, '1h', 'Held until 1 PM'],
    ]);
    expect(rows[1]?.patient_id).toBe('p_w');
    // Released and booked read as they are; no reserve has no note.
    expect(fillRows({ ...BODY, emergency_block: { state: 'released', until: '13:00' } })[2]?.note).toBe('Released at 1 PM');
    expect(fillRows({ ...BODY, emergency_block: { state: 'booked', until: null } })[2]?.note).toBe('Booked');
  });

  it('fifteen lines, in order, each from the source that read it', () => {
    const lines = huddleLines(BODY, SOURCES);
    expect(lines.map((l) => [l.id, l.source])).toEqual([
      ['patients', 'mirror'],
      ['unconfirmed', 'mirror'],
      ['insurance', 'eligibility'],
      ['high_value', 'mirror'],
      ['balances', 'mirror'],
      ['alerts', 'mirror'],
      ['doctor_time', 'book'],
      ['hygiene', 'book'],
      ['emergency', 'book'],
      ['waitlist', 'waitlist'],
      ['fill', 'book'],
      ['treatment', 'mirror'],
      ['prior_auth', 'items'],
      ['referrals', 'items'],
      ['notes', 'notes'],
    ]);
    const by = Object.fromEntries(lines.map((l) => [l.id, l]));
    expect(by['doctor_time']?.text).toBe('2h 10m');
    expect(by['alerts']?.text).toBe('2 patients flagged in the app');
    expect(by['balances']?.text).toBe('2');
    expect(by['notes']?.text).toBe('2 yesterday · 3 in all');
    expect(by['emergency']?.text).toBe('Held until 1 PM');
    expect(by['unconfirmed']?.rows.map((r) => [r.time, r.text, r.patient_id])).toEqual([['7:30 AM', 'Zephyrine Quillfeather · Cleaning', 'p_1'], ['8:00 AM', 'A patient · Crown prep', 'p_2']]);
    expect(by['patients']?.rows.map((r) => r.text)).toEqual(['Dr. Test · 1', 'Hyg Test · 5']);
    expect(by['hygiene']?.rows[0]).toMatchObject({ time: '9:30 AM', text: 'Hyg Test · 1h · Call first: Wilhelmina Strand (waitlist)' });
  });

  it('empty lists read as None, a singular alert as one patient, and a count over the cap says how many more', () => {
    const empty = huddleLines({ ...BODY, patients_today: 0, unconfirmed: [], insurance_unverified: [], high_value: [], hygiene_openings: [], unscheduled_treatment: [], by_provider: [], medical_alerts: 0, balances: 0, prior_auth_outstanding: 0, incomplete_notes: { yesterday: 0, total: 0 }, waitlist_matches: 0, open_doctor_minutes: 0, emergency_block: { state: 'none', until: null }, fill_the_open_time: [], totals: { unconfirmed: 0, insurance_unverified: 0, high_value: 0, unscheduled_treatment: 0 } }, SOURCES);
    for (const l of empty) expect(l.rows.length === 0 && (l.text === null || l.text === 'None' || /^0|^No /.test(l.text)), l.id).toBe(true);
    expect(empty.find((l) => l.id === 'unconfirmed')?.text).toBe('None');
    expect(empty.find((l) => l.id === 'hygiene')?.text).toBe('None');
    expect(empty.find((l) => l.id === 'emergency')?.text).toBe('No emergency block today');
    expect(huddleLines({ ...BODY, medical_alerts: 1 }, SOURCES).find((l) => l.id === 'alerts')?.text).toBe('1 patient flagged in the app');
    const capped = huddleLines({ ...BODY, totals: { ...BODY.totals, unconfirmed: 28 } }, SOURCES).find((l) => l.id === 'unconfirmed');
    expect(capped?.more).toBe(26);
    expect(huddleLines(BODY, SOURCES).find((l) => l.id === 'unconfirmed')?.more).toBe(0);
  });

  it("a failed source reads \"Dentrix didn't answer\" on its Dentrix lines, and cannot be read on the others", () => {
    const lines = huddleLines(BODY, failing('book', 'waitlist', 'notes', 'mirror', 'items', 'eligibility'));
    const by = Object.fromEntries(lines.map((l) => [l.id, l]));
    for (const id of ['doctor_time', 'hygiene', 'emergency', 'fill', 'waitlist', 'notes']) expect(by[id]?.failed, id).toBe("Dentrix didn't answer");
    for (const id of ['patients', 'unconfirmed', 'insurance', 'high_value', 'balances', 'alerts', 'treatment', 'prior_auth', 'referrals']) expect(by[id]?.failed, id).toBe("Couldn't be read");
    expect(lines.every((l) => l.failed !== null)).toBe(true);
    expect(huddleLines(BODY, SOURCES).every((l) => l.failed === null)).toBe(true);
  });
});

describe('the prepared line and the next run', () => {
  it('"Prepared from Dentrix at 07:00 · routed to Front Office"; no team, no routing', () => {
    expect(preparedLine(REPORT)).toBe('Prepared from Dentrix at 7:00 AM · routed to Front Office');
    expect(preparedLine({ ...REPORT, team: null })).toBe('Prepared from Dentrix at 7:00 AM');
  });

  it('next in 2h 10m, now when it is due, and nothing when the workflow is off; it pulses in the last ten minutes only', () => {
    const at = (iso: string): Date => new Date(iso);
    expect(nextLine(LIVE.next_at, at('2026-11-11T11:50:00.000Z'))).toBe('Next in 2h 10m');
    expect(nextLine(LIVE.next_at, at('2026-11-11T14:00:00.000Z'))).toBe('Due now');
    expect(nextLine(LIVE.next_at, at('2026-11-11T14:00:40.000Z'))).toBe('Due now');
    expect(nextLine(null, at('2026-11-11T11:50:00.000Z'))).toBeNull();
    expect(nextLine(LIVE.next_at, at('2026-11-11T13:59:30.000Z'))).toBe('Next in 1m');
    expect(pulsing(LIVE.next_at, at('2026-11-11T13:49:59.000Z'))).toBe(false);
    expect(pulsing(LIVE.next_at, at('2026-11-11T13:50:00.000Z'))).toBe(true);
    expect(pulsing(LIVE.next_at, at('2026-11-11T14:00:00.000Z'))).toBe(false);
    expect(pulsing(null, at('2026-11-11T13:55:00.000Z'))).toBe(false);
  });
});
