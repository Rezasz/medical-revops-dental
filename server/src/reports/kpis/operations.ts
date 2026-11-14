// The operations KPIs (FD-80): the insurance and prior-auth checks, the waitlist, the visits in the mirror and the open
// chair time. The checks, the fills and the visits have no earlier function that counts them as these figures need, so
// they are counted here; open chair time reads FD-28's `openChairTime` over one availability call.

import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import { parseJson, type Db } from '../../db/core.js';
import { addDays, localParts, type LocalDate } from '../../lib/time.js';
import { addBusinessDays } from '../../practice/hours.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { openChairTime as chairTimeOn } from '../../scheduling/openTime.js';
import { getSchedulingRules } from '../../scheduling/rules.js';
import type { Range } from '../range.js';
import type { KpiDef } from './registry.js';
import { connectorFailure, medianValue, MIN_TURNAROUND_SAMPLE, noData, okValue, openDaysAfter, ratio, unavailable } from './values.js';

// The checks' own keys (exceptions/eligibility.ts and ahcccs.ts keep them private).
const ELIGIBILITY_KEY = 'eligibility';
const AHCCCS_KEY = 'prior_auth_ahcccs';
const OPEN_DAYS = 5;
/** `get_availability` answers at most 14 days, both ends counted. */
const AVAILABILITY_SPAN_DAYS = 13;

export const eligibilityAutomation: KpiDef = {
  key: 'eligibility_automation',
  group: 'operations',
  label: 'Insurance checked without a person',
  how: 'Insurance checks for visits in the range that came back verified with no item ever opened for a person, out of the checks that finished verified or failed. Self-pay visits are left out.',
  window: 'range',
  better: 'higher',
  noun: 'checks',
  source: 'Insurance checks',
  async compute(deps, r) {
    const row = deps.db
      .prepare(
        `SELECT COUNT(*) AS checked, COALESCE(SUM(state = 'verified' AND conversation_id IS NULL), 0) AS automatic
           FROM exception_checks WHERE check_key = ? AND state IN ('verified', 'failed') AND due_at >= ? AND due_at < ?`,
      )
      .get(ELIGIBILITY_KEY, r.start, r.end) as { checked: number; automatic: number };
    return ratio(row.automatic, row.checked);
  },
};

/** A stamp's practice day. */
const dayOf = (stamp: string): LocalDate => localParts(new Date(stamp), PRACTICE_TIME_ZONE).date;

export const priorAuthTurnaround: KpiDef = {
  key: 'prior_auth_turnaround',
  group: 'operations',
  label: 'Prior-auth turnaround',
  how: "The middle number of open days from sending an AHCCCS prior authorization to the payer's decision, for the decisions made in the range. At least 3 measured decisions are needed.",
  window: 'range',
  better: 'lower',
  noun: null,
  source: 'Prior authorizations',
  async compute(deps, r) {
    // A decision is an approval or a denial; a request for more information is not one, and the next submission clears its stamp.
    // The row's own `decided_at` says when; a row without one is placed by its last check.
    const rows = deps.db
      .prepare(
        `SELECT data FROM exception_checks
          WHERE check_key = ? AND state IN ('approved', 'denied')
            AND COALESCE(json_extract(data, '$.decided_at'), checked_at) >= ? AND COALESCE(json_extract(data, '$.decided_at'), checked_at) < ?`,
      )
      .pluck()
      .all(AHCCCS_KEY, r.start, r.end) as string[];
    if (rows.length === 0) return noData();
    const profile = getPracticeProfile(deps.db);
    const sample: number[] = [];
    for (const raw of rows) {
      const d = parseJson<{ submitted_at?: unknown; decided_at?: unknown }>(raw, {});
      // measured only with both stamps
      if (typeof d.submitted_at === 'string' && typeof d.decided_at === 'string') sample.push(openDaysAfter(dayOf(d.submitted_at), dayOf(d.decided_at), profile));
    }
    if (sample.length === 0) return unavailable('not_measured', 'Not measured yet');
    return medianValue(sample, 'business_days', { min: MIN_TURNAROUND_SAMPLE });
  },
};

export const fillRate: KpiDef = {
  key: 'fill_rate',
  group: 'operations',
  label: 'Cancellation fill rate',
  how: 'Cancelled visits whose time was filled from the waitlist, out of the cancelled visits whose offers closed in the range, filled or not. Offers of open time are left out.',
  window: 'range',
  better: 'higher',
  noun: 'openings',
  source: 'Waitlist',
  async compute(deps, r) {
    // `appointment_id` is set only for a cancelled visit; an open-time offer (FD-60) has none
    const row = deps.db
      .prepare(
        `SELECT COUNT(*) AS closed, COALESCE(SUM(state = 'filled'), 0) AS filled
           FROM waitlist_fills WHERE appointment_id IS NOT NULL AND state IN ('filled', 'unfilled') AND updated_at >= ? AND updated_at < ?`,
      )
      .get(r.start, r.end) as { closed: number; filled: number };
    return ratio(row.filled, row.closed);
  },
};

/** Closed visits dated in the range, up to yesterday: today's are still to be marked. */
function closedVisits(db: Db, r: Range, now: Date): { completed: number; no_show: number; cancelled: number } {
  const last = [r.to, addDays(localParts(now, PRACTICE_TIME_ZONE).date, -1)].reduce((a, b) => (a < b ? a : b));
  const counts = { completed: 0, no_show: 0, cancelled: 0 };
  const rows = db
    .prepare("SELECT status, COUNT(*) AS n FROM crm_appointments WHERE date >= ? AND date <= ? AND status IN ('completed', 'no_show', 'cancelled') GROUP BY status")
    .all(r.from, last) as { status: keyof typeof counts; n: number }[];
  for (const row of rows) counts[row.status] = row.n;
  return counts;
}

export const noShowRate: KpiDef = {
  key: 'no_show_rate',
  group: 'operations',
  label: 'No-show rate',
  how: 'Visits that were no-shows, out of the visits that were completed or no-shows, for the days in the range up to yesterday.',
  window: 'range',
  better: 'lower',
  noun: 'visits',
  source: 'Mock Dentrix',
  async compute(deps, r, now) {
    const c = closedVisits(deps.db, r, now);
    return ratio(c.no_show, c.completed + c.no_show);
  },
};

export const cancellationRate: KpiDef = {
  key: 'cancellation_rate',
  group: 'operations',
  label: 'Cancellation rate',
  how: 'Visits that were cancelled, out of all the completed, no-show and cancelled visits on the same days.',
  window: 'range',
  better: 'lower',
  noun: 'visits',
  source: 'Mock Dentrix',
  async compute(deps, r, now) {
    const c = closedVisits(deps.db, r, now);
    return ratio(c.cancelled, c.completed + c.no_show + c.cancelled);
  },
};

const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export const chairHours: KpiDef = {
  key: 'chair_hours',
  group: 'operations',
  label: 'Doctor vs hygiene hours',
  how: "The hours of completed visits for the days in the range up to yesterday, split by dentist and hygienist. The figure is the dentist's share of the two.",
  window: 'range',
  better: null,
  noun: null,
  source: 'Mock Dentrix',
  async compute(deps, r, now) {
    const last = [r.to, addDays(localParts(now, PRACTICE_TIME_ZONE).date, -1)].reduce((a, b) => (a < b ? a : b));
    const rows = deps.db
      .prepare(
        `SELECT p.kind AS kind, a.start AS start, a."end" AS finish FROM crm_appointments a JOIN crm_providers p ON p.id = a.provider_id
          WHERE a.status = 'completed' AND a.date >= ? AND a.date <= ?`,
      )
      .all(r.from, last) as { kind: string; start: string; finish: string }[];
    const hours = { dentist: 0, hygienist: 0 };
    for (const row of rows) {
      if (row.kind === 'dentist' || row.kind === 'hygienist') hours[row.kind] += (minutesOf(row.finish) - minutesOf(row.start)) / 60;
    }
    const total = hours.dentist + hours.hygienist;
    if (total <= 0) return noData();
    return okValue((hours.dentist / total) * 100, 'pct', {
      parts: [
        { label: 'Dentist', value: hours.dentist, unit: 'hours' },
        { label: 'Hygienist', value: hours.hygienist, unit: 'hours' },
      ],
    });
  },
};

export const openChairTime: KpiDef = {
  key: 'open_chair_time',
  group: 'operations',
  label: 'Open chair time',
  how: 'The free minutes in the schedule over the next 5 open days, as Dentrix reports them: inside opening hours, without lunch and without emergency time still held.',
  window: 'next_5_days',
  better: 'lower',
  noun: null,
  source: 'Mock Dentrix',
  async compute(deps, _r, now, signal) {
    const pms = deps.connectors.forRole('pms');
    if (!pms) return unavailable('no_connector', 'Connect Dentrix to see this');
    const profile = getPracticeProfile(deps.db);
    // One call for the whole stretch: tomorrow and the 13 days after it hold the next 5 open days of any usual week.
    const from = addDays(localParts(now, PRACTICE_TIME_ZONE).date, 1);
    const got = await pms.call('get_availability', { from, to: addDays(from, AVAILABILITY_SPAN_DAYS) }, signal);
    if (!got.ok) return got.code === 'timeout' ? connectorFailure('timed_out', "Dentrix didn't answer in time", got.code) : connectorFailure('failed', "Couldn't count this right now", got.code);
    const ctx = { rules: getSchedulingRules(deps.db, deps.log), profile, now };
    let minutes = 0;
    for (let k = 1; k <= OPEN_DAYS; k += 1) {
      const day = localParts(addBusinessDays(now, k, profile), PRACTICE_TIME_ZONE).date;
      for (const open of chairTimeOn(got.value.free, day, ctx)) minutes += open.minutes;
    }
    return okValue(minutes, 'minutes');
  },
};
