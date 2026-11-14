import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, captureLogger, makeDeps, seedAgent, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type ConversationActor, type ConversationRow, type HuddleBody, type SessionUser } from '../contracts.js';
import { addDraft, addEvent, openOperationsItem, recordInbound, recordOutbound, updateConversation } from '../conversations/core.js';
import { createTeam, setTeamMembers } from '../conversations/teams.js';
import { bookCallback } from '../callbacks/book.js';
import { huddleReport } from '../dailyReports/huddle.js';
import { saveRun } from '../dailyReports/store.js';
import type { ReportKind } from '../dailyReports/types.js';
import { eligibilityCheck } from '../exceptions/eligibility.js';
import { recordsCheck } from '../exceptions/records.js';
import { clearException, raiseException, upsertCheck } from '../exceptions/store.js';
import { outreachPaused, setOutreachPaused } from '../gate/gate.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { insertWorkflow } from '../workflows/store.js';
import type { AppDeps } from '../deps.js';
import { extrasFor } from './extras.js';
import type { NeedFact } from './greeting.js';
import { todayFor } from './queries.js';

// The contract's time: Wednesday 2026-11-11, 07:05 practice time. The last closing was Tuesday 16:30. The default
// profile opens Monday to Friday 07:30 to 16:30.
const TUE = '2026-11-10';
const WED = '2026-11-11';
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();
const NOW = phx(WED, '07:05');
/** Pins the practice clock to a Phoenix wall time. */
function at(date: string, time: string): void {
  const d = phx(date, time);
  setClockForTests(() => d.getTime());
}

const SYSTEM: ConversationActor = { kind: 'system' };
const ASSISTANT: ConversationActor = { kind: 'assistant' };
const ENGINE = { kind: 'workflow', key: 'eligibility' } as const;
const OWNER: SessionUser = { kind: 'owner' };

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(async () => {
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = undefined;
  setClockForTests(null);
});

let seq = 0;
/** A fictional +1 623 555-01xx number, one per call. */
const phone = (): string => `+1623555${String(100 + ((seq += 1) % 100)).padStart(4, '0')}`;
const inbound = (db: TestDeps['db'], body: string, address = phone()): ConversationRow =>
  recordInbound(db, { channel: 'sms', address, body, provider_message_id: `x-${(seq += 1)}` }).conversation;
/** The assistant's hand-off as the engine writes it (the money card leaves the assistant on). */
function handOff(db: TestDeps['db'], id: number, teamId: number, teamKey: string, via = 'card:money'): void {
  db.transaction(() => {
    updateConversation(db, id, { team_id: teamId }, ASSISTANT);
    addEvent(db, id, 'handoff', { team: teamKey, via }, ASSISTANT);
  }).immediate();
}

type Staff = { id: number; user: SessionUser };

/**
 * One night's worth of work, written through the stores as the app writes it. Times are practice time; "older" is
 * before Tuesday's 16:30 closing.
 */
async function scenario() {
  at(TUE, '09:00');
  made = makeDeps({ env: testEnv() });
  const { deps } = made;
  const db = deps.db;
  const billing = createTeam(db, { key: 'billing', name: 'Billing' });
  const clinical = createTeam(db, { key: 'clinical', name: 'Clinical' });
  const front = createTeam(db, { key: 'front_office', name: 'Front office' });
  const staffOf = (a: ReturnType<typeof seedAgent>, role: 'admin' | 'staff'): Staff => ({ id: a.id, user: { kind: 'staff', staff_id: a.id, role } });
  const admin = staffOf(seedAgent(db, { first_name: 'Odile', last_name: 'Marsh', role: 'admin' }), 'admin');
  const billingStaff = staffOf(seedAgent(db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' }), 'staff');
  const clinicalStaff = staffOf(seedAgent(db, { first_name: 'Quen', last_name: 'Tarrow', role: 'staff' }), 'staff');
  setTeamMembers(db, billing.id, [{ staff_id: billingStaff.id }]);
  setTeamMembers(db, clinical.id, [{ staff_id: clinicalStaff.id }]);
  addCrmPatient(db, { id: 'p_x1', first_name: 'Pim', phone: '+16025550141' });
  addCrmPatient(db, { id: 'p_x2', first_name: 'Rhea', phone: '+14805550142' });

  // Older than the closing: a hand-off since 15:00 that nobody answered (the patient wrote again at 20:30, which does not
  // make it new), and a records request raised at 15:05.
  at(TUE, '15:00');
  const n0 = inbound(db, 'Can someone call me about my bill?');
  handOff(db, n0.id, billing.id, 'billing');
  at(TUE, '15:05');
  const records = upsertCheck(db, { check_key: 'records_requests', ref: 'rr:x0', patient_id: 'p_x2', state: 'to_send', checked_at: new Date(NOW).toISOString(), data: { conversation_id: n0.id, what: 'records', to: 'patient', line: 'sent' } });
  const x0 = raiseException(db, recordsCheck, records, { title: 'Send records · Records · to the patient', team_key: 'front_office', visitStart: null }, { kind: 'workflow', key: 'records_requests' }, phx(TUE, '15:05'));
  // Answered before the closing, then the patient writes again after the office closed: a next reply that began at 06:50.
  at(TUE, '14:00');
  const n5 = inbound(db, 'Is my crown ready?');
  handOff(db, n5.id, billing.id, 'billing', 'language');
  // Staff switch the assistant off, so the patient's next message waits on a person.
  updateConversation(db, n5.id, { assistant: 'off' }, { kind: 'staff', id: billingStaff.id });
  at(TUE, '14:30');
  recordOutbound(db, n5.id, { body: 'It is ready Thursday.', author: { kind: 'staff', id: billingStaff.id }, delivery: 'sent' });

  // After the closing.
  at(TUE, '20:00');
  const n1 = inbound(db, 'How much is a crown?');
  handOff(db, n1.id, billing.id, 'billing');
  at(TUE, '20:10');
  const n2 = inbound(db, 'My filling fell out');
  handOff(db, n2.id, clinical.id, 'clinical', 'card:clinical');
  at(TUE, '20:30');
  inbound(db, 'Hello? Anyone?', n0.address ?? undefined);
  // A resolved hand-off and a resolved exception never count.
  at(TUE, '21:00');
  const resolved = inbound(db, 'Never mind, thanks');
  handOff(db, resolved.id, billing.id, 'billing');
  updateConversation(db, resolved.id, { status: 'resolved' }, SYSTEM);
  const doneRow = upsertCheck(db, { check_key: 'eligibility', ref: 'appt:done', patient_id: 'p_x1', appointment_id: 'done', state: 'failed', reason: 'inactive', due_at: iso('2026-11-13', '08:00'), checked_at: iso(TUE, '21:00'), data: { status: 'inactive', subscriber: false, freq: [], line: 'active' } });
  raiseException(db, eligibilityCheck, doneRow, { title: 'Coverage inactive · visit Fri', team_key: 'billing', visitStart: phx('2026-11-13', '08:00') }, ENGINE, phx(TUE, '21:00'));
  clearException(db, doneRow, 'verified', ENGINE);
  // A callback and a workflow task: not exceptions, not hand-offs.
  at(TUE, '21:30');
  const callbackConv = inbound(db, 'Please call me tomorrow');
  handOff(db, callbackConv.id, billing.id, 'billing');
  // The patient picks a callback time: it holds a callback promise now, so it shows under Callbacks and is no hand-off.
  await bookCallback(deps, { conversation_id: callbackConv.id, team_key: 'billing', at: iso(WED, '13:00'), phone: '+15205550163', patient_id: null, source: 'staff' }, SYSTEM);
  at(TUE, '21:45');
  openOperationsItem(db, { ops_type: 'workflow_task', ops_ref: 'wf:recall:t1', title: 'Call about the recall', payload: {}, team_key: 'billing' }, { kind: 'workflow', key: 'recall' });
  openOperationsItem(db, { ops_type: 'workflow_task', ops_ref: 'wf:recall:t2', title: 'Call about the recall again', payload: {}, team_key: 'billing' }, { kind: 'workflow', key: 'recall' });
  openOperationsItem(db, { ops_type: 'workflow_task', ops_ref: 'wf:reactivation:t3', title: 'Reach out', payload: {}, team_key: 'front_office' }, { kind: 'workflow', key: 'reactivation' });
  const doneTask = openOperationsItem(db, { ops_type: 'workflow_task', ops_ref: 'wf:recall:t4', title: 'Done already', payload: {}, team_key: 'billing' }, { kind: 'workflow', key: 'recall' }).conversation;
  updateConversation(db, doneTask.id, { status: 'resolved' }, SYSTEM);
  // The eligibility failure at 23:00: due Wednesday 08:00, before the older records request's Wednesday 15:05.
  at(TUE, '23:00');
  const elig = upsertCheck(db, { check_key: 'eligibility', ref: 'appt:a1', patient_id: 'p_x1', appointment_id: 'a1', state: 'failed', reason: 'inactive', due_at: iso('2026-11-12', '08:00'), checked_at: iso(TUE, '23:00'), data: { status: 'inactive', subscriber: false, freq: [], line: 'active' } });
  const x1 = raiseException(db, eligibilityCheck, elig, { title: 'Coverage inactive · visit Thu', team_key: 'billing', visitStart: phx('2026-11-12', '08:00') }, ENGINE, phx(TUE, '23:00'));
  // A draft waiting for approval since 06:00, a patient writing to a conversation the assistant is off on at 06:30, and the
  // next reply that began at 06:50.
  at(WED, '05:59');
  const n3 = inbound(db, 'Can I come at 3?');
  at(WED, '06:00');
  addDraft(db, n3.id, 'Yes, 3 PM works.', ASSISTANT);
  at(WED, '06:30');
  const n4 = inbound(db, 'Is the office open today?');
  updateConversation(db, n4.id, { assistant: 'off', assignee_id: clinicalStaff.id }, SYSTEM);
  at(WED, '06:50');
  inbound(db, 'And what about my crown?', n5.address ?? undefined);

  at(WED, '07:05');
  return { deps, db, billing, clinical, front, admin, billingStaff, clinicalStaff, n0, n1, n2, n3, n4, n5, x0, x1, callbackConv };
}

describe('today extras', () => {
  it('greeting: what is new since the closing is open, begun since it, and the viewer\'s to handle', async () => {
    const s = await scenario();

    const today = await todayFor(s.deps, s.admin.user);
    // Oldest first. Each began as its source says: a hand-off at 20:00 and 20:10, an exception at 23:00, a pending draft at
    // 06:00, the first unanswered message at 06:30 and at 06:50. The 15:00 hand-off the patient wrote to again at 20:30 is
    // older; so are the 15:05 records request, the callback, the workflow tasks and the resolved items.
    expect(today.greeting.new_items.map((i) => [i.conversation_id, i.kind, i.at])).toEqual([
      [s.n1.id, 'needs_person', iso(TUE, '20:00')],
      [s.n2.id, 'needs_person', iso(TUE, '20:10')],
      [s.x1.id, 'exception', iso(TUE, '23:00')],
      [s.n3.id, 'needs_person', iso(WED, '06:00')],
      [s.n4.id, 'needs_person', iso(WED, '06:30')],
      [s.n5.id, 'needs_person', iso(WED, '06:50')],
    ]);
    expect(today.greeting.new_total).toBe(6);
    // Still open from before: the 15:00 hand-off and the 15:05 records request.
    expect(today.greeting.older_open).toBe(2);
    // Where each sits and what it is, without a name.
    expect(today.greeting.new_items[0]).toMatchObject({ title: 'Money', label: 'Billing' });
    expect(today.greeting.new_items[2]).toMatchObject({ title: 'Coverage inactive · visit Thu', label: 'Insurance eligibility' });
    expect(today.greeting.headline).toBe('Good morning, Odile — 6 items need you');
    expect(today.greeting.subline).toBe('Your assistant handled 0 conversations overnight. 6 need a person and 2 exceptions are waiting.');
    expect(JSON.stringify(today.greeting)).not.toContain('Testperson');
    expect(today.needs.total).toBe(6);
    expect(today.exceptions.new_total).toBe(1);
  });

  it('greeting: staff see their teams\' items and the ones assigned to them, not another team\'s', async () => {
    const s = await scenario();
    // Billing: the 20:00 hand-off, the 23:00 exception and the 06:50 next reply (all team billing); the older hand-off n0 is
    // theirs but began before the closing.
    const billing = await todayFor(s.deps, s.billingStaff.user);
    expect(billing.greeting.new_items.map((i) => i.conversation_id)).toEqual([s.n1.id, s.x1.id, s.n5.id]);
    expect(billing.greeting.new_total).toBe(3);
    expect(billing.greeting.older_open).toBe(1);
    expect(billing.greeting.headline).toBe('Good morning, Pell — 3 items need you');
    expect(billing.exceptions.new_total).toBe(1);
    expect(billing.exceptions.items.map((e) => [e.conversation_id, e.is_new])).toEqual([[s.x1.id, true], [s.x0.id, false]]);

    // Clinical: their team's hand-off, and n4, assigned to them though it has no team; not billing's exception.
    const clinical = await todayFor(s.deps, s.clinicalStaff.user);
    expect(clinical.greeting.new_items.map((i) => i.conversation_id)).toEqual([s.n2.id, s.n4.id]);
    expect(clinical.greeting.older_open).toBe(0);
    expect(clinical.exceptions.new_total).toBe(0);
    expect(clinical.exceptions.items.map((e) => e.is_new)).toEqual([false, false]);
    // Everyone still sees the same lists: only what is new is the viewer's.
    expect(clinical.needs.total).toBe(billing.needs.total);

    // The owner sees every team and has no first name.
    const owner = await todayFor(s.deps, OWNER);
    expect(owner.greeting.new_total).toBe(6);
    expect(owner.greeting.headline).toBe('Good morning — 6 items need you');
  });

  it('exceptions: soonest due first, with the one-click primary only when it needs no input', async () => {
    const s = await scenario();
    const { exceptions } = await todayFor(s.deps, s.admin.user);
    // The eligibility failure (created 23:00, due Wednesday 08:00) comes before the older records request (due 15:05).
    expect(exceptions.items.map((e) => e.conversation_id)).toEqual([s.x1.id, s.x0.id]);
    expect(exceptions.total).toBe(2);
    expect(exceptions.items[0]?.promise?.due_at).toBe(iso(WED, '08:00'));
    expect(exceptions.items[1]?.promise?.due_at).toBe(iso(WED, '15:05'));
    // Mark verified takes no input: one click. Mark sent asks how the records were sent: Open, no button.
    expect(exceptions.items[0]?.primary).toMatchObject({ name: 'mark_verified', primary: true });
    expect(exceptions.items[1]?.primary).toBeNull();
    expect(exceptions.items[0]).toMatchObject({ check: 'eligibility', check_label: 'Insurance eligibility', reason: 'Coverage inactive', patient_name: 'Pim Testperson', is_new: true });
    expect(exceptions.items[1]).toMatchObject({ check: 'records_requests', is_new: false });
  });

  it('exceptions: the list holds the first eight and the total counts every open one', async () => {
    const s = await scenario();
    at(WED, '06:55');
    for (let i = 0; i < 9; i += 1) {
      const row = upsertCheck(s.db, { check_key: 'eligibility', ref: `appt:m${i}`, patient_id: 'p_x1', appointment_id: `m${i}`, state: 'failed', reason: 'inactive', due_at: iso('2026-11-16', '08:00'), checked_at: iso(WED, '06:55'), data: { status: 'inactive', subscriber: false, freq: [], line: 'active' } });
      raiseException(s.db, eligibilityCheck, row, { title: `Coverage inactive · visit ${i}`, team_key: 'billing', visitStart: phx('2026-11-16', '08:00') }, ENGINE, phx(WED, '06:55'));
    }
    at(WED, '07:05');
    const { exceptions } = await todayFor(s.deps, s.admin.user);
    expect(exceptions.items).toHaveLength(8);
    expect(exceptions.total).toBe(11);
    expect(exceptions.new_total).toBe(10);
  });

  it('workflow tasks by team with names; none of them is new', async () => {
    const s = await scenario();
    const today = await todayFor(s.deps, s.admin.user);
    expect(today.workflow_tasks).toEqual([
      { team_key: 'billing', team_name: 'Billing', count: 2 },
      { team_key: 'front_office', team_name: 'Front office', count: 1 },
    ]);
    // Tasks that began after the closing are not among the new items.
    const ids = today.greeting.new_items.map((i) => i.conversation_id);
    const taskIds = s.db.prepare("SELECT id FROM conversations WHERE ops_type = 'workflow_task'").pluck().all() as number[];
    for (const id of taskIds) expect(ids).not.toContain(id);
  });

  it('pause and demo state follow the viewer: admins can change them, the owner too, staff cannot', async () => {
    const s = await scenario();
    setOutreachPaused(s.db, true);
    expect(outreachPaused(s.db)).toBe(true);
    const staff = await todayFor(s.deps, s.billingStaff.user);
    expect(staff.outreach).toEqual({ paused: true, can_change: false });
    expect(staff.demo).toEqual({ fictional: true, offset_ms: 0, can_control: false, night_running: false });

    setOutreachPaused(s.db, false);
    saveDemoOffset(s.db, 3_600_000);
    const admin = await todayFor(s.deps, s.admin.user);
    expect(admin.outreach).toEqual({ paused: false, can_change: true });
    expect(admin.demo).toEqual({ fictional: true, offset_ms: 3_600_000, can_control: true, night_running: false });
    expect((await todayFor(s.deps, OWNER)).demo.can_control).toBe(true);

    // A night that is playing: its row in the settings, in the shape Play the night writes.
    s.db
      .prepare("INSERT INTO settings (key, value) VALUES ('demo_night', ?)")
      .run(
        JSON.stringify({
          id: 'night_abcdefgh',
          state: 'running',
          from: iso(TUE, '16:30'),
          to: iso(WED, '07:00'),
          at: iso(TUE, '17:00'),
          started_at: iso(TUE, '15:00'),
          finished_at: null,
          error: null,
          counts: { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 },
          pips: [],
        }),
      );
    expect((await todayFor(s.deps, s.admin.user)).demo.night_running).toBe(true);
  });

  it('every engine line is there beside the page, with the live total', async () => {
    const s = await scenario();
    const { engines } = await todayFor(s.deps, s.admin.user);
    expect(engines.cards.map((c) => c.key)).toEqual(['gtm', 'growth', 'automation']);
    expect(engines.live_total).toBe(engines.cards.flatMap((c) => c.lines).filter((l) => l.state === 'live').length);
  });
});

// ───────────── FD-122: the greeting counts the viewer's own scope, every new need is carried, the huddle and the reports ─────────────

describe('the greeting for a viewer', () => {
  it("a staff member's subline counts their own scope", async () => {
    const s = await scenario();
    // The office has 6 hand-offs and 2 exceptions waiting; Billing's are the 15:00, 20:00 and 06:50 hand-offs and the 23:00 exception.
    const billing = await todayFor(s.deps, s.billingStaff.user);
    expect(billing.greeting.subline).toBe('Your assistant handled 0 conversations overnight. 3 need a person and 1 exception is waiting.');
    // Clinical: their team's hand-off and the one assigned to them; no exception is theirs.
    const clinical = await todayFor(s.deps, s.clinicalStaff.user);
    expect(clinical.greeting.subline).toBe('Your assistant handled 0 conversations overnight. 2 need a person.');
    // An admin's scope is the office's.
    const admin = await todayFor(s.deps, s.admin.user);
    expect(admin.greeting.subline).toBe('Your assistant handled 0 conversations overnight. 6 need a person and 2 exceptions are waiting.');
  });

  it('a seventh new need is carried with the others, past the six the strip lists', () => {
    at(WED, '07:05');
    made = makeDeps({ env: testEnv() });
    const needs: NeedFact[] = Array.from({ length: 8 }, (_, i) => ({
      conversation_id: 100 + i,
      open: true,
      team_id: null,
      assignee_id: null,
      // One older than the closing, then seven after it, an hour apart.
      began_at: i === 0 ? iso(TUE, '10:00') : iso(TUE, `${String(16 + i).padStart(2, '0')}:30`),
      title: 'Needs a person',
      label: 'Billing',
    }));
    const extras = extrasFor(made.deps, OWNER, { now: NOW, since: phx(TUE, '16:30'), needs, needsTotal: needs.length, handled: 0, firstName: null });
    expect(extras.greeting.new_total).toBe(7);
    expect(extras.greeting.new_items).toHaveLength(6);
    expect(extras.greeting.new_need_ids).toEqual([101, 102, 103, 104, 105, 106, 107]);
  });
});

describe('the huddle and this morning\'s reports', () => {
  const TEAM = { team_key: 'front_office', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'on' };
  const STAFF = (id: number): SessionUser => ({ kind: 'staff', staff_id: id, role: 'staff' });
  const ADMIN = (id: number): SessionUser => ({ kind: 'staff', staff_id: id, role: 'admin' });

  interface Counts {
    n: number;
  }
  // A kind whose push line differs from its workflow's name, so a line that is the name shows.
  const kind = (key: string, audience: 'team' | 'admins' = 'team'): ReportKind => ({
    key,
    label: `Label of ${key}`,
    audience,
    async build() {
      throw new Error('not used');
    },
    named: (_db, b) => b,
    pushLine: (b) => `${(b as Counts).n} patients waiting`,
  });
  const huddleBody = (date: string): HuddleBody => ({
    date,
    patients_today: 12,
    by_provider: [],
    unconfirmed: [],
    insurance_unverified: [],
    high_value: [],
    balances: 0,
    medical_alerts: 0,
    open_doctor_minutes: 130,
    hygiene_openings: [],
    emergency_block: { state: 'none', until: null },
    waitlist_matches: 0,
    unscheduled_treatment: [],
    prior_auth_outstanding: 0,
    referrals_outstanding: 0,
    incomplete_notes: { yesterday: 0, total: 0 },
    fill_the_open_time: [],
    totals: { unconfirmed: 0, insurance_unverified: 0, high_value: 0, unscheduled_treatment: 0 },
  });
  const save = (db: TestDeps['db'], key: string, day: string, prepared: string, body: unknown): void =>
    saveRun(db, { key, day, prepared_at: iso(day, prepared), ms: 40, body, sources: [{ id: 'mirror', label: 'Mirror', ok: true }], demo_night: false });

  function rig(log?: AppDeps['log']) {
    at(WED, '07:05');
    made = makeDeps({ env: testEnv(), ...(log ? { log } : {}) });
    const { deps } = made;
    createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
    const wf = (key: string, name: string, status: 'on' | 'off'): void => {
      insertWorkflow(deps.db, { key, name, description: '', pattern: 'report', kind: null, status, seeded: false, banner: null }, TEAM as never, { kind: 'system' });
    };
    wf('morning_huddle', 'Morning huddle', 'on');
    wf('rep_b', 'Treatment list', 'on');
    wf('rep_a', 'A report', 'on');
    wf('rep_off', 'Switched off', 'off');
    wf('rep_admin', 'Admin report', 'on');
    const staff = seedAgent(deps.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
    const admin = seedAgent(deps.db, { first_name: 'Odile', last_name: 'Marsh', role: 'admin' });
    const input = { now: NOW, since: phx(TUE, '16:30'), needs: [], needsTotal: 0, handled: 0, firstName: null };
    return { deps, staff: STAFF(staff.id), admin: ADMIN(admin.id), input };
  }

  it('the huddle only when prepared today; staff never get admin reports', () => {
    const { deps, staff, admin, input } = rig();
    const kinds = [huddleReport as ReportKind, kind('rep_admin', 'admins')];
    // Only yesterday's is stored: a report of another day is not this morning's.
    save(deps.db, 'morning_huddle', TUE, '07:00', huddleBody(TUE));
    const before = extrasFor(deps, admin, input, kinds);
    expect(before.huddle).toBeNull();
    // The workflow is on, so the page still shows the card, waiting for 07:00.
    expect(before.huddle_at).toBe('07:00');

    save(deps.db, 'morning_huddle', WED, '07:00', huddleBody(WED));
    save(deps.db, 'rep_admin', WED, '07:00', { n: 4 });
    const asStaff = extrasFor(deps, staff, input, kinds);
    expect(asStaff.huddle).toMatchObject({ key: 'morning_huddle', day: WED, prepared_at: iso(WED, '07:00'), name: 'Morning huddle' });
    expect(asStaff.huddle_at).toBe('07:00');
    expect(asStaff.reports).toEqual([]);
    const asAdmin = extrasFor(deps, admin, input, kinds);
    expect(asAdmin.reports.map((r) => r.key)).toEqual(['rep_admin']);
    expect(extrasFor(deps, OWNER, input, kinds).reports.map((r) => r.key)).toEqual(['rep_admin']);

    // Should the huddle's own kind be an admins kind, staff do not read it either, and the card does not show for them.
    const adminsHuddle = [{ ...huddleReport, audience: 'admins' } as ReportKind];
    const hidden = extrasFor(deps, staff, input, adminsHuddle);
    expect(hidden.huddle).toBeNull();
    expect(hidden.huddle_at).toBeNull();
    expect(extrasFor(deps, admin, input, adminsHuddle).huddle?.key).toBe('morning_huddle');
  });

  it("reports are today's others, on workflows only, each with its push line", () => {
    const { deps, staff, input } = rig();
    const kinds = [huddleReport as ReportKind, kind('rep_b'), kind('rep_a'), kind('rep_off'), kind('rep_missing')];
    save(deps.db, 'morning_huddle', WED, '07:00', huddleBody(WED));
    // Prepared the same minute: ordered by key. The later one comes last whatever its key.
    save(deps.db, 'rep_b', WED, '07:02', { n: 3 });
    save(deps.db, 'rep_a', WED, '07:02', { n: 5 });
    save(deps.db, 'rep_off', WED, '07:01', { n: 9 });
    save(deps.db, 'rep_missing', WED, '07:01', { n: 9 });
    // Yesterday's other report is not this morning's.
    save(deps.db, 'rep_a', TUE, '07:00', { n: 1 });
    const { reports, huddle } = extrasFor(deps, staff, input, kinds);
    expect(huddle?.key).toBe('morning_huddle');
    expect(reports).toEqual([
      { key: 'rep_a', name: 'A report', prepared_at: iso(WED, '07:02'), line: '5 patients waiting' },
      { key: 'rep_b', name: 'Treatment list', prepared_at: iso(WED, '07:02'), line: '3 patients waiting' },
    ]);
    // An earlier one goes first.
    save(deps.db, 'rep_b', WED, '07:01', { n: 3 });
    expect(extrasFor(deps, staff, input, kinds).reports.map((r) => r.key)).toEqual(['rep_b', 'rep_a']);
  });

  it('a push line that throws leaves its row out and is logged by class', () => {
    class LineError extends Error {
      override name = 'LineError';
    }
    const cap = captureLogger();
    const { deps, staff, input } = rig(cap.log);
    const broken: ReportKind = {
      ...kind('rep_a'),
      pushLine: () => {
        throw new LineError('Zephyrine Quillfeather is waiting');
      },
    };
    const kinds = [huddleReport as ReportKind, broken, kind('rep_b')];
    save(deps.db, 'rep_a', WED, '07:02', { n: 5 });
    save(deps.db, 'rep_b', WED, '07:03', { n: 3 });
    // The broken kind's row is out and the other's stays.
    expect(extrasFor(deps, staff, input, kinds).reports.map((r) => r.key)).toEqual(['rep_b']);
    expect(cap.lines().filter((l) => l.level === 40 && l.report === 'rep_a' && l.err_class === 'LineError')).toHaveLength(1);
    expect(cap.text()).not.toMatch(/Zephyrine|Quillfeather|waiting/);
  });
});
