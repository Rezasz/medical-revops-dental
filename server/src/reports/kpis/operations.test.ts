import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeDeps, type TestDeps } from '../../../test/helpers.js';
import type { ConnectorRegistry } from '../../connectors/registry.js';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import { recordInbound } from '../../conversations/core.js';
import type { FreeInterval } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { zonedInstant } from '../../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../../practice/profile.js';
import { makeRange, parseReportRange } from '../range.js';
import { cancellationRate, chairHours, eligibilityAutomation, fillRate, noShowRate, openChairTime, priorAuthTurnaround } from './operations.js';
import { codeOf } from './values.js';

// Friday 2026-11-13 12:00 in Phoenix; the default profile is Mon-Fri 07:30-16:30. Patients are invented.
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();
const NOW = phx('2026-11-13', '12:00');
const signal = new AbortController().signal;
const NO_DATA = { state: 'unavailable', reason: 'no_data', detail: 'Nothing to count in this range' };

let made: ReturnType<typeof makeDeps>;
let deps: TestDeps;
beforeEach(() => {
  setClockForTests(() => NOW.getTime());
  made = makeDeps();
  deps = made.deps;
});
afterEach(() => {
  made.tmp.cleanup();
  setClockForTests(null);
});

// ───────────── the insurance and prior-auth checks ─────────────

let ref = 0;
interface CheckRowIn {
  key: 'eligibility' | 'prior_auth_ahcccs';
  state: string;
  due_at?: string | null;
  checked_at?: string | null;
  conversation_id?: number | null;
  data?: Record<string, unknown>;
}
/** A row as FD-54 and FD-55 write it: the key, the state, the stamps and the data. */
function check(o: CheckRowIn): void {
  ref += 1;
  const stamp = '2026-11-01T00:00:00.000Z';
  deps.db
    .prepare(
      `INSERT INTO exception_checks (check_key, ref, patient_id, state, due_at, checked_at, conversation_id, data, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(o.key, `appt:kpi_${ref}`, `pt_${ref}`, o.state, o.due_at ?? null, o.checked_at ?? null, o.conversation_id ?? null, JSON.stringify(o.data ?? {}), stamp, stamp);
}
let phone = 0;
/** An item a person worked on: a conversation the check opened. */
function item(): number {
  phone += 1;
  return recordInbound(deps.db, { channel: 'sms', address: `+160255504${String(phone).padStart(2, '0')}`, body: 'hello there' }).conversation.id;
}

describe('operations KPIs', () => {
  it("eligibility automation leaves out self-pay and counts items as a person's work", async () => {
    const eligible = (state: string, date: string, time: string, conversation_id: number | null = null): void =>
      check({ key: 'eligibility', state, due_at: iso(date, time), conversation_id });
    // The range is 2026-11-07 to 2026-11-13. Four verified with no item opened: one at its first instant, three inside.
    eligible('verified', '2026-11-07', '00:00');
    eligible('verified', '2026-11-08', '09:00');
    eligible('verified', '2026-11-09', '09:00');
    eligible('verified', '2026-11-10', '09:00');
    // Verified after a person worked an item: not automatic, but checked
    eligible('verified', '2026-11-10', '10:00', item());
    // Failed: checked, and an item was raised
    eligible('failed', '2026-11-11', '09:00', item());
    eligible('failed', '2026-11-12', '09:00', item());
    // Left out: self-pay, a row still waiting, a visit before the range, one at the range's end, and another check's row
    eligible('self_pay', '2026-11-09', '11:00');
    eligible('self_pay', '2026-11-12', '11:00');
    eligible('pending', '2026-11-12', '12:00');
    eligible('verified', '2026-11-06', '23:59');
    eligible('verified', '2026-11-14', '00:00');
    check({ key: 'prior_auth_ahcccs', state: 'verified', due_at: iso('2026-11-09', '09:00') });

    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;
    const v = await eligibilityAutomation.compute(deps, r, NOW, signal);
    expect(v).toMatchObject({ state: 'ok', unit: 'pct', numerator: 4, denominator: 7, previous: null });
    expect(v.state === 'ok' && v.value).toBeCloseTo(57.1429, 3);

    // the week before holds three checked rows: the two added here and the visit at 23:59 on the 6th. Too few to say.
    check({ key: 'eligibility', state: 'verified', due_at: iso('2026-11-01', '09:00') });
    check({ key: 'eligibility', state: 'failed', due_at: iso('2026-11-02', '09:00'), conversation_id: item() });
    expect(await eligibilityAutomation.compute(deps, makeRange(r.prev_from, r.prev_to), NOW, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 3 so far' });
    expect(await eligibilityAutomation.compute(deps, makeRange('2026-09-01', '2026-09-07'), NOW, signal)).toEqual(NO_DATA);
  });

  it("turnaround in business days; under 3 is too_few; without A2's fields not_measured", async () => {
    const ahcccs = (state: string, o: { submitted?: string; decided?: string; checked?: string }): void =>
      check({ key: 'prior_auth_ahcccs', state, checked_at: o.checked ?? null, data: { ...(o.submitted ? { submitted_at: o.submitted } : {}), ...(o.decided ? { decided_at: o.decided } : {}) } });
    // Open days after the submission day, through the decision day (Mon-Fri, no holiday):
    ahcccs('approved', { submitted: iso('2026-10-26', '09:00'), decided: iso('2026-10-28', '15:00') }); // Mon to Wed: 2
    ahcccs('denied', { submitted: iso('2026-10-29', '16:00'), decided: iso('2026-11-03', '08:00') }); // Thu to Tue: Fri, Mon, Tue = 3
    ahcccs('approved', { submitted: iso('2026-11-02', '09:00'), decided: iso('2026-11-02', '17:00') }); // the same day: 0
    ahcccs('approved', { submitted: iso('2026-11-06', '15:00'), decided: iso('2026-11-09', '09:00') }); // Fri to Mon: 1
    ahcccs('approved', { submitted: iso('2026-11-09', '09:00'), decided: iso('2026-11-13', '09:00') }); // Mon to Fri: 4
    // Decided in range but not measurable: no decision stamp (its checked_at stands in), and no submission stamp
    ahcccs('approved', { submitted: iso('2026-11-04', '09:00'), checked: iso('2026-11-10', '09:00') });
    ahcccs('approved', { decided: iso('2026-11-12', '09:00') });
    // Not decided in range, or not a decision: before the range, after it, still with the payer, asking for more
    ahcccs('approved', { submitted: iso('2026-09-25', '09:00'), decided: iso('2026-10-01', '09:00') });
    ahcccs('approved', { submitted: iso('2026-11-12', '09:00'), decided: iso('2026-11-14', '00:00') });
    ahcccs('in_review', { submitted: iso('2026-11-05', '09:00') });
    ahcccs('more_info', { submitted: iso('2026-11-05', '09:00'), decided: iso('2026-11-06', '09:00') });
    check({ key: 'eligibility', state: 'approved', checked_at: iso('2026-11-10', '09:00'), data: { submitted_at: iso('2026-11-05', '09:00'), decided_at: iso('2026-11-10', '09:00') } });

    const r = makeRange('2026-10-15', '2026-11-13');
    // the five measured turnarounds are 2, 3, 0, 1 and 4: the median is 2
    expect(await priorAuthTurnaround.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 2, unit: 'business_days', numerator: null, denominator: null, previous: null });
    // a day the practice is closed is not an open day: Tuesday 27 Oct off makes the first one 1 day
    savePracticeProfile(deps.db, { ...DEFAULT_PRACTICE_PROFILE, holidays: ['2026-10-27'] });
    expect(await priorAuthTurnaround.compute(deps, r, NOW, signal)).toMatchObject({ state: 'ok', value: 1 });
    savePracticeProfile(deps.db, DEFAULT_PRACTICE_PROFILE);

    // under 3 measured: 2026-11-09 to 2026-11-13 holds two (1 and 4) beside the two it cannot measure
    expect(await priorAuthTurnaround.compute(deps, makeRange('2026-11-09', '2026-11-13'), NOW, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 2 so far' });
    // decided rows and none with both stamps
    expect(await priorAuthTurnaround.compute(deps, makeRange('2026-11-10', '2026-11-12'), NOW, signal)).toEqual({ state: 'unavailable', reason: 'not_measured', detail: 'Not measured yet' });
    // none decided at all
    expect(await priorAuthTurnaround.compute(deps, makeRange('2026-09-01', '2026-09-07'), NOW, signal)).toEqual(NO_DATA);
  });

  it('fill, no-show and cancellation rates', async () => {
    // Fills: a cancelled visit's fill has its appointment id; an open-time offer (FD-60) has none
    let n = 0;
    const fill = (state: string, date: string, time: string, appointment: string | null = `apt_kpi_${(n += 1)}`): void => {
      n += 1;
      const when = iso(date, time);
      deps.db
        .prepare(
          `INSERT INTO waitlist_fills (ref, appointment_id, date, start, end, provider_id, type, state, created_at, updated_at)
           VALUES (?, ?, '2026-11-20', '09:00', '10:00', 'prov_1', 'prophy', ?, ?, ?)`,
        )
        .run(`${appointment === null ? 'gap' : 'appt'}:kpi_${n}`, appointment, state, when, when);
    };
    // range 2026-11-07 to 2026-11-13: three filled and two unfilled cancelled visits
    fill('filled', '2026-11-07', '00:00');
    fill('filled', '2026-11-09', '10:00');
    fill('filled', '2026-11-12', '10:00');
    fill('unfilled', '2026-11-10', '10:00');
    fill('unfilled', '2026-11-13', '08:00');
    // left out: still offering, closed before the range or after it, and the open-time offers that were filled
    fill('offering', '2026-11-11', '10:00');
    fill('filled', '2026-11-06', '23:59');
    fill('unfilled', '2026-11-14', '00:00');
    for (const day of ['08', '09', '10', '11']) fill('filled', `2026-11-${day}`, '12:00', null);
    // the week before: these two, and the fill closed at 23:59 on the 6th, are three closed
    fill('filled', '2026-11-02', '10:00');
    fill('unfilled', '2026-11-03', '10:00');

    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;
    expect(await fillRate.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 60, unit: 'pct', numerator: 3, denominator: 5, previous: null });
    expect(await fillRate.compute(deps, makeRange(r.prev_from, r.prev_to), NOW, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 3 so far' });
    expect(await fillRate.compute(deps, makeRange('2026-09-01', '2026-09-07'), NOW, signal)).toEqual(NO_DATA);

    // Visits: the mirror's rows by date. Today (Friday the 13th) has not closed, so the range stops at yesterday.
    let v = 0;
    const visit = (status: string, date: string, start = '09:00', end = '10:00', provider = 'prov_d'): void => {
      v += 1;
      deps.db
        .prepare(
          `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, 'prophy', '[]', ?, 'staff', ?, ?)`,
        )
        .run(`apt_visit_${v}`, `pt_v${v}`, provider, date, start, end, status, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');
    };
    for (const date of ['2026-11-07', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-12']) visit('completed', date);
    visit('no_show', '2026-11-07');
    visit('no_show', '2026-11-12');
    visit('cancelled', '2026-11-09');
    visit('cancelled', '2026-11-10');
    // left out: still to come, the day before the range, today (no_show and completed), and a later day
    visit('scheduled', '2026-11-12');
    visit('no_show', '2026-11-06');
    visit('completed', '2026-11-06');
    visit('no_show', '2026-11-13');
    visit('completed', '2026-11-13');
    visit('cancelled', '2026-11-13');
    visit('no_show', '2026-11-14');
    // 6 completed and 2 no-shows: a quarter; 2 cancelled of 10 visits: a fifth
    expect(await noShowRate.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 25, unit: 'pct', numerator: 2, denominator: 8, previous: null });
    expect(await cancellationRate.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 20, unit: 'pct', numerator: 2, denominator: 10, previous: null });
    // today alone has nothing closed yet; a range with two visits is too few
    expect(await noShowRate.compute(deps, makeRange('2026-11-13', '2026-11-13'), NOW, signal)).toEqual(NO_DATA);
    expect(await cancellationRate.compute(deps, makeRange('2026-11-13', '2026-11-13'), NOW, signal)).toEqual(NO_DATA);
    expect(await noShowRate.compute(deps, makeRange('2026-11-06', '2026-11-06'), NOW, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 2 so far' });
    expect(await cancellationRate.compute(deps, makeRange('2026-11-06', '2026-11-06'), NOW, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 2 so far' });
  });

  it('chair hours by provider kind', async () => {
    const stamp = '2026-11-01T00:00:00.000Z';
    for (const [id, kind] of [['prov_d', 'dentist'], ['prov_h', 'hygienist']]) deps.db.prepare('INSERT INTO crm_providers (id, name, kind, synced_at) VALUES (?, ?, ?, ?)').run(id, `Invented ${id}`, kind, stamp);
    let v = 0;
    const visit = (provider: string, status: string, date: string, start: string, end: string): void => {
      v += 1;
      deps.db
        .prepare(
          `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, 'prophy', '[]', ?, 'staff', ?, ?)`,
        )
        .run(`apt_hours_${v}`, `pt_h${v}`, provider, date, start, end, status, stamp, stamp);
    };
    // the dentist's completed hours: 1.5 and 1
    visit('prov_d', 'completed', '2026-11-09', '08:00', '09:30');
    visit('prov_d', 'completed', '2026-11-12', '13:00', '14:00');
    // the hygienist's: three hours of one, and an hour and a half
    for (const date of ['2026-11-09', '2026-11-10', '2026-11-11']) visit('prov_h', 'completed', date, '08:00', '09:00');
    visit('prov_h', 'completed', '2026-11-12', '10:00', '11:30');
    // left out: not completed, today, the day before the range, a provider the mirror does not know
    visit('prov_d', 'no_show', '2026-11-10', '09:00', '13:00');
    visit('prov_d', 'cancelled', '2026-11-10', '09:00', '13:00');
    visit('prov_d', 'scheduled', '2026-11-12', '09:00', '13:00');
    visit('prov_d', 'completed', '2026-11-13', '09:00', '13:00');
    visit('prov_d', 'completed', '2026-11-06', '09:00', '13:00');
    visit('prov_x', 'completed', '2026-11-10', '09:00', '13:00');

    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;
    const v1 = await chairHours.compute(deps, r, NOW, signal);
    // 2.5 of 7 hours are the dentist's
    expect(v1).toMatchObject({
      state: 'ok',
      unit: 'pct',
      numerator: null,
      denominator: null,
      previous: null,
      parts: [
        { label: 'Dentist', value: 2.5, unit: 'hours' },
        { label: 'Hygienist', value: 4.5, unit: 'hours' },
      ],
    });
    expect(v1.state === 'ok' && v1.value).toBeCloseTo(35.7143, 3);
    // a range of one kind's hours only: the share is 100, a value and not a missing figure
    const dentistOnly = await chairHours.compute(deps, makeRange('2026-11-06', '2026-11-06'), NOW, signal);
    expect(dentistOnly).toMatchObject({ state: 'ok', value: 100, parts: [{ label: 'Dentist', value: 4, unit: 'hours' }, { label: 'Hygienist', value: 0, unit: 'hours' }] });
    // no completed hours at all is no data
    expect(await chairHours.compute(deps, makeRange('2026-09-01', '2026-09-07'), NOW, signal)).toEqual(NO_DATA);
  });

  it('open chair time sums the next 5 open days from one availability call', async () => {
    const free = (date: string, rows: readonly (readonly [provider: string, start: string, end: string, kind: FreeInterval['block_kind'], hold: string | null])[]): FreeInterval[] =>
      rows.map(([provider_id, start, end, block_kind, hold_until], i) => ({ provider_id, operatory_id: `op_${provider_id}`, block_id: `blk_${date}_${i}`, block_kind, hold_until, date, start, end }));
    const WEEK: FreeInterval[] = [
      ...free('2026-11-13', [['prov_d', '13:00', '15:00', 'major_production', null]]), // today: never counted
      ...free('2026-11-14', [['prov_h', '08:00', '12:00', 'hygiene', null]]), // a Saturday: closed
      // Monday: the dentist 120 + 60 + 120 (the reserve is held on a later day, lunch is nobody's), the hygienist 270 + 210
      ...free('2026-11-16', [
        ['prov_d', '08:00', '10:00', 'major_production', null],
        ['prov_d', '10:00', '11:00', 'restorative', null],
        ['prov_d', '11:00', '12:00', 'emergency_reserve', '13:00'],
        ['prov_d', '12:00', '13:00', 'lunch', null],
        ['prov_d', '13:00', '15:00', 'major_production', null],
        ['prov_h', '07:30', '12:00', 'hygiene', null],
        ['prov_h', '13:00', '16:30', 'hygiene', null],
      ]),
      ...free('2026-11-17', [['prov_h', '08:00', '16:00', 'hygiene', null]]), // Tuesday: 480
      ...free('2026-11-18', [['prov_d', '09:00', '11:00', 'restorative', null]]), // Wednesday: 120
      // Thursday: nothing free
      ...free('2026-11-20', [
        ['prov_d', '08:00', '09:00', 'restorative', null],
        ['prov_d', '15:00', '16:00', 'emergency_reserve', '13:00'],
      ]), // Friday: 60
      ...free('2026-11-23', [['prov_h', '08:00', '16:00', 'hygiene', null]]), // the sixth open day: not counted
    ];
    const calls: { tool: string; args: unknown; signal: AbortSignal | undefined }[] = [];
    const pms = {
      call: async (tool: string, args: unknown, sig?: AbortSignal) => {
        calls.push({ tool, args, signal: sig });
        return { ok: true as const, value: { free: WEEK } };
      },
    };
    const withPms = (client: unknown): TestDeps => makeDeps({ connectors: registryOf(client) }, made.tmp).deps;
    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;
    const ctrl = new AbortController();
    const v = await openChairTime.compute(withPms(pms), r, NOW, ctrl.signal);
    // Monday to Friday: 780 + 480 + 120 + 0 + 60 minutes, from one call over tomorrow and the 13 days after it
    expect(v).toEqual({ state: 'ok', value: 1440, unit: 'minutes', numerator: null, denominator: null, previous: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tool: 'get_availability', args: { from: '2026-11-14', to: '2026-11-27' } });
    // it is made under the KPI's own signal
    expect(calls[0]!.signal?.aborted).toBe(false);
    ctrl.abort();
    expect(calls[0]!.signal?.aborted).toBe(true);

    // Wednesday the 18th a holiday: the five open days are Monday, Tuesday, Thursday, Friday and the next Monday
    savePracticeProfile(deps.db, { ...DEFAULT_PRACTICE_PROFILE, holidays: ['2026-11-18'] });
    expect(await openChairTime.compute(withPms(pms), r, NOW, signal)).toMatchObject({ state: 'ok', value: 780 + 480 + 0 + 60 + 480 });
    expect(calls).toHaveLength(2);
    savePracticeProfile(deps.db, DEFAULT_PRACTICE_PROFILE);

    // open days with nothing free are 0 minutes, a value
    const empty = { call: async () => ({ ok: true as const, value: { free: [] } }) };
    expect(await openChairTime.compute(withPms(empty), r, NOW, signal)).toMatchObject({ state: 'ok', value: 0, unit: 'minutes' });

    // no Dentrix connected; a call that timed out; a call that failed: each says so, and the code is kept for the log
    expect(await openChairTime.compute(deps, r, NOW, signal)).toEqual({ state: 'unavailable', reason: 'no_connector', detail: 'Connect Dentrix to see this' });
    const timedOut = await openChairTime.compute(withPms({ call: async () => ({ ok: false, code: 'timeout' }) }), r, NOW, signal);
    expect(timedOut).toEqual({ state: 'unavailable', reason: 'timed_out', detail: "Dentrix didn't answer in time" });
    expect(codeOf(timedOut)).toBe('timeout');
    const failed = await openChairTime.compute(withPms({ call: async () => ({ ok: false, code: 'unavailable' }) }), r, NOW, signal);
    expect(failed).toEqual({ state: 'unavailable', reason: 'failed', detail: "Couldn't count this right now" });
    expect(codeOf(failed)).toBe('unavailable');
  });
});

/** A registry whose every role is this client, or none when it is null. */
function registryOf(client: unknown): ConnectorRegistry {
  return { forRole: (() => client) as unknown as ConnectorRegistry['forRole'], status: () => [], reload: () => {}, close: async () => {} };
}
