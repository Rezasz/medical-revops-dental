import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addCrmPatient, makeDeps, testCadence, type TestDeps } from '../../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type ConversationActor } from '../../contracts.js';
import { addEvent, recordInbound } from '../../conversations/core.js';
import { saveRun } from '../../dailyReports/store.js';
import { setClockForTests } from '../../lib/clock.js';
import { addDays, zonedInstant } from '../../lib/time.js';
import { archiveWorkflow, insertWorkflow } from '../../workflows/store.js';
import { makeRange, parseReportRange } from '../range.js';
import { emergencyConversion, newPatientConversion, recallConversion, recallPopulation, treatmentConversion, unscheduledTreatment } from './patients.js';

// Friday 2026-11-13 12:00 in Phoenix. Patients are invented: +1 602 555 02xx.
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();
const at = (date: string, time: string): void => setClockForTests(() => phx(date, time).getTime());
const NOW = phx('2026-11-13', '12:00');
const ASSISTANT: ConversationActor = { kind: 'assistant' };
const signal = new AbortController().signal;

let made: ReturnType<typeof makeDeps>;
let deps: TestDeps;
beforeEach(() => {
  made = makeDeps();
  deps = made.deps;
});
afterEach(() => {
  made.tmp.cleanup();
  setClockForTests(null);
});

let phone = 0;
/** A patient's first message at a time, on a thread of its own. */
function start(date: string, time: string): number {
  at(date, time);
  phone += 1;
  return recordInbound(deps.db, { channel: 'sms', address: `+160255502${String(phone).padStart(2, '0')}`, body: 'hello there' }).conversation.id;
}
/** The assistant names a scenario for the conversation's turn at a time. */
function turn(conversation: number, scenario: string, date: string, time: string): void {
  const when = iso(date, time);
  deps.db
    .prepare("INSERT INTO assistant_turns (conversation_id, started_at, finished_at, outcome, scenario_key, trace) VALUES (?, ?, ?, 'replied', ?, '[]')")
    .run(conversation, when, when, scenario);
}
function booked(conversation: number, date: string, time: string, rescheduled = false): void {
  at(date, time);
  addEvent(deps.db, conversation, 'visit_booked', { appointment_id: `apt_${conversation}_${date}`, rescheduled, via: 'sms' }, ASSISTANT);
}
function handoff(conversation: number, via: string, date: string, time: string): void {
  at(date, time);
  addEvent(deps.db, conversation, 'handoff', { team: 'front_office', via }, ASSISTANT);
}

describe('patient KPIs', () => {
  it('new-patient and emergency conversion count bookings within 14 and 2 days', async () => {
    // new patients: the first scenario the assistant named is the intake
    const n1 = start('2026-10-20', '09:00');
    turn(n1, 'new_patient_intake', '2026-10-20', '09:01');
    booked(n1, '2026-10-23', '10:00'); // 3 days: counts
    const n2 = start('2026-10-21', '09:00');
    turn(n2, 'new_patient_intake', '2026-10-21', '09:01');
    booked(n2, '2026-11-04', '08:59'); // a minute short of 14 days: counts
    const n3 = start('2026-10-22', '09:00');
    turn(n3, 'new_patient_intake', '2026-10-22', '09:01');
    booked(n3, '2026-11-05', '09:00'); // exactly 14 days: not within
    const n4 = start('2026-10-23', '09:00');
    turn(n4, 'new_patient_intake', '2026-10-23', '09:01');
    booked(n4, '2026-11-12', '10:00'); // 20 days
    const n5 = start('2026-10-24', '09:00');
    turn(n5, 'new_patient_intake', '2026-10-24', '09:01'); // never booked
    const n6 = start('2026-10-25', '09:00');
    turn(n6, 'new_patient_intake', '2026-10-25', '09:01');
    booked(n6, '2026-10-26', '10:00', true); // a move is not a booking
    const n7 = start('2026-10-26', '09:00');
    turn(n7, 'office_hours', '2026-10-26', '09:01'); // the first scenario was not the intake
    turn(n7, 'new_patient_intake', '2026-10-26', '09:02');
    booked(n7, '2026-10-27', '10:00');
    const n8 = start('2026-11-12', '09:00');
    turn(n8, 'new_patient_intake', '2026-11-12', '09:01');
    booked(n8, '2026-11-13', '13:00'); // an hour after now
    const n9 = start('2026-10-27', '09:00');
    turn(n9, 'anything_else', '2026-10-27', '09:01'); // FD-170: the catch-all answered the greeting; the intake came next
    turn(n9, 'new_patient_intake', '2026-10-27', '09:02');
    booked(n9, '2026-10-28', '10:00');

    // emergencies: a hand-off by the emergency card, or the screening scenario first
    const e1 = start('2026-10-27', '10:00');
    handoff(e1, 'card:emergency', '2026-10-27', '10:01');
    booked(e1, '2026-10-28', '09:00'); // 1 day: counts
    const e2 = start('2026-10-28', '10:00');
    turn(e2, 'emergency_broken_tooth', '2026-10-28', '10:01');
    booked(e2, '2026-10-30', '09:59'); // a minute short of 2 days: counts
    const e3 = start('2026-10-29', '10:00');
    handoff(e3, 'card:emergency', '2026-10-29', '10:01');
    booked(e3, '2026-10-31', '10:00'); // exactly 2 days: not within
    const e4 = start('2026-10-30', '10:00');
    turn(e4, 'emergency_broken_tooth', '2026-10-30', '10:01'); // never booked
    const e5 = start('2026-11-02', '10:00');
    handoff(e5, 'hours', '2026-11-02', '10:01');
    turn(e5, 'office_hours', '2026-11-02', '10:01');
    booked(e5, '2026-11-02', '11:00'); // not an emergency, though it booked
    const e6 = start('2026-11-03', '10:00');
    handoff(e6, 'card:emergency', '2026-11-03', '10:01');
    booked(e6, '2026-11-03', '11:00', true);
    // FD-64's urgent calls in the range: three, and one a month before it
    const call = (n: number, outcome: string, date: string): void => {
      const when = iso(date, '09:00');
      deps.db
        .prepare(
          `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, outcome, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
           VALUES (?, ?, 'inbound', 'ended', 'agent', 'agent', ?, 0, 0, 0, ?, ?, ?)`,
        )
        .run(`call_kpi_${n}`, n5, outcome, when, when, when);
    };
    call(1, 'urgent_handoff', '2026-11-02');
    call(2, 'urgent_handoff', '2026-11-03');
    call(3, 'urgent_handoff', '2026-11-04');
    call(4, 'urgent_handoff', '2026-10-01');
    call(5, 'booked', '2026-11-04');

    const r = parseReportRange({ range: '30d' }, '2026-11-13')!;
    // 8 new-patient conversations (n1 to n6, n8 and n9), 3 booked within 14 days
    const np = await newPatientConversion.compute(deps, r, NOW, signal);
    expect(np).toMatchObject({ state: 'ok', unit: 'pct', numerator: 3, denominator: 8, previous: null });
    expect(np.state === 'ok' && np.value).toBeCloseTo(37.5, 3);
    // 5 emergencies (e1 to e4 and e6), 2 booked within 2 days, and the urgent calls beside them as a count
    const em = await emergencyConversion.compute(deps, r, NOW, signal);
    expect(em).toMatchObject({ state: 'ok', unit: 'pct', value: 40, numerator: 2, denominator: 5, parts: [{ label: 'Urgent calls', value: 3, unit: 'count' }] });
    // a range before any of it has nothing to count
    const before = makeRange('2026-09-01', '2026-09-07');
    expect(await newPatientConversion.compute(deps, before, NOW, signal)).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count in this range' });
    expect(await emergencyConversion.compute(deps, before, NOW, signal)).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count in this range' });
  });

  it("recall population is the audience's members", async () => {
    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;
    // no patients in the mirror: a count of 0 is a value, not a missing figure
    expect(await recallPopulation.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 0, unit: 'count', numerator: null, denominator: null, previous: null });

    addCrmPatient(deps.db, { id: 'p_soon', recall_due: '2026-11-20' }); // due in a week
    addCrmPatient(deps.db, { id: 'p_late', recall_due: '2026-06-01' }); // overdue
    addCrmPatient(deps.db, { id: 'p_gone', recall_due: '2026-06-01', status: 'inactive' });
    addCrmPatient(deps.db, { id: 'p_old', recall_due: '2025-10-01' }); // overdue by more than a year
    addCrmPatient(deps.db, { id: 'p_booked', recall_due: '2026-11-12' });
    addCrmPatient(deps.db, { id: 'p_far', recall_due: '2026-12-25' }); // due in 42 days
    const stamp = '2026-11-01T00:00:00.000Z';
    deps.db
      .prepare("INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at) VALUES ('apt_kpi_1', 'p_booked', 'prov_1', '2026-11-20', '09:00', '10:00', 'prophy', '[]', 'scheduled', 'staff', ?, ?)")
      .run(stamp, stamp);
    // the audience's own default: 30 days ahead, a year back, with no cleaning booked
    expect(await recallPopulation.compute(deps, r, NOW, signal)).toMatchObject({ state: 'ok', value: 2, unit: 'count' });

    // the recall workflow's saved parameters are the audience's: 60 days ahead brings in the far one
    insertWorkflow(deps.db, { key: 'recall', name: 'Recall', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, testCadence({ audience: { key: 'recall_due', params: { before_due_days: 60 } } }), { kind: 'system' });
    expect(await recallPopulation.compute(deps, r, NOW, signal)).toMatchObject({ state: 'ok', value: 3 });
  });

  it('per 100 texts from the workflow summary', async () => {
    const cadence = (key: string, kind: 'recall' | 'review'): number =>
      insertWorkflow(deps.db, { key, name: key, description: '', pattern: 'cadence', kind, status: 'on', seeded: false, banner: null }, testCadence(), { kind: 'system' }).id;
    const recallA = cadence('recall_a', 'recall');
    const recallB = cadence('recall_b', 'recall');
    const gone = cadence('recall_gone', 'recall');
    const review = cadence('review_x', 'review');
    archiveWorkflow(deps.db, 'recall_gone');

    let n = 0;
    /** One run with one text sent at a time. */
    const sent = (wf: number, date: string): void => {
      n += 1;
      const when = iso(date, '10:00');
      const run = Number(
        deps.db
          .prepare(
            `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, created_at, updated_at, state, exit_reason, ended_at)
             VALUES (?, 'patient', ?, ?, ?, '2026-11-01', ?, ?, 'exited', 'replied', ?)`,
          )
          .run(wf, `p_${n}`, `p_${n}`, `due:${n}`, when, when, when).lastInsertRowid,
      );
      deps.db
        .prepare("INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, 's1', 1, 1, 'message', 'sms', ?, 'sent', ?)")
        .run(run, `wf:${run}:s1:1`, when);
    };
    /** One run that reached its goal, a booking, at a time. */
    const goal = (wf: number, date: string): void => {
      n += 1;
      const when = iso(date, '11:00');
      deps.db
        .prepare(
          `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, created_at, updated_at, state, exit_reason, goal, goal_ref, goal_at, ended_at)
           VALUES (?, 'patient', ?, ?, ?, '2026-11-01', ?, ?, 'exited', 'booked', 'booked', ?, ?, ?)`,
        )
        .run(wf, `p_${n}`, `p_${n}`, `due:${n}`, when, when, `apt_${n}`, when, when);
    };
    // the range is 2026-11-07 to 2026-11-13: recall A sent 8 texts and booked 2; recall B sent 4 and booked 1
    for (let i = 0; i < 8; i += 1) sent(recallA, `2026-11-0${7 + (i % 3)}`);
    goal(recallA, '2026-11-10');
    goal(recallA, '2026-11-11');
    for (let i = 0; i < 4; i += 1) sent(recallB, '2026-11-12');
    goal(recallB, '2026-11-12');
    // an archived recall workflow, and a review workflow, are not recall texts
    for (let i = 0; i < 10; i += 1) sent(gone, '2026-11-09');
    for (let i = 0; i < 20; i += 1) sent(review, '2026-11-09');
    // the week before: A sent 2 and booked 1, B sent 4
    sent(recallA, '2026-11-02');
    sent(recallA, '2026-11-03');
    goal(recallA, '2026-11-03');
    for (let i = 0; i < 4; i += 1) sent(recallB, '2026-11-01');

    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;
    expect(await recallConversion.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 25, unit: 'per_100', numerator: 3, denominator: 12, previous: null });
    // the week before is the same count with the current week taken off: 1 booked for 6 sent
    const prev = makeRange(r.prev_from, r.prev_to);
    const before = await recallConversion.compute(deps, prev, NOW, signal);
    expect(before).toMatchObject({ state: 'ok', unit: 'per_100', numerator: 1, denominator: 6 });
    expect(before.state === 'ok' && before.value).toBeCloseTo(16.6667, 3);
    // a range with no text sent has nothing to count
    expect(await recallConversion.compute(deps, makeRange('2026-10-01', '2026-10-07'), NOW, signal)).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count in this range' });
  });

  it('unscheduled treatment from the latest list, no_report without one; treatment conversion from the funnel', async () => {
    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;
    expect(await unscheduledTreatment.compute(deps, r, NOW, signal)).toEqual({
      state: 'unavailable',
      reason: 'no_report',
      detail: 'The treatment list first runs at 6:00 AM on a weekday',
    });

    const body = (a: number, b: number, c: number) => ({
      rows: [],
      by_priority: { A: { plans: 2, value_cents: a }, B: { plans: 1, value_cents: b }, C: { plans: 1, value_cents: c } },
      funnel: { days: 90, priority: null, stages: [], reasons: {} },
    });
    const save = (day: string, a: number, b: number, c: number): void =>
      saveRun(deps.db, { key: 'treatment_list', day, prepared_at: iso(day, '06:00'), ms: 5, body: body(a, b, c), sources: [], demo_night: false });
    save('2026-11-05', 9_000_000, 9_000_000, 9_000_000); // older
    save('2026-11-12', 1_500_000, 400_000, 100_000); // the latest on or before Friday
    save('2026-11-14', 7_000_000, 7_000_000, 7_000_000); // a day that has not come
    expect(await unscheduledTreatment.compute(deps, r, NOW, signal)).toEqual({
      state: 'ok',
      value: 2_000_000,
      unit: 'cents',
      numerator: null,
      denominator: null,
      previous: null,
      as_of: '2026-11-12',
      parts: [
        { label: 'A value', value: 1_500_000, unit: 'cents' },
        { label: 'B value', value: 400_000, unit: 'cents' },
        { label: 'C value', value: 100_000, unit: 'cents' },
        { label: 'Plans', value: 4, unit: 'count' },
      ],
    });

    // the funnel: plans presented from 2026-11-07 to today, 3 of 6 scheduled or done
    const items = (status: string): string => JSON.stringify([{ id: 'ti_1', cdt_code: 'D2740', description: 'Crown', tooth: '8', priority: 'A', fee_cents: 100000, status }]);
    let k = 0;
    const plan = (created: string, status: string): void => {
      k += 1;
      addCrmPatient(deps.db, { id: `pt_kpi_${k}`, phone: `+160255503${String(k).padStart(2, '0')}` });
      deps.db.prepare("INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, 'open', ?, ?)").run(`plan_kpi_${k}`, `pt_kpi_${k}`, created, items(status), iso(created, '06:00'));
    };
    plan('2026-11-07', 'scheduled');
    plan('2026-11-08', 'completed');
    plan('2026-11-09', 'proposed');
    plan('2026-11-10', 'scheduled');
    plan('2026-11-11', 'proposed');
    plan('2026-11-13', 'declined');
    plan('2026-11-06', 'scheduled'); // presented the day before the range
    const conv = await treatmentConversion.compute(deps, r, NOW, signal);
    expect(conv).toEqual({ state: 'ok', value: 50, unit: 'pct', numerator: 3, denominator: 6, previous: null });
    // the week before holds one plan: too few to say
    expect(await treatmentConversion.compute(deps, makeRange(r.prev_from, r.prev_to), NOW, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 1 so far' });
    expect(await treatmentConversion.compute(deps, makeRange('2026-09-01', '2026-09-07'), NOW, signal)).toMatchObject({ state: 'unavailable', reason: 'no_data' });
    expect(addDays('2026-11-13', -6)).toBe(r.from);
  });
});
