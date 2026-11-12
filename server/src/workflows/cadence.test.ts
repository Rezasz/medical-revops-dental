import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, captureLogger, makeDeps, testAudience, testCadence, testEnv, type CapturedLog, type TestDeps } from '../../test/helpers.js';
import type { ChannelRegistry } from '../channels/registry.js';
import { ChannelError, type ChannelProvider } from '../channels/types.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import { PRACTICE_TIME_ZONE, type CadenceSettings, type CadenceStep } from '../contracts.js';
import { getConversation, openPatientConversation, recordInbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { sendThroughGate, setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { enrolment } from './cadence.js';
import { deferRun, pauseRun, resumeRun } from './runs.js';
import { createScheduler } from './scheduler.js';
import { getWorkflow, insertWorkflow, saveSettings } from './store.js';
import type { AudienceDef } from './types.js';

const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const TODAY = '2026-11-10'; // a Tuesday: the window is 08:00–19:00
let clockMs = phx(TODAY, '10:00');
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  deps: TestDeps;
  db: Db;
  mocks: RunningMocks;
  log: CapturedLog;
  aud: ReturnType<typeof testAudience>;
}

async function rig(o: { at?: number; audience?: Partial<AudienceDef> } = {}): Promise<Rig> {
  clockMs = o.at ?? phx(TODAY, '10:00');
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [messagingModule] });
  cleanups.push(() => mocks.close());
  const secret = (n: string): string => mocks.ctx.secret(n);
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_SMS_API_KEY: secret('MOCK_SMS_API_KEY'),
    MOCK_SMS_WEBHOOK_SECRET: secret('MOCK_SMS_WEBHOOK_SECRET'),
    MOCK_EMAIL_API_KEY: secret('MOCK_EMAIL_API_KEY'),
    MOCK_EMAIL_WEBHOOK_SECRET: secret('MOCK_EMAIL_WEBHOOK_SECRET'),
  });
  const log = captureLogger();
  const { deps, tmp } = makeDeps({ env, log: log.log });
  cleanups.push(async () => {
    await deps.connectors.close();
    tmp.cleanup();
  });
  seedChannelsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
  deps.channels.reload();
  setOutreachPaused(tmp.db, false);
  createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
  const aud = testAudience(o.audience);
  deps.scheduler = createScheduler(deps, { audiences: [aud] });
  return { deps, db: tmp.db, mocks, log, aud };
}

let phoneSeq = 40;
function patient(r: Rig, id: string, over: Parameters<typeof addCrmPatient>[1] extends infer P ? Partial<P> : never = {}): string {
  phoneSeq += 1;
  const phone = `+160255501${phoneSeq}`;
  addCrmPatient(r.db, { id, phone, recall_due: TODAY, contact_email: false, ...over });
  return phone;
}

function workflow(r: Rig, key: string, settings: CadenceSettings, kind: 'recall' | 'treatment' | 'review' = 'recall', status: 'on' | 'off' = 'on'): number {
  return insertWorkflow(r.db, { key, name: key, description: '', pattern: 'cadence', kind, status, seeded: false, banner: null }, settings, { kind: 'system' }).id;
}

const sms = (r: Rig): { to: string; body: string }[] => listMockMessages(r.mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound');
const emails = (r: Rig): { to: string; body: string }[] => listMockMessages(r.mocks.ctx, { channel: 'email' }).filter((m) => m.direction === 'outbound');
const optOut = (r: Rig, channel: 'sms' | 'email', address: string): void => {
  r.db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES (?, ?, '2026-11-01T00:00:00.000Z')").run(channel, address);
};
const runOf = (r: Rig, subject: string) =>
  r.db.prepare('SELECT * FROM workflow_runs WHERE subject_id = ? ORDER BY id DESC LIMIT 1').get(subject) as Record<string, unknown>;
const stepsOf = (r: Rig, subject: string) =>
  r.db
    .prepare('SELECT s.step_id, s.attempt, s.outcome, s.reason, s.channel FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id WHERE w.subject_id = ? ORDER BY s.id')
    .all(subject);
const msg = (id: string, day: number, over: Partial<CadenceStep> = {}): CadenceStep =>
  ({ id, timing: { day }, kind: 'message', channel: 'sms', template: 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.', ...over }) as CadenceStep;
const two = (): CadenceSettings => testCadence({ steps: [msg('s1', 0), msg('s2', 7)] });

/** The real registry with SMS swapped for a provider a test controls (the gate stays the one that asks). */
function swapSms(r: Rig, send: ChannelProvider['send'] | null): void {
  const inner: ChannelRegistry = r.deps.channels;
  const fake: ChannelProvider | null = send ? { channel: 'sms', integrationId: 0, from: '+16025550100', send } : null;
  r.deps.channels = { forChannel: (c) => (c === 'sms' ? fake : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

describe('the cadence engine', () => {
  it('a due step sends once through the gate with the workflow author, priority and client_ref', async () => {
    const r = await rig();
    const phone = patient(r, 'p_one', { first_name: 'Quill' });
    workflow(r, 'wf_recall', two());
    await r.deps.scheduler.tick();
    await r.deps.scheduler.tick();
    expect(sms(r).map((m) => [m.to, m.body])).toEqual([[phone, 'Hi Quill, it is time for your cleaning at Atlantic Dental. Reply to book, or STOP to opt out.']]);
    const run = runOf(r, 'p_one');
    const log = r.db.prepare('SELECT client_ref, author_kind, workflow_key, priority, kind, outcome FROM send_log').all();
    expect(log).toEqual([{ client_ref: `wf:${run.id}:s1:1`, author_kind: 'workflow', workflow_key: 'wf_recall', priority: 'recall', kind: 'proactive', outcome: 'sent' }]);
    expect([run.state, run.next_step_id, run.last_step_id]).toEqual(['active', 's2', 's1']);
  });

  it('a crash after claiming resends with the same client_ref and the patient gets one message', async () => {
    const r = await rig();
    patient(r, 'p_crash');
    workflow(r, 'wf_crash', two());
    await r.deps.scheduler.tick();
    const run = runOf(r, 'p_crash');
    // The process stopped after the gate sent and before the step was settled: the row is still claimed and the run is
    // where it was; its lease has ended.
    r.db.prepare("UPDATE workflow_run_steps SET outcome = 'claimed', message_id = NULL").run();
    r.db.prepare("UPDATE workflow_runs SET next_step_id = 's1', last_step_id = NULL, last_offset = NULL, next_due_at = ?, last_sent_at = NULL").run(new Date(clockMs).toISOString());
    await r.deps.scheduler.tick();
    expect(sms(r)).toHaveLength(1);
    expect(stepsOf(r, 'p_crash')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'sent', reason: null, channel: 'sms' }]);
    expect(r.db.prepare('SELECT COUNT(*) FROM send_log WHERE client_ref = ?').pluck().get(`wf:${run.id}:s1:1`)).toBe(1);
  });

  it('a crash after the gate sent, then an SMS opt-out: the resumed row replays its own client_ref and email is never sent', async () => {
    const r = await rig();
    const phone = patient(r, 'p_crash_out', { email: 'p.crash.out@example.com', contact_email: true });
    workflow(r, 'wf_crash', two());
    await r.deps.scheduler.tick();
    r.db.prepare("UPDATE workflow_run_steps SET outcome = 'claimed', message_id = NULL").run();
    r.db.prepare("UPDATE workflow_runs SET next_step_id = 's1', last_step_id = NULL, last_offset = NULL, next_due_at = ?, last_sent_at = NULL").run(new Date(clockMs).toISOString());
    // The patient texts STOP before the engine comes back: the step already went out, so nothing falls to email.
    optOut(r, 'sms', phone);
    await r.deps.scheduler.tick();
    expect([sms(r).length, emails(r).length]).toEqual([1, 0]);
    expect(stepsOf(r, 'p_crash_out')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'sent', reason: null, channel: 'sms' }]);
    expect(runOf(r, 'p_crash_out').next_step_id).toBe('s2');
  });

  it('outside the window or while paused nothing sends and nothing is skipped; tasks still open', async () => {
    const r = await rig();
    patient(r, 'p_msg');
    workflow(r, 'wf_msg', two());
    workflow(r, 'wf_task', testCadence({ steps: [{ id: 's1', timing: { day: 0 }, kind: 'task', team_key: 'front_office', title: 'Call about recall' }, msg('s2', 7)] }), 'review');
    setOutreachPaused(r.db, true);
    await r.deps.scheduler.tick();
    const tasks = () => r.db.prepare("SELECT ops_type, ops_ref, title, patient_id FROM conversations WHERE kind = 'operations'").all();
    expect(sms(r)).toEqual([]);
    const held = r.db.prepare("SELECT w.key, r.next_step_id, r.claimed_by, r.state FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id ORDER BY w.key").all();
    expect(held).toEqual([
      { key: 'wf_msg', next_step_id: 's1', claimed_by: null, state: 'active' },
      { key: 'wf_task', next_step_id: 's2', claimed_by: null, state: 'active' },
    ]);
    expect(r.db.prepare("SELECT COUNT(*) FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id JOIN workflows f ON f.id = w.workflow_id WHERE f.key = 'wf_msg'").pluck().get()).toBe(0);
    const taskRun = r.db.prepare("SELECT r.id FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE w.key = 'wf_task'").pluck().get() as number;
    expect(tasks()).toEqual([{ ops_type: 'workflow_task', ops_ref: `wf:${taskRun}:s1`, title: 'Call about recall', patient_id: 'p_msg' }]);

    // Outreach back on, but Sunday: still nothing sends and nothing is skipped.
    setOutreachPaused(r.db, false);
    clockMs = phx('2026-11-15', '10:00');
    await r.deps.scheduler.tick();
    expect(sms(r)).toEqual([]);
    expect(r.db.prepare("SELECT COUNT(*) FROM workflow_run_steps WHERE outcome != 'task'").pluck().get()).toBe(0);
  });

  it('each gate outcome moves the run as the table says', async () => {
    let fieldThrows = false;
    let onField: (() => void) | null = null;
    const r = await rig({
      audience: {
        fieldValues: async () => {
          onField?.();
          if (fieldThrows) throw new Error('down');
          return {};
        },
      },
    });
    const db = r.db;
    const real = r.deps.channels;
    // failed: retry once after 30 minutes (attempt + 1), then advance.
    patient(r, 'p_fail');
    workflow(r, 'wf_t', two());
    swapSms(r, async () => {
      throw new ChannelError('unavailable');
    });
    await r.deps.scheduler.tick();
    expect(runOf(r, 'p_fail').next_due_at).toBe(new Date(clockMs + 30 * 60_000).toISOString());
    // The gate counts the failed send toward the patient's day: the retry 30 minutes on meets daily_cap and waits for
    // the next practice day, where the second failure advances the run.
    clockMs += 30 * 60_000;
    await r.deps.scheduler.tick();
    clockMs = phx('2026-11-11', '10:00');
    await r.deps.scheduler.tick();
    expect(stepsOf(r, 'p_fail')).toEqual([
      { step_id: 's1', attempt: 1, outcome: 'failed', reason: 'unavailable', channel: 'sms' },
      { step_id: 's1', attempt: 2, outcome: 'deferred', reason: 'daily_cap', channel: 'sms' },
      { step_id: 's1', attempt: 3, outcome: 'failed', reason: 'unavailable', channel: 'sms' },
    ]);
    expect(runOf(r, 'p_fail').next_step_id).toBe('s2');
    db.prepare("UPDATE workflow_runs SET state = 'exited' WHERE subject_id = 'p_fail'").run();

    // fieldValues threw: a failed send.
    r.deps.channels = real;
    fieldThrows = true;
    patient(r, 'p_field', { recall_due: TODAY });
    await r.deps.scheduler.tick();
    expect(stepsOf(r, 'p_field')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'failed', reason: 'field_values', channel: 'sms' }]);
    fieldThrows = false;
    db.prepare("UPDATE workflow_runs SET state = 'exited' WHERE subject_id = 'p_field'").run();

    // no_channel (no SMS provider): the other channel; with none left, exit no_address.
    r.deps.channels = real;
    swapSms(r, null);
    patient(r, 'p_both', { email: 'p.both@example.com', contact_email: true });
    patient(r, 'p_smsonly');
    await r.deps.scheduler.tick();
    expect(stepsOf(r, 'p_both')).toEqual([
      { step_id: 's1', attempt: 1, outcome: 'blocked', reason: 'no_channel', channel: 'sms' },
      { step_id: 's1', attempt: 2, outcome: 'sent', reason: null, channel: 'email' },
    ]);
    expect([runOf(r, 'p_smsonly').state, runOf(r, 'p_smsonly').exit_reason]).toEqual(['exited', 'no_address']);
    db.prepare("UPDATE workflow_runs SET state = 'exited' WHERE state = 'active'").run();

    // opted_out from the gate, for an opt-out written between resolving the channel and sending (the backstop): the
    // row is blocked and the step skipped with another channel left, or the run exits opted_out with none.
    const between = new Map<string, () => void>();
    const r2 = await rig({ audience: { fieldValues: async (_d, run) => (between.get(run.patient_id ?? '')?.(), between.delete(run.patient_id ?? ''), {}) } });
    const optPhone = patient(r2, 'p_opt', { email: 'p.opt@example.com', contact_email: true });
    const allPhone = patient(r2, 'p_opt_all', { email: 'p.opt.all@example.com', contact_email: true });
    between.set('p_opt', () => optOut(r2, 'sms', optPhone));
    between.set('p_opt_all', () => (optOut(r2, 'sms', allPhone), optOut(r2, 'email', 'p.opt.all@example.com')));
    workflow(r2, 'wf_o', two());
    await r2.deps.scheduler.tick();
    expect(stepsOf(r2, 'p_opt')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'blocked', reason: 'opted_out', channel: 'sms' }]);
    expect(runOf(r2, 'p_opt').next_step_id).toBe('s2');
    expect(stepsOf(r2, 'p_opt_all')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'blocked', reason: 'opted_out', channel: 'sms' }]);
    expect([runOf(r2, 'p_opt_all').state, runOf(r2, 'p_opt_all').exit_reason]).toEqual(['exited', 'opted_out']);
    expect([sms(r2), emails(r2)]).toEqual([[], []]);

    // paused and outside_window at the gate: defer to next_window_at (attempt + 1 next time).
    const r3 = await rig({ audience: { fieldValues: async () => (onField?.(), {}) } });
    patient(r3, 'p_late');
    workflow(r3, 'wf_w', two());
    onField = () => {
      clockMs = phx(TODAY, '19:30');
    };
    await r3.deps.scheduler.tick();
    onField = null;
    expect(stepsOf(r3, 'p_late')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'deferred', reason: 'outside_window', channel: 'sms' }]);
    expect(runOf(r3, 'p_late').next_due_at).toBe(new Date(phx('2026-11-11', '08:00')).toISOString());
    clockMs = phx('2026-11-11', '08:05');
    onField = () => setOutreachPaused(r3.db, true);
    await r3.deps.scheduler.tick();
    onField = null;
    expect(stepsOf(r3, 'p_late').slice(1)).toEqual([{ step_id: 's1', attempt: 2, outcome: 'deferred', reason: 'paused', channel: 'sms' }]);

    // daily_cap: another proactive message reached the patient today; the next practice day's window.
    setOutreachPaused(r3.db, false);
    const capPhone = patient(r3, 'p_cap');
    const { conversation } = openPatientConversation(r3.db, { channel: 'sms', address: capPhone }, { kind: 'system' });
    await sendThroughGate(r3.deps, { conversationId: conversation.id, content: { body: 'Your visit is soon.' }, author: { kind: 'system' }, kind: 'proactive' });
    await r3.deps.scheduler.tick();
    expect(stepsOf(r3, 'p_cap')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'deferred', reason: 'daily_cap', channel: 'sms' }]);
    expect(runOf(r3, 'p_cap').next_due_at).toBe(new Date(phx('2026-11-12', '08:00')).toISOString());
  });

  it('at most 10 sends per workflow and 20 per tick; batch_cap stops the workflow for the tick', async () => {
    const r = await rig();
    for (let i = 0; i < 25; i += 1) addCrmPatient(r.db, { id: `p_${String(i).padStart(2, '0')}`, phone: `+160255501${String(i).padStart(2, '0')}`, recall_due: TODAY, contact_email: false });
    workflow(r, 'wf_a', two());
    workflow(r, 'wf_b', testCadence({ audience: { key: 'test_recall', params: { days: 31 } }, steps: [msg('s1', 0)] }), 'treatment');
    const out = await r.deps.scheduler.tick();
    // wf_b (treatment) goes first and sends 10; wf_a's 10 meet those patients' day already taken (deferred): 20 in all.
    expect(out.sends).toBe(20);
    const perWf = r.db
      .prepare("SELECT f.key, COUNT(*) AS n FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id JOIN workflows f ON f.id = w.workflow_id GROUP BY f.key ORDER BY f.key")
      .all();
    expect(perWf).toEqual([
      { key: 'wf_a', n: 10 },
      { key: 'wf_b', n: 10 },
    ]);

    // batch_cap: a cap of 2 for wf_c; the third claimed run is let go untouched.
    const r2 = await rig();
    for (const id of ['q_1', 'q_2', 'q_3', 'q_4']) patient(r2, id);
    workflow(r2, 'wf_c', testCadence({ steps: [msg('s1', 0)], daily_cap: 2 }));
    await r2.deps.scheduler.tick();
    const rows = r2.db.prepare('SELECT outcome, reason FROM workflow_run_steps ORDER BY id').all();
    expect(rows).toEqual([
      { outcome: 'sent', reason: null },
      { outcome: 'sent', reason: null },
      { outcome: 'deferred', reason: 'batch_cap' },
    ]);
    expect(r2.db.prepare('SELECT COUNT(*) FROM workflow_runs WHERE claimed_by IS NOT NULL').pluck().get()).toBe(0);
  });

  it('a higher-priority workflow takes the patient’s day', async () => {
    const r = await rig();
    patient(r, 'p_day');
    // Inserted first, but lower priority: review runs after treatment.
    workflow(r, 'wf_review', testCadence({ steps: [msg('s1', 0)] }), 'review');
    workflow(r, 'wf_treat', testCadence({ steps: [msg('s1', 0)] }), 'treatment');
    await r.deps.scheduler.tick();
    const out = r.db.prepare("SELECT f.key, s.outcome, s.reason FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id JOIN workflows f ON f.id = w.workflow_id ORDER BY s.id").all();
    expect(out).toEqual([
      { key: 'wf_treat', outcome: 'sent', reason: null },
      { key: 'wf_review', outcome: 'deferred', reason: 'daily_cap' },
    ]);
  });

  it('at most 200 new runs a tick, by rank and then subject', async () => {
    const r = await rig();
    // Paused: nothing is sent, so the tick only enrols.
    setOutreachPaused(r.db, true);
    const insert = r.db.transaction(() => {
      for (let i = 0; i < 205; i += 1) addCrmPatient(r.db, { id: `p_${String(i).padStart(3, '0')}`, phone: null, email: `p${i}@example.com`, recall_due: TODAY, contact_sms: false });
    });
    insert();
    workflow(r, 'wf_many', two());
    await r.deps.scheduler.tick();
    const ids = (): string[] => r.db.prepare('SELECT subject_id FROM workflow_runs ORDER BY subject_id').pluck().all() as string[];
    expect(ids()).toHaveLength(200);
    expect(ids().at(-1)).toBe('p_199');
    await r.deps.scheduler.tick();
    expect(ids()).toHaveLength(205);
    expect(sms(r)).toEqual([]);
  });

  it('an off workflow does nothing; exhausted opens one task and completes the run', async () => {
    const r = await rig();
    patient(r, 'p_off');
    workflow(r, 'wf_off', two(), 'recall', 'off');
    await r.deps.scheduler.tick();
    expect(r.db.prepare('SELECT COUNT(*) FROM workflow_runs').pluck().get()).toBe(0);
    expect(sms(r)).toEqual([]);

    workflow(r, 'wf_end', testCadence({ steps: [msg('s1', 0)], on_exhausted: { team_key: 'front_office', title: 'Recall: no answer' } }), 'treatment');
    await r.deps.scheduler.tick();
    await r.deps.scheduler.tick();
    const run = runOf(r, 'p_off');
    expect([run.state, run.exit_reason]).toEqual(['completed', 'exhausted']);
    expect(r.db.prepare("SELECT ops_ref, title, patient_id FROM conversations WHERE kind = 'operations'").all()).toEqual([
      { ops_ref: `wf:${run.id}:exhausted`, title: 'Recall: no answer', patient_id: 'p_off' },
    ]);
  });

  it('a thread created for a send is resolved once the gate answers, unless the patient wrote since; a thread that existed is left as it was; the patient’s reply reopens it', async () => {
    const r = await rig();
    const fresh = patient(r, 'p_new');
    const existing = patient(r, 'p_old');
    const writes = patient(r, 'p_writes');
    const { conversation: old } = openPatientConversation(r.db, { channel: 'sms', address: existing, patient_id: 'p_old' }, { kind: 'system' });
    workflow(r, 'wf_thr', two());
    // The patient writes while the send is with the provider.
    const inner = r.deps.channels.forChannel('sms') as ChannelProvider;
    swapSms(r, async (to, content, opts) => {
      if (to === writes) recordInbound(r.db, { channel: 'sms', address: writes, body: 'Hello?' });
      return inner.send(to, content, opts);
    });
    await r.deps.scheduler.tick();
    const thread = (address: string) => r.db.prepare("SELECT id, status FROM conversations WHERE kind = 'patient' AND address = ?").get(address) as { id: number; status: string };
    expect(thread(fresh).status).toBe('resolved');
    expect(thread(existing)).toEqual({ id: old.id, status: 'open' });
    expect(thread(writes).status).toBe('open');
    recordInbound(r.db, { channel: 'sms', address: fresh, body: 'Yes please' });
    expect(getConversation(r.db, thread(fresh).id)?.status).toBe('open');
  });

  it('a Spanish patient gets template_es through the engine, an English patient the template', async () => {
    const r = await rig();
    const es = patient(r, 'p_es', { first_name: 'Ines', preferred_language: 'es' });
    const en = patient(r, 'p_en', { first_name: 'Quill' });
    workflow(r, 'wf_es', testCadence({ steps: [msg('s1', 0, { template_es: 'Hola {first_name}, es hora de su limpieza en {practice_name}. Responda STOP para no recibir mas.' })] }));
    await r.deps.scheduler.tick();
    const body = (to: string): string | undefined => sms(r).find((m) => m.to === to)?.body;
    expect(body(es)).toBe('Hola Ines, es hora de su limpieza en Atlantic Dental. Responda STOP para no recibir mas.');
    expect(body(en)).toBe('Hi Quill, it is time for your cleaning at Atlantic Dental. Reply to book, or STOP to opt out.');
  });

  it('a preferred step goes by email only when the mirror prefers email and allows it, else by SMS', async () => {
    const r = await rig();
    const off = patient(r, 'p_pref_off', { email: 'p.pref.off@example.com', preferred_channel: 'email', contact_email: false });
    patient(r, 'p_pref_on', { email: 'p.pref.on@example.com', preferred_channel: 'email', contact_email: true });
    workflow(r, 'wf_pref', testCadence({ steps: [msg('s1', 0, { channel: 'preferred' })] }));
    await r.deps.scheduler.tick();
    const email = listMockMessages(r.mocks.ctx, { channel: 'email' }).filter((m) => m.direction === 'outbound').map((m) => m.to);
    expect(email).toEqual(['p.pref.on@example.com']);
    expect(sms(r).map((m) => m.to)).toEqual([off]);
  });

  it('an SMS opt-out the mirror has not caught up with falls to email: a preferred and an sms step each send one email', async () => {
    for (const channel of ['preferred', 'sms'] as const) {
      const r = await rig();
      // On the gate's SMS list; the mirror still says contact_sms (no sync yet) and allows email.
      const phone = patient(r, `p_sms_out_${channel}`, { email: `p.sms.out.${channel}@example.com`, contact_email: true, contact_sms: true });
      optOut(r, 'sms', phone);
      workflow(r, 'wf_fall', testCadence({ steps: [msg('s1', 0, { channel })] }));
      await r.deps.scheduler.tick();
      expect([sms(r).length, emails(r).map((m) => m.to)], channel).toEqual([0, [`p.sms.out.${channel}@example.com`]]);
      expect(stepsOf(r, `p_sms_out_${channel}`), channel).toEqual([{ step_id: 's1', attempt: 1, outcome: 'sent', reason: null, channel: 'email' }]);
    }
  });

  it('an email opt-out falls to SMS: an email step sends one SMS', async () => {
    const r = await rig();
    const phone = patient(r, 'p_email_out', { email: 'p.email.out@example.com', contact_email: true });
    optOut(r, 'email', 'p.email.out@example.com');
    workflow(r, 'wf_fall', testCadence({ steps: [msg('s1', 0, { channel: 'email', subject: 'Your cleaning' })] }));
    await r.deps.scheduler.tick();
    expect([sms(r).map((m) => m.to), emails(r).length]).toEqual([[phone], 0]);
    expect(stepsOf(r, 'p_email_out')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'sent', reason: null, channel: 'sms' }]);
  });

  it('every channel opted out: enrolment leaves the patient out, and a run already active exits opted_out with nothing sent', async () => {
    const r = await rig({ at: phx(TODAY, '06:00') }); // the window is closed: enrolment runs, nothing sends
    const activePhone = patient(r, 'p_all_active', { email: 'p.all.active@example.com', contact_email: true });
    const newPhone = patient(r, 'p_all_new', { email: 'p.all.new@example.com', contact_email: true });
    optOut(r, 'sms', newPhone);
    optOut(r, 'email', 'p.all.new@example.com');
    workflow(r, 'wf_all', testCadence({ steps: [msg('s1', 0, { channel: 'preferred' })] }));
    await r.deps.scheduler.tick();
    expect([runOf(r, 'p_all_active').state, runOf(r, 'p_all_new')]).toEqual(['active', undefined]);
    // Both of the active patient's channels opt out before the step is due.
    optOut(r, 'sms', activePhone);
    optOut(r, 'email', 'p.all.active@example.com');
    const wf = getWorkflow(r.db, 'wf_all') as Parameters<typeof enrolment>[1];
    expect(enrolment(r.db, wf, r.aud, new Date(clockMs)).excluded).toMatchObject({ opted_out: 1, no_address: 0 });
    clockMs = phx(TODAY, '10:00');
    await r.deps.scheduler.tick();
    expect([runOf(r, 'p_all_active').state, runOf(r, 'p_all_active').exit_reason]).toEqual(['exited', 'opted_out']);
    expect([sms(r), emails(r), stepsOf(r, 'p_all_active')]).toEqual([[], [], []]);
  });

  it('a step still unsent 14 days after it first fell due is skipped as stale, never sent', async () => {
    const r = await rig();
    patient(r, 'p_stale');
    workflow(r, 'wf_stale', two());
    setOutreachPaused(r.db, true);
    await r.deps.scheduler.tick(); // enrols: s1 first due today
    setOutreachPaused(r.db, false);
    clockMs = phx('2026-11-25', '10:00'); // 15 days on, a Wednesday
    await r.deps.scheduler.tick();
    expect(sms(r)).toEqual([]);
    expect(stepsOf(r, 'p_stale')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'skipped', reason: 'stale', channel: null }]);
    expect(runOf(r, 'p_stale').next_step_id).toBe('s2');
  });

  // FD-123: staleness counts from the held date, so a step the patient asked to wait for is not skipped for waiting.
  it.each([
    ['21', 21, '2026-12-01'],
    ['120', 120, '2027-03-10'],
  ])('a step held past 14 days is sent on its date, never skipped as stale (%s days)', async (_label, days, date) => {
    const r = await rig();
    patient(r, `p_held_${days}`);
    workflow(r, `wf_held_${days}`, testCadence({ steps: [msg('s1', 0), msg('s2', 3), msg('s3', 30)] }));
    await r.deps.scheduler.tick(); // s1 sent
    const run = runOf(r, `p_held_${days}`);
    expect([run.next_step_id, sms(r).length]).toEqual(['s2', 1]);
    deferRun(r.db, run.id as number, new Date(phx(date, '10:00')), 'family', { kind: 'system' });
    clockMs = phx(date, '09:00') - 86_400_000; // the day before: nothing is due
    await r.deps.scheduler.tick();
    expect([sms(r).length, (stepsOf(r, `p_held_${days}`) as { step_id: string }[]).map((s) => s.step_id)]).toEqual([1, ['s1']]);
    clockMs = phx(date, '10:00');
    await r.deps.scheduler.tick();
    expect(stepsOf(r, `p_held_${days}`)).toEqual([
      { step_id: 's1', attempt: 1, outcome: 'sent', reason: null, channel: 'sms' },
      { step_id: 's2', attempt: 1, outcome: 'sent', reason: null, channel: 'sms' },
    ]);
    expect(sms(r).length).toBe(2);
    const after = runOf(r, `p_held_${days}`);
    // Then the engine's usual rule: the next step is due by max(its day, last send + 3 days).
    expect([after.state, after.next_step_id, after.next_due_at]).toEqual(['active', 's3', new Date(Math.max(phx('2026-12-10', '10:00'), phx(date, '10:00') + 3 * 86_400_000)).toISOString()]);
  });

  it('an edit re-plans the active runs by their last offset', async () => {
    const r = await rig();
    patient(r, 'p_edit');
    workflow(r, 'wf_edit', two());
    await r.deps.scheduler.tick(); // s1 sent; s2 due on day 7
    expect(runOf(r, 'p_edit').next_due_at).toBe(new Date(phx('2026-11-17', '10:00')).toISOString());
    saveSettings(r.db, 'wf_edit', testCadence({ steps: [msg('s1', 0), msg('s2', 10)] }), { kind: 'system' }, { audiences: [r.aud] });
    expect([runOf(r, 'p_edit').next_step_id, runOf(r, 'p_edit').next_due_at]).toEqual(['s2', new Date(phx('2026-11-20', '10:00')).toISOString()]);
  });

  it('resume re-plans so that nothing first due more than 7 days ago is sent', async () => {
    const r = await rig();
    patient(r, 'p_resume');
    const settings = testCadence({ steps: [msg('s1', 0), msg('s2', 3), msg('s3', 20)] });
    workflow(r, 'wf_resume', settings);
    await r.deps.scheduler.tick(); // s1 sent; s2 due on day 3
    const id = runOf(r, 'p_resume').id as number;
    pauseRun(r.db, id);
    clockMs = phx('2026-11-25', '10:00'); // s2 fell due 12 days ago
    resumeRun(r.db, id, settings);
    expect(runOf(r, 'p_resume').next_step_id).toBe('s3');
  });

  it('task steps open at most 10 items a workflow a practice day; the rest wait for the next day', async () => {
    const r = await rig();
    for (let i = 0; i < 11; i += 1) patient(r, `p_task_${String(i).padStart(2, '0')}`);
    workflow(r, 'wf_tasks', testCadence({ steps: [{ id: 's1', timing: { day: 0 }, kind: 'task', team_key: 'front_office', title: 'Call about recall' }, msg('s2', 7)] }));
    const items = (): number => r.db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND ops_type = 'workflow_task'").pluck().get() as number;
    await r.deps.scheduler.tick();
    await r.deps.scheduler.tick();
    expect(items()).toBe(10);
    clockMs = phx('2026-11-11', '10:00');
    await r.deps.scheduler.tick();
    expect(items()).toBe(11);
  });

  it('no send starts after the tick’s 25 s deadline; the claimed runs are let go untouched', async () => {
    const r = await rig();
    for (const id of ['p_dl_1', 'p_dl_2', 'p_dl_3']) patient(r, id);
    workflow(r, 'wf_dl', testCadence({ steps: [msg('s1', 0)] }));
    const inner = r.deps.channels.forChannel('sms') as ChannelProvider;
    swapSms(r, async (to, content, opts) => {
      clockMs += 26_000; // the first send is slow: the deadline passes
      return inner.send(to, content, opts);
    });
    await r.deps.scheduler.tick();
    expect(sms(r)).toHaveLength(1);
    expect(r.db.prepare('SELECT COUNT(*) FROM workflow_run_steps').pluck().get()).toBe(1);
    expect(r.db.prepare('SELECT COUNT(*) FROM workflow_runs WHERE claimed_by IS NOT NULL').pluck().get()).toBe(0);
  });

  it('a run that exited replied is still credited with its goal within 14 days', async () => {
    const r = await rig();
    const phone = patient(r, 'p_attr');
    workflow(r, 'wf_attr', two());
    await r.deps.scheduler.tick(); // s1 sent
    const id = runOf(r, 'p_attr').id as number;
    const run = () => r.db.prepare('SELECT state, exit_reason, goal, goal_ref FROM workflow_runs WHERE id = ?').get(id) as Record<string, unknown>;
    clockMs += 3_600_000;
    recordInbound(r.db, { channel: 'sms', address: phone, body: 'Maybe next week' });
    await r.deps.scheduler.tick();
    expect([run().state, run().exit_reason]).toEqual(['exited', 'replied']);
    clockMs += 5 * 86_400_000;
    r.aud.state.goals.set('p_attr', { ref: 'appt_attr', at: new Date(clockMs).toISOString() });
    await r.deps.scheduler.tick();
    expect([run().goal, run().goal_ref, run().exit_reason]).toEqual(['booked', 'appt_attr', 'replied']);
  });

  it('the assistant_off check reads the contact the engine sends on: an SMS opt-out moves it to the email thread', async () => {
    const r = await rig();
    const phone = patient(r, 'p_off_email', { email: 'p.off.email@example.com', contact_email: true });
    optOut(r, 'sms', phone);
    // Staff turned the assistant off on the patient's email thread, the one the step now falls to.
    const { conversation } = openPatientConversation(r.db, { channel: 'email', address: 'p.off.email@example.com', patient_id: 'p_off_email' }, { kind: 'system' });
    r.db.prepare("UPDATE conversations SET assistant = 'off' WHERE id = ?").run(conversation.id);
    workflow(r, 'wf_off', testCadence({ steps: [msg('s1', 0, { channel: 'preferred' })] }));
    const wf = getWorkflow(r.db, 'wf_off') as Parameters<typeof enrolment>[1];
    expect(enrolment(r.db, wf, r.aud, new Date(clockMs)).excluded).toMatchObject({ assistant_off: 1, opted_out: 0 });
    await r.deps.scheduler.tick();
    expect([runOf(r, 'p_off_email'), sms(r), emails(r)]).toEqual([undefined, [], []]);
  });

  it('a crash after the gate sent, then the mirror drops that channel: the resumed row is settled once, never re-inserted', async () => {
    for (const drop of ['contact flag off', 'address removed'] as const) {
      const r = await rig();
      const id = drop === 'contact flag off' ? 'p_crash_flag' : 'p_crash_addr';
      patient(r, id, { email: `${id.replace(/_/g, '.')}@example.com`, contact_email: true });
      workflow(r, 'wf_crash', two());
      await r.deps.scheduler.tick();
      r.db.prepare("UPDATE workflow_run_steps SET outcome = 'claimed', message_id = NULL").run();
      r.db.prepare("UPDATE workflow_runs SET next_step_id = 's1', last_step_id = NULL, last_offset = NULL, next_due_at = ?, last_sent_at = NULL").run(new Date(clockMs).toISOString());
      // A sync before the engine comes back: the patient's SMS is no longer allowed by the mirror.
      r.db.prepare(drop === 'contact flag off' ? 'UPDATE crm_patients SET contact_sms = 0 WHERE id = ?' : 'UPDATE crm_patients SET phone = NULL WHERE id = ?').run(id);
      // The skip spends none of the tick's sends.
      expect((await r.deps.scheduler.tick()).sends, drop).toBe(0);
      await r.deps.scheduler.tick();
      expect(r.log.text().split('\n').filter((l) => l.includes('workflow step failed')), drop).toEqual([]);
      const rows = stepsOf(r, id) as { step_id: string; attempt: number; outcome: string; reason: string | null }[];
      expect(rows.filter((x) => x.outcome === 'claimed'), drop).toEqual([]);
      expect(new Set(rows.map((x) => `${x.step_id}:${x.attempt}`)).size, drop).toBe(rows.length);
      // Nothing more on the channel the mirror no longer allows.
      expect(sms(r).length, drop).toBe(1);
      // Settled once, as skipped, with enrolment's word for a channel the mirror no longer offers; never moved to email.
      expect(rows.map((x) => [x.step_id, x.attempt, x.outcome, x.reason]), drop).toEqual([['s1', 1, 'skipped', 'no_address']]);
      expect(emails(r), drop).toEqual([]);
    }
  });

  it('a conversation subject linked to a patient whose mirror has its channel off is never sent on; the run exits as a patient subject with no channel does', async () => {
    const r = await rig();
    const convs = new Set<number>();
    const cAud: AudienceDef = {
      ...testAudience({ key: 'conv_aud', kind: 'speed_to_lead', subject: 'conversation', goal: null }),
      members: (db) =>
        (db.prepare("SELECT id, patient_id FROM conversations WHERE kind = 'patient' ORDER BY id").all() as { id: number; patient_id: string | null }[])
          .filter((c) => convs.has(c.id))
          .map((c) => ({ subject_id: `c_${c.id}`, patient_id: c.patient_id, conversation_id: c.id, audience_ref: 'lead', anchor: TODAY, rank: 0, first_name: null, language: 'en' })),
      stillMatches: () => true,
      goalMet: () => null,
    };
    r.deps.scheduler = createScheduler(r.deps, { audiences: [cAud] });
    const thread = (address: string, patientId: string | null): string => {
      const { conversation } = openPatientConversation(r.db, { channel: 'sms', address, patient_id: patientId }, { kind: 'system' });
      convs.add(conversation.id);
      return `c_${conversation.id}`;
    };
    addCrmPatient(r.db, { id: 'q_off', phone: '+14805550161', email: 'q.off@example.com', contact_sms: false, contact_email: true, recall_due: null });
    addCrmPatient(r.db, { id: 'q_on', phone: '+14805550162', contact_sms: true, contact_email: false, recall_due: null });
    addCrmPatient(r.db, { id: 'q_late', phone: '+14805550163', email: 'q.late@example.com', contact_sms: false, contact_email: true, recall_due: null });
    const linkedOff = thread('+14805550161', 'q_off');
    const linkedOn = thread('+14805550162', 'q_on');
    const unlinked = thread('+14805550164', null);
    const late = thread('+14805550163', null);
    const settings = testCadence({ steps: [msg('s1', 0, { template: 'It is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.' })], exit_on: [], audience: { key: 'conv_aud', params: { days: 30 } } });
    insertWorkflow(r.db, { key: 'wf_conv', name: 'wf_conv', description: '', pattern: 'cadence', kind: 'speed_to_lead', status: 'on', seeded: false, banner: null }, settings, { kind: 'system' });
    const wf = getWorkflow(r.db, 'wf_conv') as Parameters<typeof enrolment>[1];
    // Linked from the start: enrolment leaves it out, as it leaves out a patient with no usable channel.
    expect(enrolment(r.db, wf, cAud, new Date(clockMs)).excluded).toMatchObject({ no_address: 1, opted_out: 0 });
    setOutreachPaused(r.db, true);
    await r.deps.scheduler.tick(); // enrols the others; nothing is sent while paused
    // The late thread is linked after enrolment to a patient whose mirror has SMS off (a STOP written in Dentrix).
    r.db.prepare('UPDATE conversations SET patient_id = ? WHERE id = ?').run('q_late', Number(late.slice(2)));
    setOutreachPaused(r.db, false);
    await r.deps.scheduler.tick();
    expect(sms(r).map((m) => m.to).sort()).toEqual(['+14805550162', '+14805550164']);
    expect(emails(r)).toEqual([]);
    expect(runOf(r, linkedOff)).toBeUndefined();
    expect([runOf(r, late).state, runOf(r, late).exit_reason, stepsOf(r, late)]).toEqual(['exited', 'no_address', []]);
    expect([runOf(r, linkedOn).state, runOf(r, unlinked).state]).toEqual(['completed', 'completed']);
  });

  it('an email conversation linked to a patient whose mirror has email off is never sent on, whatever the SMS flag says', async () => {
    const r = await rig();
    const convs = new Set<number>();
    const cAud: AudienceDef = {
      ...testAudience({ key: 'conv_aud', kind: 'speed_to_lead', subject: 'conversation', goal: null }),
      members: (db) =>
        (db.prepare("SELECT id, patient_id FROM conversations WHERE kind = 'patient' ORDER BY id").all() as { id: number; patient_id: string | null }[])
          .filter((c) => convs.has(c.id))
          .map((c) => ({ subject_id: `c_${c.id}`, patient_id: c.patient_id, conversation_id: c.id, audience_ref: 'lead', anchor: TODAY, rank: 0, first_name: null, language: 'en' })),
      stillMatches: () => true,
      goalMet: () => null,
    };
    r.deps.scheduler = createScheduler(r.deps, { audiences: [cAud] });
    // SMS allowed, email off: the email thread must not be written to.
    addCrmPatient(r.db, { id: 'q_mail_off', phone: '+14805550171', email: 'q.mail.off@example.com', contact_sms: true, contact_email: false, recall_due: null });
    const { conversation } = openPatientConversation(r.db, { channel: 'email', address: 'q.mail.off@example.com', patient_id: 'q_mail_off' }, { kind: 'system' });
    convs.add(conversation.id);
    const settings = testCadence({ steps: [msg('s1', 0, { channel: 'email', subject: 'Your first visit', template: 'It is time to book at {practice_name}. Reply to book, or STOP to opt out.' })], exit_on: [], audience: { key: 'conv_aud', params: { days: 30 } } });
    insertWorkflow(r.db, { key: 'wf_conv_mail', name: 'wf_conv_mail', description: '', pattern: 'cadence', kind: 'speed_to_lead', status: 'on', seeded: false, banner: null }, settings, { kind: 'system' });
    const wf = getWorkflow(r.db, 'wf_conv_mail') as Parameters<typeof enrolment>[1];
    expect(enrolment(r.db, wf, cAud, new Date(clockMs)).excluded).toMatchObject({ no_address: 1, opted_out: 0 });
    await r.deps.scheduler.tick();
    expect([emails(r), sms(r), runOf(r, `c_${conversation.id}`)]).toEqual([[], [], undefined]);
  });

  it('a resumed step skipped because the mirror dropped its channel moves the run on to the next step', async () => {
    const r = await rig();
    patient(r, 'p_crash_next', { email: 'p.crash.next@example.com', contact_email: true });
    workflow(r, 'wf_crash', two());
    await r.deps.scheduler.tick();
    r.db.prepare("UPDATE workflow_run_steps SET outcome = 'claimed', message_id = NULL").run();
    r.db.prepare("UPDATE workflow_runs SET next_step_id = 's1', last_step_id = NULL, last_offset = NULL, next_due_at = ?, last_sent_at = NULL").run(new Date(clockMs).toISOString());
    r.db.prepare("UPDATE crm_patients SET contact_sms = 0 WHERE id = 'p_crash_next'").run();
    await r.deps.scheduler.tick();
    const run = runOf(r, 'p_crash_next');
    expect([run.state, run.last_step_id, run.next_step_id, run.claimed_by]).toEqual(['active', 's1', 's2', null]);
    expect(Date.parse(run.next_due_at as string)).toBeGreaterThan(clockMs);
  });

  describe('one run per patient per workflow in a tick', () => {
    type Mem = { subject_id: string; patient_id: string | null; conversation_id: number | null; rank: number };
    /** A test audience whose members the test lists, so one patient can hold two of them (as two missed visits do). */
    const memberAud = (subject: 'patient' | 'conversation', list: Mem[]): AudienceDef => ({
      ...testAudience({ key: 'multi_aud', kind: 'recall', subject, goal: null }),
      members: () => list.map((m) => ({ ...m, audience_ref: 'ref', anchor: TODAY, first_name: null, language: 'en' })),
      stillMatches: () => true,
      goalMet: () => null,
    });
    const enrol = (r: Rig, aud: AudienceDef, key: string): Parameters<typeof enrolment>[1] => {
      r.deps.scheduler = createScheduler(r.deps, { audiences: [aud] });
      const settings = testCadence({ steps: [msg('s1', 0), msg('s2', 7)], exit_on: [], audience: { key: 'multi_aud', params: { days: 30 } } });
      insertWorkflow(r.db, { key, name: key, description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, settings, { kind: 'system' });
      return getWorkflow(r.db, key) as Parameters<typeof enrolment>[1];
    };
    const runCount = (r: Rig, subject: string): number => (r.db.prepare('SELECT COUNT(*) AS n FROM workflow_runs WHERE subject_id = ?').get(subject) as { n: number }).n;

    it('two members of one patient in one tick start one run, the better ranked; the other counts in_other_run', async () => {
      const r = await rig();
      patient(r, 'p_twice');
      // The worse-ranked member sorts first by subject, so only the ranking can pick the survivor.
      const aud = memberAud('patient', [
        { subject_id: 'twice_a', patient_id: 'p_twice', conversation_id: null, rank: 1 },
        { subject_id: 'twice_b', patient_id: 'p_twice', conversation_id: null, rank: 0 },
      ]);
      const wf = enrol(r, aud, 'wf_twice');
      const plan = enrolment(r.db, wf, aud, new Date(clockMs));
      expect(plan.eligible.map((e) => e.member.subject_id)).toEqual(['twice_b']);
      expect(plan.excluded.in_other_run).toBe(1);
      await r.deps.scheduler.tick();
      expect([runCount(r, 'twice_b'), runCount(r, 'twice_a')]).toEqual([1, 0]);
    });

    it('the other member stays out while that run is active', async () => {
      const r = await rig();
      patient(r, 'p_stays');
      const aud = memberAud('patient', [
        { subject_id: 'stays_a', patient_id: 'p_stays', conversation_id: null, rank: 1 },
        { subject_id: 'stays_b', patient_id: 'p_stays', conversation_id: null, rank: 0 },
      ]);
      const wf = enrol(r, aud, 'wf_stays');
      await r.deps.scheduler.tick();
      expect(runOf(r, 'stays_b').state).toBe('active');
      clockMs += 60_000;
      expect(enrolment(r.db, wf, aud, new Date(clockMs)).eligible).toEqual([]);
      await r.deps.scheduler.tick();
      expect([runCount(r, 'stays_b'), runCount(r, 'stays_a')]).toEqual([1, 0]);
    });

    it('members with no patient are never folded; two patients both start', async () => {
      const r = await rig();
      const open = (address: string): number => openPatientConversation(r.db, { channel: 'sms', address, patient_id: null }, { kind: 'system' }).conversation.id;
      const c1 = open('+14805550181');
      const c2 = open('+14805550182');
      const convAud = memberAud('conversation', [
        { subject_id: `c_${c1}`, patient_id: null, conversation_id: c1, rank: 0 },
        { subject_id: `c_${c2}`, patient_id: null, conversation_id: c2, rank: 0 },
      ]);
      const convWf = enrol(r, convAud, 'wf_unlinked');
      const plan = enrolment(r.db, convWf, convAud, new Date(clockMs));
      expect([plan.eligible.length, plan.excluded.in_other_run]).toEqual([2, 0]);
      patient(r, 'p_one');
      patient(r, 'p_two');
      const patAud = memberAud('patient', [
        { subject_id: 'one_a', patient_id: 'p_one', conversation_id: null, rank: 0 },
        { subject_id: 'two_a', patient_id: 'p_two', conversation_id: null, rank: 0 },
      ]);
      const patWf = enrol(r, patAud, 'wf_two_patients');
      const plan2 = enrolment(r.db, patWf, patAud, new Date(clockMs));
      expect([plan2.eligible.length, plan2.excluded.in_other_run]).toEqual([2, 0]);
    });
  });
});
