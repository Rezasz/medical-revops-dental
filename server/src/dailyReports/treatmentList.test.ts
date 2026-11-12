import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, captureLogger, freezeClock, makeDeps, testCadence, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { TreatmentListBody } from '../contracts.js';
import type { Db } from '../db/core.js';
import { addDays } from '../lib/time.js';
import { startRun } from '../workflows/runs.js';
import { insertWorkflow } from '../workflows/store.js';
import { prepareReport } from './engine.js';
import { getRun } from './store.js';
import { treatmentListReport } from './treatmentList.js';

// Monday 2026-11-16 07:30 practice time (UTC-7, no daylight saving): the contract's time.
const NOW_ISO = '2026-11-16T14:30:00.000Z';
const NOW = new Date(NOW_ISO);
const TODAY = '2026-11-16';
const day = (n: number): string => addDays(TODAY, n);

let restore: (() => void) | undefined;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;
let cap: CapturedLog;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  restore?.();
  restore = undefined;
});

type Priority = 'A' | 'B' | 'C';
type Status = 'proposed' | 'scheduled' | 'completed' | 'declined';
type Item = [priority: Priority, status: Status, fee: number];
const itemsJson = (list: Item[]): string =>
  JSON.stringify(list.map(([priority, status, fee_cents], i) => ({ id: `ti_${i}`, cdt_code: 'D2740', description: 'Crown', tooth: '8', priority, fee_cents, status })));

interface Rig {
  deps: TestDeps;
  db: Db;
  treatmentWf: number;
  recallWf: number;
}

function rig(): Rig {
  restore = freezeClock(NOW_ISO);
  cap = captureLogger();
  made = makeDeps({ log: cap.log });
  const { deps } = made;
  const db = deps.db;
  const wf = (key: string, kind: 'treatment' | 'recall'): number =>
    insertWorkflow(db, { key, name: `Name of ${key}`, description: '', pattern: 'cadence', kind, status: 'on', seeded: false, banner: null }, testCadence({ audience: { key: 'treatment_unscheduled', params: {} } }), { kind: 'system' }).id;
  return { deps, db, treatmentWf: wf('treatment_followup', 'treatment'), recallWf: wf('recall', 'recall') };
}

let phone = 0;
/** An invented patient (named `<first> Testperson` by the helper) with one plan in the mirror. */
function plan(r: Rig, id: string, items: Item[], o: { created?: number; status?: string; patient?: string; first?: string } = {}): string {
  const patient = o.patient ?? `pt_${id}`;
  if (!r.db.prepare('SELECT 1 FROM crm_patients WHERE id = ?').get(patient)) {
    phone += 1;
    addCrmPatient(r.db, { id: patient, first_name: o.first ?? `Pat${phone}`, phone: `+16025550${String(100 + phone).slice(-3)}` });
  }
  r.db.prepare('INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, patient, day(o.created ?? -10), o.status ?? 'open', itemsJson(items), NOW_ISO);
  return patient;
}

const build = async (r: Rig): Promise<TreatmentListBody> => (await treatmentListReport.build(r.deps, NOW, new AbortController().signal)).body;

describe('the treatment list', () => {
  it('one row per open plan with proposed items, ranked A to C, then value, then age', async () => {
    const r = rig();
    // A priority, value 110000: only the proposed items count (the scheduled one's 70000 does not).
    plan(r, 'tp_a_hi', [['A', 'proposed', 90_000], ['A', 'scheduled', 70_000], ['B', 'proposed', 20_000]], { created: -5 });
    // Three A plans of 50000: the oldest first, then by id.
    plan(r, 'tp_a_old', [['A', 'proposed', 50_000]], { created: -30 });
    plan(r, 'tp_a_new2', [['A', 'proposed', 50_000]], { created: -10 });
    plan(r, 'tp_a_new1', [['A', 'proposed', 50_000]], { created: -10 });
    // The biggest plan of all is B, so it comes after every A.
    plan(r, 'tp_b', [['B', 'proposed', 900_000]]);
    // Its priority is its best proposed item's: the declined A does not make it an A.
    plan(r, 'tp_c_mix', [['A', 'declined', 400_000], ['C', 'proposed', 30_000]]);
    plan(r, 'tp_c', [['C', 'proposed', 10_000]]);
    // Not listed: nothing proposed (declined and scheduled only), and a closed plan.
    plan(r, 'tp_none', [['A', 'declined', 80_000], ['B', 'scheduled', 80_000]]);
    plan(r, 'tp_closed', [['A', 'proposed', 80_000]], { status: 'closed' });
    // Older than the funnel's 90 days: listed, but not in the funnel.
    plan(r, 'tp_old', [['C', 'proposed', 5_000]], { created: -120 });

    const body = await build(r);
    expect(body.rows.map((x) => x.plan_id)).toEqual(['tp_a_hi', 'tp_a_old', 'tp_a_new1', 'tp_a_new2', 'tp_b', 'tp_c_mix', 'tp_c', 'tp_old']);
    expect(body.rows[0]).toEqual({
      patient_id: 'pt_tp_a_hi',
      patient_name: null,
      plan_id: 'tp_a_hi',
      priority: 'A',
      items: 2,
      value_cents: 110_000,
      plan_age_days: 5,
      next_visit: null,
      reason: null,
      in_workflow: false,
      last_contact_at: null,
    });
    expect(body.rows.map((x) => [x.priority, x.value_cents])).toEqual([
      ['A', 110_000],
      ['A', 50_000],
      ['A', 50_000],
      ['A', 50_000],
      ['B', 900_000],
      ['C', 30_000],
      ['C', 10_000],
      ['C', 5_000],
    ]);
    expect(body.by_priority).toEqual({ A: { plans: 4, value_cents: 260_000 }, B: { plans: 1, value_cents: 900_000 }, C: { plans: 3, value_cents: 45_000 } });
    // The funnel is FD-49's over 90 days: the nine plans created in it (any status), not the one 120 days old.
    expect(body.funnel.days).toBe(90);
    expect(body.funnel.priority).toBeNull();
    expect(Object.fromEntries(body.funnel.stages.map((s) => [s.key, s.count])).presented).toBe(9);
    expect(Object.fromEntries(body.funnel.stages.map((s) => [s.key, s.count])).scheduled).toBe(2);
  });

  it('reason, follow-up and last contact are attached', async () => {
    const r = rig();
    const p1 = plan(r, 'tp_one', [['A', 'proposed', 100_000]]);
    const p2 = plan(r, 'tp_two', [['B', 'proposed', 100_000]]);
    const p3 = plan(r, 'tp_three', [['C', 'proposed', 100_000]]);
    plan(r, 'tp_four', [['C', 'proposed', 90_000]]);
    const row = (id: string, body: TreatmentListBody): TreatmentListBody['rows'][number] => body.rows.find((x) => x.plan_id === id) as never;

    // Reasons: the latest per plan; another plan's row never leaks.
    const reason = (plan_id: string, patient: string, what: string, at: string): void => {
      r.db.prepare("INSERT INTO treatment_reasons (patient_id, plan_id, reason, source, actor_kind, at) VALUES (?, ?, ?, 'staff', 'staff', ?)").run(patient, plan_id, what, at);
    };
    reason('tp_one', p1, 'cost', '2026-11-02T17:00:00.000Z');
    reason('tp_one', p1, 'timing', '2026-11-10T17:00:00.000Z');
    reason('tp_two', p2, 'fear', '2026-11-03T17:00:00.000Z');

    // Follow-up: only a run of a treatment workflow, and only while it goes on.
    const startAt = (wf: number, patient: string, ref: string): number =>
      startRun(r.db, wf, 'patient', { subject_id: patient, patient_id: patient, conversation_id: null, audience_ref: ref, anchor: day(-10), rank: 0, first_name: 'Quill', language: 'en' }, { step_id: 's1', due_at: NOW, passed_offset: null }, NOW) as number;
    startAt(r.treatmentWf, p1, 'plan:tp_one');
    startAt(r.recallWf, p2, 'recall');
    const ended = startAt(r.treatmentWf, p3, 'plan:tp_three');
    r.db.prepare("UPDATE workflow_runs SET state = 'exited', exit_reason = 'replied' WHERE id = ?").run(ended);

    // Contact: the latest outbound message in any of the patient's conversations; inbound, notes and others' do not count.
    const thread = (patient: string | null, channel: 'sms' | 'email', address: string): number =>
      Number(
        r.db
          .prepare("INSERT INTO conversations (kind, channel, address, patient_id, last_activity_at, created_at, updated_at) VALUES ('patient', ?, ?, ?, ?, ?, ?)")
          .run(channel, address, patient, NOW_ISO, NOW_ISO, NOW_ISO).lastInsertRowid,
      );
    const say = (conv: number, direction: 'in' | 'out' | 'internal', author: string, at: string, delivery = 'sent'): void => {
      r.db
        .prepare('INSERT INTO conversation_messages (conversation_id, kind, direction, author_kind, body, delivery, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(conv, direction === 'internal' ? 'note' : 'message', direction, author, 'text', direction === 'out' ? delivery : null, at, at);
    };
    const sms = thread(p1, 'sms', '+16025550191');
    const mail = thread(p1, 'email', 'one@example.com');
    say(sms, 'out', 'assistant', '2026-11-05T18:00:00.000Z');
    say(sms, 'in', 'patient', '2026-11-14T18:00:00.000Z');
    say(sms, 'internal', 'system', '2026-11-15T18:00:00.000Z');
    say(mail, 'out', 'business_phone', '2026-11-12T18:00:00.000Z');
    // A message the gate blocked, or that failed, never reached the patient.
    say(mail, 'out', 'assistant', '2026-11-15T09:00:00.000Z', 'blocked');
    say(mail, 'out', 'assistant', '2026-11-15T10:00:00.000Z', 'failed');
    const other = thread(p2, 'sms', '+16025550192');
    say(other, 'in', 'patient', '2026-11-13T18:00:00.000Z');
    const stranger = thread('pt_elsewhere', 'sms', '+16025550193');
    say(stranger, 'out', 'business_phone', '2026-11-15T18:00:00.000Z');

    // Next visit: the earliest scheduled or confirmed one from today on.
    const visit = (id: string, patient: string, date: string, status: string): void => {
      r.db
        .prepare("INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at) VALUES (?, ?, 'prov_x', ?, '09:00', '10:00', 'crown_prep', '[]', ?, 'staff', ?, ?)")
        .run(id, patient, date, status, NOW_ISO, NOW_ISO);
    };
    visit('a_past', p1, day(-6), 'completed');
    visit('a_cancelled', p1, day(2), 'cancelled');
    visit('a_later', p1, day(20), 'confirmed');
    visit('a_next', p1, day(9), 'scheduled');

    const body = await build(r);
    expect(row('tp_one', body)).toMatchObject({ reason: 'timing', in_workflow: true, last_contact_at: '2026-11-12T18:00:00.000Z', next_visit: day(9) });
    // A recall run is not follow-up, and a patient with only an inbound message was never contacted.
    expect(row('tp_two', body)).toMatchObject({ reason: 'fear', in_workflow: false, last_contact_at: null, next_visit: null });
    // A treatment run that ended is not follow-up.
    expect(row('tp_three', body)).toMatchObject({ reason: null, in_workflow: false, last_contact_at: null });
    expect(row('tp_four', body)).toMatchObject({ reason: null, in_workflow: false });
  });

  it('the first 50 rows, every plan counted', async () => {
    const r = rig();
    for (let i = 0; i < 20; i += 1) plan(r, `tp_a${String(i).padStart(2, '0')}`, [['A', 'proposed', 10_000 + i]]);
    for (let i = 0; i < 30; i += 1) plan(r, `tp_b${String(i).padStart(2, '0')}`, [['B', 'proposed', 20_000 + i]]);
    for (let i = 0; i < 10; i += 1) plan(r, `tp_c${String(i).padStart(2, '0')}`, [['C', 'proposed', 90_000 + i]]);
    plan(r, 'tp_zero', [['A', 'declined', 1]]);

    const body = await build(r);
    expect(body.rows).toHaveLength(50);
    expect(body.rows.filter((x) => x.priority === 'A')).toHaveLength(20);
    expect(body.rows.filter((x) => x.priority === 'B')).toHaveLength(30);
    expect(body.rows.filter((x) => x.priority === 'C')).toHaveLength(0);
    // Within a priority, the most valuable first.
    expect(body.rows[0]?.plan_id).toBe('tp_a19');
    // The counts cover the plans the cap left out.
    expect(body.by_priority.A).toEqual({ plans: 20, value_cents: 20 * 10_000 + 190 });
    expect(body.by_priority.B).toEqual({ plans: 30, value_cents: 30 * 20_000 + 435 });
    expect(body.by_priority.C).toEqual({ plans: 10, value_cents: 10 * 90_000 + 45 });
  });

  it('the stored body holds ids and counts, the view adds the names, and the build logs counts only', async () => {
    const r = rig();
    plan(r, 'tp_n1', [['A', 'proposed', 123_456]], { first: 'Zephyrine' });
    const report = await prepareReport(r.deps, 'treatment_list', NOW, new AbortController().signal, [treatmentListReport]);
    const stored = getRun(r.db, 'treatment_list', TODAY);
    expect(JSON.stringify(stored?.body)).not.toContain('Zephyrine');
    expect(JSON.stringify(stored?.body)).not.toContain('Testperson');
    expect((report.body as TreatmentListBody).rows[0]?.patient_name).toBe('Zephyrine Testperson');
    // A patient the mirror no longer has reads null.
    r.db.prepare("DELETE FROM crm_patients WHERE id = 'pt_tp_n1'").run();
    expect((treatmentListReport.named(r.db, stored?.body as TreatmentListBody)).rows[0]?.patient_name).toBeNull();
    // One build line carries the key, the day and counts; nothing logged holds a name or an amount.
    const line = cap.lines().find((l) => l.msg === 'treatment list built');
    expect(line).toMatchObject({ workflow: 'treatment_list', day: TODAY, plans: 1, listed: 1 });
    expect(cap.text()).not.toMatch(/Zephyrine|Testperson|123456|\$/);
  });

  it('the push line carries counts only: plans and priority A', async () => {
    const r = rig();
    plan(r, 'tp_p1', [['A', 'proposed', 1_240_000]], { first: 'Zephyrine' });
    plan(r, 'tp_p2', [['B', 'proposed', 1_240_000]]);
    plan(r, 'tp_p3', [['A', 'proposed', 1_240_000]]);
    const named = treatmentListReport.named(r.db, await build(r));
    expect(named.rows[0]?.patient_name).not.toBeNull();
    const line = treatmentListReport.pushLine(named);
    expect(line).toBe('Treatment list: 3 plans, 2 priority A');
    expect(line).not.toMatch(/\$|\d{5,}|Zephyrine|Testperson/);
  });
});
