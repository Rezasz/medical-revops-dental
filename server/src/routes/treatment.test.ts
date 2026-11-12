import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, testCadence, type CapturedLog, type TestApp } from '../../test/helpers.js';
import type { TreatmentFunnel, TreatmentOpenItem } from '../contracts.js';
import { listEvents } from '../conversations/core.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { getRun, startRun } from '../workflows/runs.js';
import { insertWorkflow } from '../workflows/store.js';

// Tuesday 2026-11-10 10:00 in Phoenix.
const NOW = '2026-11-10T17:00:00.000Z';
const TODAY = '2026-11-10';
const plusDays = (n: number): string => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let t: TestApp | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  restore?.();
  restore = undefined;
});

let ipSeq = 0;
const freshIp = (): string => `10.49.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

type Priority = 'A' | 'B' | 'C';
async function rig(log?: CapturedLog) {
  restore = freezeClock(NOW);
  t = await buildTestApp(log ? { log: log.log } : {});
  const app = t;
  seedAtlanticSetup(app.db);
  const admin = seedAgent(app.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(app.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  const cookies = {
    owner: authCookie(app.app, app.db, { kind: 'owner' }),
    admin: authCookie(app.app, app.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    member: authCookie(app.app, app.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
  const wf = insertWorkflow(
    app.db,
    { key: 'treatment_followup', name: 'Treatment follow-up', description: '', pattern: 'cadence', kind: 'treatment', status: 'on', seeded: true, banner: null },
    testCadence({ audience: { key: 'treatment_unscheduled', params: {} }, exit_on: ['treatment_scheduled'] }),
    { kind: 'system' },
  );
  const call = async <T = Record<string, unknown>>(method: 'GET' | 'POST', url: string, cookie?: string, payload?: unknown): Promise<{ status: number; body: T; raw: string }> => {
    const res = await app.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload !== undefined ? { payload: payload as object } : {}), remoteAddress: freshIp() });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : {}) as T, raw: res.body };
  };
  let phone = 10;
  /** An invented patient with an open plan of the given priority and an active run on it. */
  const enrol = (id: string, priority: Priority, o: { due?: string; rank?: number; first?: string } = {}): { patient: string; plan: string; run: number } => {
    phone += 1;
    addCrmPatient(app.db, { id, first_name: o.first ?? 'Quill', phone: `+160255505${phone}` });
    const plan = `plan_${id}`;
    app.db
      .prepare('INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(plan, id, '2026-11-01', 'open', JSON.stringify([{ id: `${id}_1`, cdt_code: 'D2740', description: 'Crown', tooth: '8', priority, fee_cents: 100000, status: 'proposed' }]), NOW);
    const run = startRun(
      app.db,
      wf.id,
      'patient',
      { subject_id: id, patient_id: id, conversation_id: null, audience_ref: `plan:${plan}`, anchor: '2026-11-01', rank: o.rank ?? { A: 0, B: 1, C: 2 }[priority], first_name: 'Quill', language: 'en' },
      { step_id: 's1', due_at: new Date(o.due ?? '2026-11-12T17:00:00.000Z'), passed_offset: 0 },
      new Date(NOW),
    ) as number;
    return { patient: id, plan, run };
  };
  return { app, cookies, call, enrol, admin, member };
}

const reasonRows = (app: TestApp) => app.db.prepare('SELECT patient_id, plan_id, reason, follow_up_on, source, actor_kind, actor_id, run_id FROM treatment_reasons ORDER BY id').all();

describe('the treatment routes', () => {
  it('any signed-in user reads and records; signed-out 401; another patient\'s plan is 404', async () => {
    const r = await rig();
    const mine = r.enrol('p_mine', 'A');
    const theirs = r.enrol('p_theirs', 'B');

    // Signed out: 401 on all three, and nothing written.
    for (const [method, url, payload] of [
      ['GET', '/api/treatment/funnel', undefined],
      ['GET', '/api/treatment/open', undefined],
      ['POST', '/api/treatment/reasons', { patient_id: mine.patient, plan_id: mine.plan, reason: 'timing' }],
    ] as const) {
      const res = await r.call(method, url, undefined, payload);
      expect(res.status, `${method} ${url}`).toBe(401);
      expect(res.body).toEqual({ error: 'unauthorized' });
    }
    expect(reasonRows(r.app)).toEqual([]);

    // The owner, an admin and staff may all read and record.
    for (const [who, cookie] of Object.entries(r.cookies)) {
      expect((await r.call('GET', '/api/treatment/funnel', cookie)).status, who).toBe(200);
      expect((await r.call('GET', '/api/treatment/open', cookie)).status, who).toBe(200);
    }
    const ok = await r.call<{ item: TreatmentOpenItem }>('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: mine.patient, plan_id: mine.plan, reason: 'timing' });
    expect(ok.status).toBe(200);
    expect(ok.body.item).toMatchObject({ run_id: mine.run, patient_id: 'p_mine', plan_id: mine.plan, priority: 'A', reason: 'timing', reason_at: NOW, follow_up_on: null, name: 'Quill Testperson' });
    expect((await r.call('POST', '/api/treatment/reasons', r.cookies.admin, { patient_id: mine.patient, plan_id: mine.plan, reason: 'insurance' })).status).toBe(200);
    expect((await r.call('POST', '/api/treatment/reasons', r.cookies.owner, { patient_id: theirs.patient, plan_id: theirs.plan, reason: 'second_opinion' })).status).toBe(200);
    // Each is recorded as the person who did it.
    expect(reasonRows(r.app)).toEqual([
      expect.objectContaining({ patient_id: 'p_mine', reason: 'timing', source: 'staff', actor_kind: 'staff', actor_id: r.member.id, run_id: mine.run }),
      expect.objectContaining({ patient_id: 'p_mine', reason: 'insurance', source: 'staff', actor_kind: 'staff', actor_id: r.admin.id }),
      expect.objectContaining({ patient_id: 'p_theirs', reason: 'second_opinion', source: 'staff', actor_kind: 'break_glass', actor_id: null }),
    ]);

    // A plan that is not that patient's is 404 no_plan, whoever asks, and nothing changes: not the row, not the run.
    const before = reasonRows(r.app).length;
    const stranger = r.enrol('p_stranger', 'A');
    for (const body of [
      { patient_id: mine.patient, plan_id: stranger.plan, reason: 'cost' },
      { patient_id: 'p_nobody', plan_id: stranger.plan, reason: 'cost' },
      { patient_id: stranger.patient, plan_id: 'plan_nope', reason: 'cost' },
    ]) {
      const res = await r.call('POST', '/api/treatment/reasons', r.cookies.member, body);
      expect(res.status, JSON.stringify(body)).toBe(404);
      expect(res.body).toEqual({ error: 'no_plan' });
    }
    expect(reasonRows(r.app)).toHaveLength(before);
    expect(getRun(r.app.db, stranger.run)?.state).toBe('active');
    // Only the insurance and second-opinion reasons opened a task; the stranger's plan opened none.
    expect(r.app.db.prepare("SELECT COUNT(*) FROM conversations WHERE ops_type = 'treatment_reason'").pluck().get()).toBe(2);
  });

  it('records the next action as the assistant would, and never messages the patient', async () => {
    const r = await rig();
    const cost = r.enrol('p_cost', 'A');
    const fear = r.enrol('p_fear', 'A');
    const family = r.enrol('p_family', 'B');
    expect((await r.call('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: cost.patient, plan_id: cost.plan, reason: 'cost' })).status).toBe(200);
    expect((await r.call('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: fear.patient, plan_id: fear.plan, reason: 'fear' })).status).toBe(200);
    const spouse = await r.call<{ item: TreatmentOpenItem }>('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: family.patient, plan_id: family.plan, reason: 'spouse', follow_up_on: plusDays(4) });
    expect(spouse.body.item).toMatchObject({ reason: 'spouse', follow_up_on: plusDays(4) });

    // A task for the right team, the run handed off or moved, the staff member on the event.
    expect(getRun(r.app.db, cost.run)).toMatchObject({ state: 'exited', exit_reason: 'handed_off' });
    expect(getRun(r.app.db, fear.run)?.state).toBe('active');
    expect(getRun(r.app.db, family.run)).toMatchObject({ state: 'active', next_due_at: `${plusDays(4)}T17:00:00.000Z` });
    const tasks = r.app.db.prepare("SELECT c.id, c.title, t.key AS team FROM conversations c JOIN teams t ON t.id = c.team_id WHERE c.ops_type = 'treatment_reason' ORDER BY c.id").all() as { id: number; title: string; team: string }[];
    expect(tasks.map((x) => [x.team, x.title])).toEqual([['billing', 'Treatment follow-up: cost question'], ['clinical', 'Treatment follow-up: patient is anxious']]);
    expect(listEvents(r.app.db, tasks[0]!.id).filter((e) => e.type === 'treatment_reason').map((e) => [e.detail, e.actor_kind, e.actor_id])).toEqual([[{ reason: 'cost' }, 'staff', r.member.id]]);

    // Fear by staff is a task and a row: the reassuring text is the assistant's `say`, never sent from here. No message of any kind went out.
    expect(r.app.db.prepare("SELECT COUNT(*) FROM conversation_messages WHERE direction = 'out'").pluck().get()).toBe(0);
    expect(r.app.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get()).toBe(0);
  });

  it('a follow-up date is needed for family and wait, within 90 and 365 days, and the error names the field only', async () => {
    const r = await rig();
    const e = r.enrol('p_date', 'A');
    const post = (body: Record<string, unknown>) => r.call<{ error: string; message?: string }>('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: e.patient, plan_id: e.plan, ...body });
    for (const body of [{ reason: 'spouse' }, { reason: 'spouse', follow_up_on: plusDays(91) }, { reason: 'wait', follow_up_on: plusDays(366) }, { reason: 'wait', follow_up_on: 'SECRET-LOOKING-VALUE' }, { reason: 'spouse', follow_up_on: TODAY }]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toEqual({ error: 'invalid_request', message: 'invalid: follow_up_on' });
      expect(res.raw).not.toContain('SECRET-LOOKING-VALUE');
      expect(res.raw).not.toContain(plusDays(91));
    }
    expect(reasonRows(r.app)).toEqual([]);
    expect((await post({ reason: 'spouse', follow_up_on: plusDays(90) })).status).toBe(200);
    expect((await post({ reason: 'wait', follow_up_on: plusDays(365) })).status).toBe(200);
    expect(reasonRows(r.app).map((x) => (x as { follow_up_on: string }).follow_up_on)).toEqual([plusDays(90), plusDays(365)]);
  });

  it('bodies are strict and the answer names fields, never values', async () => {
    const r = await rig();
    const e = r.enrol('p_strict', 'A');
    const base = { patient_id: e.patient, plan_id: e.plan, reason: 'timing' };
    const cases: [Record<string, unknown>, string][] = [
      [{ ...base, extra: 'Quill Testperson' }, 'body'],
      [{ ...base, reason: 'no_response' }, 'reason'],
      [{ ...base, reason: 'because' }, 'reason'],
      [{ ...base, patient_id: 12 }, 'patient_id'],
      [{ ...base, plan_id: '' }, 'plan_id'],
      [{ patient_id: e.patient, plan_id: e.plan }, 'reason'],
      [{ ...base, follow_up_on: 5 }, 'follow_up_on'],
    ];
    for (const [body, names] of cases) {
      const res = await r.call<{ error: string; message: string }>('POST', '/api/treatment/reasons', r.cookies.member, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toEqual({ error: 'invalid_request', message: `invalid: ${names}` });
      expect(res.raw).not.toContain('Quill');
    }
    // No body at all, and an unparseable one.
    expect((await r.call('POST', '/api/treatment/reasons', r.cookies.member)).status).toBe(400);
    expect(reasonRows(r.app)).toEqual([]);
  });

  it('the funnel takes 30, 90 (the default) or 180 days and a priority, and refuses anything else', async () => {
    const r = await rig();
    r.enrol('p_f1', 'A');
    r.enrol('p_f2', 'B');
    const get = (q: string) => r.call<{ funnel: TreatmentFunnel; error?: string; message?: string }>('GET', `/api/treatment/funnel${q}`, r.cookies.member);
    const stages = (f: TreatmentFunnel) => Object.fromEntries(f.stages.map((s) => [s.key, s.count]));

    const dflt = await get('');
    expect(dflt.status).toBe(200);
    expect(dflt.body.funnel).toMatchObject({ days: 90, priority: null });
    expect(stages(dflt.body.funnel)).toEqual({ presented: 2, contacted: 0, replied: 0, reason: 0, scheduled: 0, completed: 0 });
    expect((await get('?days=30')).body.funnel.days).toBe(30);
    expect((await get('?days=180')).body.funnel.days).toBe(180);
    const a = await get('?days=90&priority=A');
    expect(a.body.funnel).toMatchObject({ days: 90, priority: 'A' });
    expect(stages(a.body.funnel).presented).toBe(1);

    for (const [q, names] of [['?days=45', 'days'], ['?days=0', 'days'], ['?days=abc', 'days'], ['?days=', 'days'], ['?days=90x', 'days'], ['?days=-30', 'days'], ['?priority=D', 'priority'], ['?priority=a', 'priority'], ['?priority=', 'priority'], ['?days=7&priority=Z', 'days, priority'], ['?nope=1', 'query']] as const) {
      const res = await get(q);
      expect(res.status, q).toBe(400);
      expect(res.body, q).toEqual({ error: 'invalid_request', message: `invalid: ${names}` });
    }
  });

  it('the open list is the active runs, best priority first and then soonest due, at most 50, with the latest reason', async () => {
    const r = await rig();
    r.enrol('p_b_late', 'B', { due: '2026-11-20T17:00:00.000Z' });
    r.enrol('p_b_soon', 'B', { due: '2026-11-11T17:00:00.000Z' });
    r.enrol('p_a_late', 'A', { due: '2026-11-19T17:00:00.000Z' });
    const a2 = r.enrol('p_a_soon', 'A', { due: '2026-11-12T17:00:00.000Z' });
    r.enrol('p_c', 'C', { due: '2026-11-10T17:00:00.000Z' });
    const open = async () => (await r.call<{ items: TreatmentOpenItem[] }>('GET', '/api/treatment/open', r.cookies.member)).body.items;
    expect((await open()).map((i) => i.patient_id)).toEqual(['p_a_soon', 'p_a_late', 'p_b_soon', 'p_b_late', 'p_c']);
    expect((await open())[0]).toEqual({ run_id: a2.run, patient_id: 'p_a_soon', name: 'Quill Testperson', plan_id: a2.plan, priority: 'A', step_label: 'Day 0', reason: null, reason_at: null, follow_up_on: null });

    // A reason shows on its row; a run that ended is no longer waiting.
    await r.call('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: 'p_a_late', plan_id: 'plan_p_a_late', reason: 'timing' });
    await r.call('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: 'p_c', plan_id: 'plan_p_c', reason: 'cost' });
    const after = await open();
    expect(after.map((i) => [i.patient_id, i.reason])).toEqual([['p_a_soon', null], ['p_a_late', 'timing'], ['p_b_soon', null], ['p_b_late', null]]);

    // At most 50.
    for (let i = 0; i < 52; i += 1) r.enrol(`p_many_${i}`, 'C');
    expect((await open()).length).toBe(50);
  });

  it('logs carry ids and reason keys only: no name, date or text', async () => {
    const log = captureLogger();
    const r = await rig(log);
    const e = r.enrol('p_log', 'A', { first: 'Zephyrine' });
    const date = plusDays(11);
    await r.call('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: e.patient, plan_id: e.plan, reason: 'wait', follow_up_on: date });
    await r.call('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: e.patient, plan_id: 'plan_nope', reason: 'cost', follow_up_on: date });
    await r.call('POST', '/api/treatment/reasons', r.cookies.member, { patient_id: e.patient, plan_id: e.plan, reason: 'wait', follow_up_on: 'not-a-date' });
    expect(log.text()).not.toContain('Zephyrine');
    expect(log.text()).not.toContain('Testperson');
    expect(log.text()).not.toContain(date);
    expect(log.text()).not.toContain('not-a-date');
    expect(log.lines().filter((l) => l.msg === 'treatment reason')).toEqual([expect.objectContaining({ plan_id: e.plan, reason: 'wait', source: 'staff', next: 'defer' })]);
    // No audit entry carries the date either.
    expect(JSON.stringify(r.app.db.prepare('SELECT detail FROM audit_log').all())).not.toContain(date);
  });
});
