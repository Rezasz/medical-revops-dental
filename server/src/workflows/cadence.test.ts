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
import { pauseRun, resumeRun } from './runs.js';
import { createScheduler } from './scheduler.js';
import { insertWorkflow, saveSettings } from './store.js';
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

    // opted_out on one channel with another left: the step is skipped.
    const r2 = await rig();
    const optPhone = patient(r2, 'p_opt', { email: 'p.opt@example.com', contact_email: true });
    r2.db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('sms', ?, '2026-11-01T00:00:00.000Z')").run(optPhone);
    workflow(r2, 'wf_o', two());
    await r2.deps.scheduler.tick();
    expect(stepsOf(r2, 'p_opt')).toEqual([{ step_id: 's1', attempt: 1, outcome: 'blocked', reason: 'opted_out', channel: 'sms' }]);
    expect(runOf(r2, 'p_opt').next_step_id).toBe('s2');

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
});
