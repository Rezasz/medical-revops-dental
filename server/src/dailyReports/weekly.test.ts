import { afterEach, describe, expect, it } from 'vitest';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { addCrmPatient, authCookie, buildTestApp, captureLogger, freezeClock, makeDeps, seedAgent, testCadence, type CapturedLog, type TestApp, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { PushMessage, PushRecipient, WeeklyBody } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { getPracticeProfile, savePracticeProfile } from '../practice/profile.js';
import { startRun } from '../workflows/runs.js';
import { createScheduler } from '../workflows/scheduler.js';
import { insertWorkflow } from '../workflows/store.js';
import { createReportEngine } from './engine.js';
import { REPORT_KINDS } from './kinds.js';
import { saveRun } from './store.js';
import { weeklyReport } from './weekly.js';

// Monday 2026-11-16 07:30 practice time (UTC-7, no daylight saving): the contract's time. The week it reports is Monday
// 11-09 to Sunday 11-15 (local midnight to local midnight, 07:00Z to 07:00Z), and the week before is 11-02 to 11-08.
const MON = '2026-11-16T14:30:00.000Z';
/** A Phoenix wall-clock time as the UTC instant the database stores ("HH:MM" or "HH:MM:SS"). */
const phx = (date: string, time: string): string => new Date(Date.parse(`${date}T${time.length === 5 ? `${time}:00` : time}.000Z`) + 7 * 3_600_000).toISOString();

let restore: (() => void) | undefined;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;
let app: TestApp | undefined;
let cap: CapturedLog;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  await app?.cleanup();
  app = undefined;
  restore?.();
  restore = undefined;
});

function rig(at = MON): { deps: TestDeps; db: Db; recallWf: number; treatmentWf: number } {
  restore = freezeClock(at);
  cap = captureLogger();
  made = makeDeps({ log: cap.log });
  const { deps } = made;
  createTeam(deps.db, { key: 'front_office', name: 'Front office' });
  upsertScenario(deps.db, ScenarioInput.parse({ key: 'hours', title: 'Hours, location and FAQ', when_applies: 'The patient asks when the practice is open.', steps: '1. Answer from the practice facts.', policy: 'auto', team_key: 'front_office' }));
  const wf = (key: string, name: string, kind: 'recall' | 'treatment'): number =>
    insertWorkflow(deps.db, { key, name, description: '', pattern: 'cadence', kind, status: 'on', seeded: false, banner: null }, testCadence(), { kind: 'system' }).id;
  return { deps, db: deps.db, recallWf: wf('recall', 'Six-month recall', 'recall'), treatmentWf: wf('treatment_followup', 'Treatment follow-up', 'treatment') };
}

type Rig = ReturnType<typeof rig>;
const build = async (r: Rig, at = MON): Promise<WeeklyBody> => (await weeklyReport.build(r.deps, new Date(at), new AbortController().signal)).body;

let seq = 0;
/** A conversation row: a patient thread, or an operations item of the given type. */
function conversation(r: Rig, o: { ops?: string; status?: string } = {}): number {
  seq += 1;
  const at = '2026-11-01T00:00:00.000Z';
  const sql = o.ops
    ? "INSERT INTO conversations (kind, ops_type, ops_ref, title, status, last_activity_at, created_at, updated_at) VALUES ('operations', ?, ?, 'Item', ?, ?, ?, ?)"
    : "INSERT INTO conversations (kind, channel, address, status, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', ?, ?, ?, ?, ?)";
  const args = o.ops ? [o.ops, `ref:${seq}`, o.status ?? 'open', at, at, at] : [`+16025550${String(200 + seq).slice(-3)}`, o.status ?? 'open', at, at, at];
  return Number(r.db.prepare(sql).run(...args).lastInsertRowid);
}
const event = (r: Rig, conv: number, type: string, at: string, detail: object, actor = 'system'): void => {
  r.db.prepare('INSERT INTO conversation_events (conversation_id, at, actor_kind, type, detail) VALUES (?, ?, ?, ?, ?)').run(conv, at, actor, type, JSON.stringify(detail));
};
const message = (r: Rig, conv: number, direction: 'in' | 'out', author: 'patient' | 'assistant' | 'business_phone', at: string): void => {
  r.db
    .prepare('INSERT INTO conversation_messages (conversation_id, kind, direction, author_kind, body, delivery, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(conv, 'message', direction, author, 'text', direction === 'out' ? 'sent' : null, at, at);
};
const plan = (r: Rig, id: string, created: string, status: 'proposed' | 'scheduled'): void => {
  addCrmPatient(r.db, { id: `pt_${id}`, phone: `+16025550${String(300 + ++seq).slice(-3)}` });
  r.db
    .prepare('INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, `pt_${id}`, created, 'open', JSON.stringify([{ id: 'i1', cdt_code: 'D2740', description: 'Crown', tooth: '8', priority: 'A', fee_cents: 120_000, status }]), MON);
};
const arRun = (r: Rig, day: string, total: number): void => {
  saveRun(r.db, { key: 'ar_aging', day, prepared_at: `${day}T13:00:00.000Z`, ms: 5, body: { as_of: day, buckets: [], total_cents: total, oldest: [] }, sources: [], demo_night: false });
};

describe('the weekly summary', () => {
  it('each figure counts the seven days before Monday and the week before', async () => {
    const r = rig();

    // Handled: a conversation counts when the patient wrote in the week; the assistant "handled" it alone when only it answered.
    const w1 = conversation(r);
    message(r, w1, 'in', 'patient', phx('2026-11-10', '09:00'));
    message(r, w1, 'out', 'assistant', phx('2026-11-10', '09:01'));
    const w2 = conversation(r);
    message(r, w2, 'in', 'patient', phx('2026-11-11', '09:00'));
    message(r, w2, 'out', 'business_phone', phx('2026-11-11', '09:05'));
    const w3 = conversation(r);
    message(r, w3, 'in', 'patient', phx('2026-11-15', '23:59:59'));
    // Monday 00:00 is the report's own day: not in the week. Sunday 23:59:59 of the week before is not in it either.
    const e1 = conversation(r);
    message(r, e1, 'in', 'patient', phx('2026-11-16', '00:00'));
    message(r, e1, 'out', 'assistant', phx('2026-11-16', '00:01'));
    const p1 = conversation(r);
    message(r, p1, 'in', 'patient', phx('2026-11-04', '09:00'));
    message(r, p1, 'out', 'assistant', phx('2026-11-04', '09:01'));
    const p2 = conversation(r);
    message(r, p2, 'in', 'patient', phx('2026-11-08', '23:59:59'));

    // Booked: every `visit_booked`; "by the assistant" only an assistant or workflow actor; by_via in words.
    const b = conversation(r);
    const booked = (at: string, actor: string, via?: string): void => event(r, b, 'visit_booked', at, { appointment_id: 'a_1', ...(via ? { via } : {}) }, actor);
    booked(phx('2026-11-10', '10:00'), 'workflow', 'wf:recall');
    booked(phx('2026-11-11', '10:00'), 'workflow', 'wf:recall');
    booked(phx('2026-11-12', '10:00'), 'assistant', 'hours');
    booked(phx('2026-11-13', '10:00'), 'assistant', 'cancellation_fill');
    booked(phx('2026-11-14', '10:00'), 'staff');
    booked(phx('2026-11-14', '11:00'), 'assistant');
    booked(phx('2026-11-16', '00:00'), 'assistant', 'hours');
    booked(phx('2026-11-03', '10:00'), 'assistant', 'hours');
    booked(phx('2026-11-04', '10:00'), 'staff');

    // Workflows: the cadences' results inside the week, whatever happened after it.
    const run = startRun(r.db, r.recallWf, 'patient', { subject_id: 'p_w', patient_id: 'p_w', conversation_id: null, audience_ref: 'recall', anchor: '2026-11-01', rank: 0, first_name: 'Quill', language: 'en' }, { step_id: 's1', due_at: new Date(MON), passed_offset: null }, new Date(MON)) as number;
    const step = (id: string, at: string): void => {
      r.db.prepare("INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, ?, 1, 1, 'message', 'sms', ?, 'sent', ?)").run(run, id, `wf:${run}:${id}`, at);
    };
    step('s1', phx('2026-11-10', '10:00'));
    step('s2', phx('2026-11-11', '10:00'));
    step('s3', phx('2026-11-16', '01:00'));
    step('s0', phx('2026-11-04', '10:00'));
    r.db.prepare("UPDATE workflow_runs SET replied_at = ?, goal = 'booked', goal_at = ? WHERE id = ?").run(phx('2026-11-11', '12:00'), phx('2026-11-12', '12:00'), run);

    // Treatment: plans created in the week; the one created on Monday is not.
    plan(r, 'tp_w1', '2026-11-09', 'scheduled');
    plan(r, 'tp_w2', '2026-11-12', 'proposed');
    plan(r, 'tp_w3', '2026-11-15', 'proposed');
    plan(r, 'tp_mon', '2026-11-16', 'scheduled');
    plan(r, 'tp_p1', '2026-11-08', 'scheduled');
    plan(r, 'tp_p2', '2026-11-02', 'scheduled');
    plan(r, 'tp_old', '2026-11-01', 'scheduled');

    // AR: the last of the week's reports, and its change since the first.
    arRun(r, '2026-11-09', 100_000);
    arRun(r, '2026-11-11', 110_000);
    arRun(r, '2026-11-13', 130_000);
    arRun(r, '2026-11-16', 999_999);
    arRun(r, '2026-11-03', 80_000);
    arRun(r, '2026-11-06', 90_000);

    // Exceptions: raised, cleared (an event with an outcome and no action), and the items open now.
    const open1 = conversation(r, { ops: 'exc_eligibility' });
    const open2 = conversation(r, { ops: 'exc_eligibility' });
    const done = conversation(r, { ops: 'exc_eligibility', status: 'resolved' });
    conversation(r, { ops: 'workflow_task' });
    const raised = (conv: number, at: string): void => event(r, conv, 'exception', at, { check: 'eligibility', outcome: 'raised', reason: 'failed' });
    raised(open1, phx('2026-11-10', '08:00'));
    raised(open2, phx('2026-11-11', '08:00'));
    raised(done, phx('2026-11-10', '08:00'));
    raised(done, phx('2026-11-16', '00:00'));
    event(r, done, 'exception', phx('2026-11-12', '08:00'), { check: 'eligibility', action: 'recheck', outcome: 'rechecked_ok' });
    event(r, done, 'exception', phx('2026-11-13', '08:00'), { check: 'eligibility', outcome: 'verified' });
    raised(done, phx('2026-11-01', '08:00'));
    raised(done, phx('2026-11-02', '08:00'));
    raised(done, phx('2026-11-03', '08:00'));
    raised(done, phx('2026-11-05', '08:00'));
    event(r, done, 'exception', phx('2026-11-06', '08:00'), { check: 'eligibility', outcome: 'verified' });

    // Promises: due in the week (a promise written twice counts once), kept unless a breach followed it.
    const due = (conv: number, dueAt: string, type = 'promise'): void => event(r, conv, type, phx('2026-11-01', '08:00'), { kind: 'first_reply', due_at: dueAt });
    const q1 = conversation(r);
    const q2 = conversation(r);
    const q3 = conversation(r);
    const q6 = conversation(r);
    due(q1, phx('2026-11-10', '13:00'));
    event(r, q1, 'promise_breached', phx('2026-11-10', '13:01'), { kind: 'first_reply' });
    due(q2, phx('2026-11-11', '13:00'));
    due(q3, phx('2026-11-12', '13:00'));
    due(q3, phx('2026-11-12', '13:00'), 'promise_set');
    due(q3, phx('2026-11-12', '13:00'));
    event(r, q3, 'promise', phx('2026-11-02', '08:00'), { kind: null });
    // Due at 23:59:50 on Sunday, missed a few seconds into Monday: still that week's.
    due(q6, phx('2026-11-15', '23:59:50'));
    event(r, q6, 'promise_breached', phx('2026-11-16', '00:00:20'), { kind: 'first_reply' });
    due(conversation(r), phx('2026-11-16', '01:00'));
    // The week before.
    const x1 = conversation(r);
    due(x1, phx('2026-11-04', '13:00'));
    event(r, x1, 'promise_breached', phx('2026-11-04', '13:02'), { kind: 'first_reply' });
    due(conversation(r), phx('2026-11-05', '13:00'));
    due(conversation(r), phx('2026-11-06', '13:00'));

    // Opt-outs: new rows in the week.
    const optOut = (address: string, at: string): void => {
      r.db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('sms', ?, ?)").run(address, at);
    };
    optOut('+16025550401', phx('2026-11-10', '10:00'));
    optOut('+16025550402', phx('2026-11-15', '23:59:59'));
    optOut('+16025550403', phx('2026-11-16', '00:00'));
    optOut('+16025550404', phx('2026-11-04', '10:00'));

    const body = await build(r);
    expect([body.from, body.to]).toEqual(['2026-11-09', '2026-11-15']);
    expect(body.handled).toEqual({ conversations: 3, by_assistant: 1 });
    expect(body.booked).toEqual({
      total: 6,
      by_assistant: 5,
      by_via: [
        { label: 'Six-month recall', count: 2 },
        { label: 'Hours, location and FAQ', count: 1 },
        { label: 'Other', count: 1 },
        { label: 'Waitlist', count: 1 },
      ],
    });
    expect(body.workflows).toEqual([
      { key: 'recall', name: 'Six-month recall', sent: 2, replied: 1, booked: 1 },
      { key: 'treatment_followup', name: 'Treatment follow-up', sent: 0, replied: 0, booked: 0 },
    ]);
    expect(body.treatment).toEqual({ presented: 3, scheduled: 1 });
    expect(body.ar).toEqual({ total_cents: 130_000, change_cents: 30_000 });
    expect(body.exceptions).toEqual({ raised: 3, cleared: 1, open: 2 });
    expect(body.promises).toEqual({ due: 4, kept: 2 });
    expect(body.opt_outs).toBe(2);

    // The week before, by the same rules (its open count is what was open when it ended: four raised, one cleared).
    expect(body.previous).toEqual({
      handled: { conversations: 2, by_assistant: 1 },
      booked: { total: 2, by_assistant: 1, by_via: [{ label: 'Hours, location and FAQ', count: 1 }] },
      workflows: [
        { key: 'recall', name: 'Six-month recall', sent: 1, replied: 0, booked: 0 },
        { key: 'treatment_followup', name: 'Treatment follow-up', sent: 0, replied: 0, booked: 0 },
      ],
      treatment: { presented: 2, scheduled: 2 },
      ar: { total_cents: 90_000, change_cents: 10_000 },
      exceptions: { raised: 3, cleared: 1, open: 3 },
      promises: { due: 3, kept: 2 },
      opt_outs: 1,
    });

    // Prepared on a Wednesday ("Prepare now"), it is the same Monday's week.
    expect(await build(r, '2026-11-18T14:30:00.000Z')).toMatchObject({ from: '2026-11-09', to: '2026-11-15', handled: { conversations: 3, by_assistant: 1 } });
    // Counts only in the log: the key, the day and the numbers.
    expect(cap.lines().find((l) => l.msg === 'weekly summary built')).toMatchObject({ workflow: 'weekly_summary', day: '2026-11-16', from: '2026-11-09', to: '2026-11-15', conversations: 3, booked: 6 });
  });

  it('with nothing before it there is no previous week, and no AR reports means null', async () => {
    const r = rig();
    const w = conversation(r);
    message(r, w, 'in', 'patient', phx('2026-11-10', '09:00'));
    const body = await build(r);
    expect(body.previous).toBeNull();
    expect(body.ar).toEqual({ total_cents: null, change_cents: null });
    expect(body.handled).toEqual({ conversations: 1, by_assistant: 0 });
    expect(body.booked).toEqual({ total: 0, by_assistant: 0, by_via: [] });
  });

  it('the push line carries counts only', async () => {
    const r = rig();
    const body: WeeklyBody = {
      from: '2026-11-09',
      to: '2026-11-15',
      handled: { conversations: 214, by_assistant: 173 },
      booked: { total: 37, by_assistant: 21, by_via: [{ label: 'Zephyrine Quillfeather recall', count: 12 }] },
      workflows: [{ key: 'recall', name: 'Zephyrine recall', sent: 90_000, replied: 30, booked: 12 }],
      treatment: { presented: 12, scheduled: 4 },
      ar: { total_cents: 12_400_000, change_cents: 1_240_000 },
      exceptions: { raised: 9, cleared: 8, open: 2 },
      promises: { due: 80, kept: 75 },
      opt_outs: 3,
      previous: null,
    };
    const line = weeklyReport.pushLine(weeklyReport.named(r.db, body));
    expect(line).toBe('Last week: 214 conversations, 81% by the assistant, 37 booked');
    expect(line).not.toMatch(/\$|\d{5,}|Zephyrine|Quillfeather/);
    // No conversations: no division by zero.
    expect(weeklyReport.pushLine({ ...body, handled: { conversations: 0, by_assistant: 0 } })).toBe('Last week: 0 conversations, 0% by the assistant, 37 booked');
  });

  it('staff get 403 for the weekly summary; admins read it', async () => {
    restore = freezeClock(MON);
    app = await buildTestApp();
    const settings = { team_key: null, at: '07:30', days: ['mon'], push: 'on' };
    insertWorkflow(app.db, { key: 'weekly_summary', name: 'Weekly summary', description: '', pattern: 'report', kind: null, status: 'on', seeded: false, banner: null }, settings as never, { kind: 'system' });
    expect(REPORT_KINDS.map((k) => k.key)).toContain('weekly_summary');
    const admin = seedAgent(app.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
    const staff = seedAgent(app.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
    const cookies = {
      owner: authCookie(app.app, app.db, { kind: 'owner' }),
      admin: authCookie(app.app, app.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
      staff: authCookie(app.app, app.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
    };
    let ip = 0;
    const call = async (method: 'GET' | 'POST', url: string, who?: keyof typeof cookies): Promise<{ status: number; body: Record<string, unknown> }> => {
      ip += 1;
      const res = await app?.app.inject({ method, url, headers: who ? { cookie: cookies[who] } : {}, remoteAddress: `10.52.0.${ip}` });
      return { status: res?.statusCode ?? 0, body: res?.body ? (JSON.parse(res.body) as Record<string, unknown>) : {} };
    };
    expect((await call('POST', '/api/daily-reports/weekly_summary/run', 'admin')).status).toBe(200);
    for (const url of ['/api/daily-reports/weekly_summary/latest', '/api/daily-reports/weekly_summary?day=2026-11-16', '/api/daily-reports/weekly_summary/days']) {
      expect((await call('GET', url)).status, `signed out ${url}`).toBe(401);
      const refused = await call('GET', url, 'staff');
      expect([refused.status, refused.body], url).toEqual([403, { error: 'forbidden' }]);
      for (const who of ['admin', 'owner'] as const) expect((await call('GET', url, who)).status, `${who} ${url}`).toBe(200);
    }
    const latest = (await call('GET', '/api/daily-reports/weekly_summary/latest', 'admin')).body;
    expect(latest.report).toMatchObject({ key: 'weekly_summary', day: '2026-11-16', team: null, body: { from: '2026-11-09', to: '2026-11-15' } });
    // Staff cannot prepare one either.
    expect((await call('POST', '/api/daily-reports/weekly_summary/run', 'staff')).status).toBe(403);
  });

  it('prepared Monday 07:30 only', async () => {
    restore = freezeClock(MON);
    cap = captureLogger();
    made = makeDeps({ log: cap.log });
    const { deps } = made;
    const sent: { to: PushRecipient; msg: PushMessage }[] = [];
    deps.notifier = {
      sent,
      async notify(to: PushRecipient, msg: PushMessage) {
        sent.push({ to, msg });
        return 1;
      },
    } as TestDeps['notifier'];
    insertWorkflow(deps.db, { key: 'weekly_summary', name: 'Weekly summary', description: '', pattern: 'report', kind: null, status: 'on', seeded: false, banner: null }, { team_key: null, at: '07:30', days: ['mon'], push: 'on' } as never, { kind: 'system' });
    const profile = getPracticeProfile(deps.db);
    savePracticeProfile(deps.db, { ...profile, hours: { ...profile.hours, sat: { open: '08:00', close: '12:00' } }, holidays: ['2026-11-30'] });
    const scheduler = createScheduler(deps, { engines: [createReportEngine([weeklyReport])] });
    const days = (): string[] => (deps.db.prepare("SELECT day FROM report_runs WHERE workflow_key = 'weekly_summary' ORDER BY day").pluck().all() as string[]);
    const tickAt = async (date: string, time: string): Promise<void> => {
      restore?.();
      restore = freezeClock(phx(date, time));
      await scheduler.tick();
    };

    await tickAt('2026-11-16', '07:29');
    expect(days()).toEqual([]); // Monday, but not yet 07:30
    await tickAt('2026-11-16', '07:30');
    expect(days()).toEqual(['2026-11-16']);
    await tickAt('2026-11-16', '07:45');
    expect(days()).toEqual(['2026-11-16']); // once
    // Every other day of that week, Saturday included (the practice opens it here): nothing.
    for (const d of ['17', '18', '19', '20', '21']) await tickAt(`2026-11-${d}`, '07:30');
    expect(days()).toEqual(['2026-11-16']);
    await tickAt('2026-11-23', '07:30');
    expect(days()).toEqual(['2026-11-16', '2026-11-23']);
    // A Monday the practice takes off: no weekly summary that week (the engine's rule for every report).
    await tickAt('2026-11-30', '07:30');
    await tickAt('2026-12-01', '07:30');
    expect(days()).toEqual(['2026-11-16', '2026-11-23']);

    // It went to the admins, once per prepared Monday, with counts only.
    expect(sent.map((s) => [s.to, s.msg.tag, s.msg.url])).toEqual([
      [{ role: 'admin' }, 'report:weekly_summary', '/today'],
      [{ role: 'admin' }, 'report:weekly_summary', '/today'],
    ]);
    expect(sent[0]?.msg.body).toMatch(/^Last week: \d+ conversations, \d+% by the assistant, \d+ booked$/);
  });
});
