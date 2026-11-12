import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, testAudience, testCadence, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { CadenceSettings } from '../contracts.js';
import { openPatientConversation, recordInbound } from '../conversations/core.js';
import { openDb, type Db } from '../db/index.js';
import { setClockForTests } from '../lib/clock.js';
import { checkRunExits, claimDue, getRun, startRun } from './runs.js';
import { insertWorkflow } from './store.js';
import type { AudienceMember, WorkflowRecord } from './types.js';

let t: TmpDb | null = null;
let other: Db | null = null;
afterEach(() => {
  other?.close();
  other = null;
  t?.cleanup();
  t = null;
  setClockForTests(null);
});

// Tuesday 2026-11-10 10:00 in Phoenix.
const T0 = Date.parse('2026-11-10T17:00:00.000Z');
let clockMs = T0;
const tick = (ms: number): void => {
  clockMs += ms;
};

function cadence(db: Db, key: string, settings: CadenceSettings): WorkflowRecord<CadenceSettings> {
  const wf = insertWorkflow(db, { key, name: key, description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, settings, { kind: 'system' });
  return { ...wf, settings };
}

const member = (id: string, ref = 'due:2026-11-10'): AudienceMember => ({
  subject_id: id,
  patient_id: id,
  conversation_id: null,
  audience_ref: ref,
  anchor: '2026-11-10',
  rank: 0,
  first_name: null,
  language: 'en',
});

const enrol = (db: Db, wf: WorkflowRecord, id: string): number =>
  startRun(db, wf.id, 'patient', member(id), { step_id: 's1', due_at: new Date(T0), passed_offset: null }, new Date(clockMs)) as number;

describe('workflow runs', () => {
  it('a claimed run is not claimable by a second claimer until its lease ends', () => {
    setClockForTests(() => clockMs);
    clockMs = T0;
    t = tmpDb();
    other = openDb(t.file);
    addCrmPatient(t.db, { id: 'p_lease', phone: '+16025550111' });
    const wf = cadence(t.db, 'wf_lease', testCadence());
    const id = enrol(t.db, wf, 'p_lease');
    expect(claimDue(t.db, wf.id, new Date(clockMs), 10, 'proc_a')).toEqual([id]);
    expect(claimDue(other, wf.id, new Date(clockMs), 10, 'proc_b')).toEqual([]);
    tick(119_000);
    expect(claimDue(other, wf.id, new Date(clockMs), 10, 'proc_b')).toEqual([]);
    tick(2_000); // 121 s after the claim: the lease has ended
    expect(claimDue(other, wf.id, new Date(clockMs), 10, 'proc_b')).toEqual([id]);
    expect(getRun(t.db, id)?.claimed_by).toBe('proc_b');
    // Not due yet: never claimed.
    t.db.prepare('UPDATE workflow_runs SET next_due_at = ?, claim_until = NULL WHERE id = ?').run(new Date(clockMs + 60_000).toISOString(), id);
    expect(claimDue(t.db, wf.id, new Date(clockMs), 10, 'proc_a')).toEqual([]);
  });

  it('exits: goal, no longer matching, opted out everywhere, replied; a reply without replied in exit_on starts the quiet period', () => {
    setClockForTests(() => clockMs);
    clockMs = T0;
    t = tmpDb();
    const db = t.db;
    const aud = testAudience();
    const ids = ['p_goal', 'p_gone', 'p_opt', 'p_reply', 'p_quiet', 'p_unsent'];
    ids.forEach((id, i) => addCrmPatient(db, { id, phone: `+160255501${String(20 + i)}`, contact_email: false }));
    const wf = cadence(db, 'wf_exits', testCadence());
    const quietWf = cadence(db, 'wf_quiet', testCadence({ exit_on: ['booked'] }));
    const run = Object.fromEntries(ids.map((id) => [id, enrol(db, id === 'p_quiet' ? quietWf : wf, id)]));
    const sentAt = new Date(T0).toISOString();
    db.prepare('UPDATE workflow_runs SET last_sent_at = ? WHERE subject_id != ?').run(sentAt, 'p_unsent');

    aud.state.goals.set('p_goal', { ref: 'appt_1', at: sentAt });
    aud.state.notMatching.add('p_gone');
    db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('sms', '+16025550122', ?)").run(sentAt);
    tick(3_600_000);
    for (const id of ['p_reply', 'p_quiet', 'p_unsent']) {
      const phone = db.prepare('SELECT phone FROM crm_patients WHERE id = ?').pluck().get(id) as string;
      openPatientConversation(db, { channel: 'sms', address: phone, patient_id: id }, { kind: 'system' });
      recordInbound(db, { channel: 'sms', address: phone, body: 'Thanks' });
    }
    const inboundAt = new Date(clockMs).toISOString();
    tick(60_000);
    const now = new Date(clockMs);
    const outcomes = ids.map((id) => checkRunExits(db, id === 'p_quiet' ? quietWf : wf, aud, run[id] as number, now));
    expect(outcomes).toEqual(['exited', 'exited', 'exited', 'exited', 'active', 'active']);
    const rows = ids.map((id) => getRun(db, run[id] as number));
    expect(rows.map((r) => [r?.state, r?.exit_reason, r?.goal])).toEqual([
      ['exited', 'booked', 'booked'],
      ['exited', 'not_eligible', null],
      ['exited', 'opted_out', null],
      ['exited', 'replied', null],
      ['active', null, null],
      ['active', null, null],
    ]);
    // The quiet period: the next step waits 3 days after the reply.
    expect(rows[4]?.replied_at).toBe(inboundAt);
    expect(rows[4]?.next_due_at).toBe(new Date(Date.parse(inboundAt) + 3 * 86_400_000).toISOString());
    // A run that has not sent cannot have replied.
    expect(rows[5]?.replied_at).toBeNull();
  });

  it('a goal-ended run frees its audience_ref for a later episode', () => {
    setClockForTests(() => clockMs);
    clockMs = T0;
    t = tmpDb();
    const aud = testAudience();
    addCrmPatient(t.db, { id: 'p_again', phone: '+16025550131' });
    const wf = cadence(t.db, 'wf_again', testCadence());
    const first = enrol(t.db, wf, 'p_again');
    // The same episode cannot start twice.
    expect(startRun(t.db, wf.id, 'patient', member('p_again'), { step_id: 's1', due_at: new Date(T0), passed_offset: null }, new Date(clockMs))).toBeNull();
    aud.state.goals.set('p_again', { ref: 'appt_9', at: new Date(T0).toISOString() });
    expect(checkRunExits(t.db, wf, aud, first, new Date(clockMs))).toBe('exited');
    expect(getRun(t.db, first)?.audience_ref).toBe(`due:2026-11-10#${first}`);
    const second = enrol(t.db, wf, 'p_again');
    expect(second).toBeGreaterThan(first);
  });
});
