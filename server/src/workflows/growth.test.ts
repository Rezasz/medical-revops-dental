// The three growth cadences end to end (FD-61): Reactivation, No-show follow-up and Speed-to-lead follow-up on FD-44's
// engine, over FD-7's mock Dentrix and messaging providers, the mirror synced by runFullSync, FD-30's engine behind a
// scripted model, and the scheduler ticked by hand. A person's replies are recorded as the inbound chain records them;
// the clock is frozen on Tuesday 2026-11-10 at 10:00 in Phoenix and moves by saveDemoOffset.

import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, buildTestApp, fakeChatModel, testEnv, TEST_SETTINGS_KEY, type FakeChatModel, type TestApp } from '../../test/helpers.js';
import { createAssistantEngine, type AssistantEngine } from '../assistant/engine.js';
import { slotKey, verifySlot, type SignedSlot } from '../actions/slots.js';
import type { Classification, OutboundFlags } from '../assistant/classify.js';
import { handleInbound, inboundIdle } from '../channels/inbound.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import type { NormalizedInbound } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { CadenceSettings, ChatRequest, ChatResponse, ToolCall } from '../contracts.js';
import { addEvent, listEvents, listMessages } from '../conversations/core.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/index.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment } from '../integrations/contracts/pms.js';
import { now, realNowMs, setClockForTests } from '../lib/clock.js';
import { addDays } from '../lib/time.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { listMockMessages, messagingModule, type MockMessage } from '../mocks/messaging/module.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { dormant } from './audiences/dormant.js';
import { leadNotBooked } from './audiences/leadNotBooked.js';
import { noShow } from './audiences/noShow.js';
import { enrolment } from './cadence.js';
import { cadenceLive } from './live.js';
import { stopRun } from './runs.js';
import { workflowHint } from './hint.js';
import { LEAD_FOLLOWUP_SEED, NO_SHOW_SEED, REACTIVATION_SEED } from './seeds/growth.js';
import { RECALL_SEED } from './seeds/recall.js';
import { getWorkflow, seedWorkflows, setStatus } from './store.js';
import type { WorkflowSeed } from './types.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z'); // Tuesday 10:00 in Phoenix
const TODAY = '2026-11-10';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_DEMO_OFFSET = 30 * DAY; // practice/demoTime.ts
const PRACTICE_PHONE = '+16025550100';
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
let clockMs = T0;
let seq = 0;

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  await inboundIdle();
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  t: TestApp;
  deps: TestApp['deps'];
  db: Db;
  mocks: RunningMocks;
  engine: AssistantEngine;
}

/** The real app over the mock Dentrix and messaging providers; the mirror synced; the given seeds written; outreach switched on. */
async function rig(seeds: readonly WorkflowSeed[]): Promise<Rig> {
  clockMs = T0;
  // Frozen before the mocks start: the Dentrix dataset is generated around today.
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule, messagingModule] });
  cleanups.push(() => mocks.close());
  const secret = (n: string): string => mocks.ctx.secret(n);
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    MOCK_SMS_API_KEY: secret('MOCK_SMS_API_KEY'),
    MOCK_SMS_WEBHOOK_SECRET: secret('MOCK_SMS_WEBHOOK_SECRET'),
    MOCK_EMAIL_API_KEY: secret('MOCK_EMAIL_API_KEY'),
    MOCK_EMAIL_WEBHOOK_SECRET: secret('MOCK_EMAIL_WEBHOOK_SECRET'),
  });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  const { deps, db } = t;
  seedConnectorsFromEnv(db, env, KEY);
  seedChannelsFromEnv(db, env, KEY);
  deps.channels.reload();
  seedAtlanticSetup(db);
  setOutreachPaused(db, false);
  expect((await runFullSync(deps)).ok).toBe(true);
  expect(seedWorkflows(db, 'atlantic', seeds)).toEqual({ written: seeds.map((s) => s.key), skipped: [] });
  deps.chatModel = scripted({ loop: [() => say('Happy to help.')] });
  const engine = createAssistantEngine(deps);
  deps.assistant = engine;
  deps.turnHints = [workflowHint];
  return { t, deps, db, mocks, engine };
}

// ───────────── the scripted model (FD-30's engine) ─────────────

const FLAGS: Classification['flags'] = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN: OutboundFlags = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };
const kindOf = (req: ChatRequest): 'classify' | 'check' | 'loop' => {
  const system = req.messages[0]?.content ?? '';
  if (system.startsWith('You sort the new messages')) return 'classify';
  if (system.startsWith('You check a reply')) return 'check';
  return 'loop';
};
const say = (content: string): ChatResponse => ({ content, tool_calls: [] });
const call = (name: string, args: unknown): ChatResponse => ({ content: null, tool_calls: [{ id: `call_${(seq += 1)}`, name, arguments: JSON.stringify(args) } satisfies ToolCall] });
/** The newest tool result the model was given, parsed. */
function lastTool(req: ChatRequest): { ok: boolean; value?: Record<string, unknown> } {
  const m = [...req.messages].reverse().find((x) => x.role === 'tool');
  return JSON.parse(m && m.role === 'tool' ? m.content : '{}') as { ok: boolean; value?: Record<string, unknown> };
}
type Offer = { slot_id: string; label: string };
const optionsIn = (req: ChatRequest): Offer[] => (lastTool(req).value?.options as Offer[]) ?? [];

/** The classifier cannot place the reply (no scenario, low confidence); the loop's rounds run in order, the last repeating. */
function scripted(s: { language?: 'en' | 'es'; loop: ((req: ChatRequest) => ChatResponse)[] }): FakeChatModel {
  let round = 0;
  return fakeChatModel((req) => {
    const kind = kindOf(req);
    if (kind === 'classify') {
      return { content: JSON.stringify({ scenario_key: null, confidence: 'low', language: s.language ?? 'en', reason: 'unclear', flags: FLAGS, summary: 'Replies to a follow-up.' }), tool_calls: [] };
    }
    if (kind === 'check') return { content: JSON.stringify(CLEAN), tool_calls: [] };
    const step = s.loop[Math.min(round, s.loop.length - 1)] as (req: ChatRequest) => ChatResponse;
    round += 1;
    return step(req);
  });
}

// ───────────── the people, the clock and the messages ─────────────

interface Pick {
  id: string;
  first_name: string;
  phone: string;
}

/**
 * One Atlantic patient the assistant can book by SMS (a lone number, texting preferred, a prophy recall, not the mock
 * carrier's undeliverable 0199 numbers) with no visit still to come: nobody else is left in the audience being read.
 */
function bookablePatient(db: Db): Pick {
  const row = db
    .prepare(
      `SELECT pt.id, pt.first_name, pt.phone FROM crm_patients pt
        WHERE pt.status = 'active' AND pt.preferred_language = 'en' AND pt.preferred_channel = 'sms' AND pt.contact_sms = 1 AND pt.recall_type = 'prophy'
          AND pt.phone IS NOT NULL AND pt.phone NOT LIKE '%0199'
          AND pt.phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
          AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = pt.id AND a.date >= ? AND a.status IN ('scheduled', 'confirmed'))
        ORDER BY pt.id LIMIT 1`,
    )
    .get(TODAY) as Pick | undefined;
  if (!row) throw new Error('no patient in the dataset to book');
  return row;
}

let phoneSeq = 40;
/** An invented patient in the mirror with a lone number, texting preferred and no email. */
function invented(db: Db, id: string, o: { recall_due?: string | null; last_visit?: string | null; first_name?: string }): string {
  phoneSeq += 1;
  const phone = `+160255501${phoneSeq}`;
  addCrmPatient(db, { id, phone, first_name: o.first_name ?? 'Quill', recall_due: o.recall_due ?? null, contact_email: false });
  db.prepare('UPDATE crm_patients SET last_visit = ? WHERE id = ?').run(o.last_visit ?? null, id);
  return phone;
}

/** Moves practice time to T0 + `ms`: saveDemoOffset holds at most 30 days, so the rest is real time passing. */
function moveTo(db: Db, ms: number): void {
  const offset = Math.min(ms, MAX_DEMO_OFFSET);
  clockMs = T0 + (ms - offset);
  saveDemoOffset(db, offset);
}
/** Real time passing, a minute at a time, so a reply is later than the message before it. */
const minutes = (n: number): void => void (clockMs += n * 60_000);

const tick = (r: Rig) => r.deps.scheduler.tick();

/** The person's text or email arrives, recorded as the inbound chain records it; `handlers` run on it (none: just recorded). */
async function personWrites(r: Rig, from: string, body: string, o: { channel?: 'sms' | 'email'; handlers?: Parameters<typeof handleInbound>[2] } = {}): Promise<number> {
  seq += 1;
  const channel = o.channel ?? 'sms';
  const message: NormalizedInbound = {
    channel,
    from,
    to: channel === 'sms' ? PRACTICE_PHONE : 'frontdesk@atlanticdental.example.com',
    body,
    subject: channel === 'email' ? 'Looking for a dentist' : null,
    media: [],
    provider_message_id: `${channel}_in_growth_${seq}`,
    received_at: now().toISOString(),
  };
  const id = handleInbound(r.deps, message, o.handlers ?? []).conversation.id;
  await inboundIdle();
  return id;
}

const outbound = (r: Rig, channel: 'sms' | 'email' = 'sms'): MockMessage[] =>
  listMockMessages(r.mocks.ctx, { channel })
    .filter((m) => m.direction === 'outbound')
    .sort((a, b) => a.seq - b.seq);
const sentTo = (r: Rig, to: string): string[] => outbound(r).filter((m) => m.to === to).map((m) => m.body);
const runsOf = (r: Rig, workflowKey: string) =>
  r.db.prepare('SELECT r.* FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE w.key = ? ORDER BY r.id').all(workflowKey) as Record<string, unknown>[];
const stepRows = (r: Rig, runId: number) =>
  r.db
    .prepare('SELECT step_id, kind, channel, outcome, message_id, conversation_id FROM workflow_run_steps WHERE run_id = ? ORDER BY id')
    .all(runId) as { step_id: string; kind: string; channel: string | null; outcome: string; message_id: number | null; conversation_id: number | null }[];

/** A step's text for a person: the seed's own wording with the placeholders filled and an empty name tidied. */
function textFor(seed: WorkflowSeed, stepId: string, firstName: string): string {
  const step = (seed.settings as CadenceSettings).steps.find((s) => s.id === stepId);
  if (!step || step.kind === 'task' || step.kind === 'call') throw new Error(`no message step ${stepId}`);
  return step.template
    .replaceAll('{first_name}', firstName)
    .replaceAll('{practice_name}', 'Atlantic Dental')
    .replaceAll('{practice_phone}', '(602) 555-0100')
    .replace(/ +([,.!?])/g, '$1');
}

/** The appointment Dentrix holds, by id. */
const dentrixAppointment = (r: Rig, id: string): Appointment | undefined => r.mocks.store.list<Appointment>('appointment').find((a) => a.id === id);

/** Dentrix learns the patient missed yesterday's visit (a copy of one of its own appointments), and the mirror syncs it. */
async function missesYesterday(r: Rig, patientId: string): Promise<string> {
  const template = r.mocks.store.list<Appointment>('appointment')[0] as Appointment;
  const id = `a_fd61_missed_${(seq += 1)}`;
  const at = new Date(T0 - DAY).toISOString();
  r.mocks.store.put<Appointment>('appointment', id, {
    ...template,
    id,
    patient_id: patientId,
    date: addDays(TODAY, -1),
    start: '09:00',
    end: '10:00',
    type: 'prophy',
    procedures: [],
    status: 'no_show',
    booked_by: 'staff',
    note: null,
    created_at: at,
    updated_at: at,
  });
  expect((await runFullSync(r.deps)).ok).toBe(true);
  // Every other no-show in the dataset is cleared in the mirror, so this one is the audience.
  r.db.prepare("UPDATE crm_appointments SET status = 'cancelled' WHERE status = 'no_show' AND id != ?").run(id);
  expect(noShow.members(r.db, noShow.parse({}), now()).map((m) => m.audience_ref)).toEqual([`appt:${id}`]);
  return id;
}

// ───────────── the flows ─────────────

describe('the growth workflows on the mocks', () => {
  it('a lead\'s follow-up goes out 24 hours after their first message on the same conversation, and their reply ends the run', async () => {
    const r = await rig([LEAD_FOLLOWUP_SEED]);
    const phone = '+16025550167';
    // Nobody in the dataset has this number, and no conversation exists yet: the lead is the whole audience.
    expect(r.db.prepare('SELECT COUNT(*) FROM crm_patients WHERE phone = ?').pluck().get(phone)).toBe(0);
    expect(leadNotBooked.members(r.db, leadNotBooked.parse({}), now())).toEqual([]);

    const conversation = await personWrites(r, phone, "Hi, I'm new in town and looking for a dentist");
    const first = new Date(T0).toISOString();
    expect(r.db.prepare('SELECT patient_id, identity, status FROM conversations WHERE id = ?').get(conversation)).toEqual({ patient_id: null, identity: 'unknown', status: 'open' });

    // The first tick enrols the conversation (not a patient) and waits for the 24th hour.
    await tick(r);
    const [run] = runsOf(r, 'speed_to_lead_followup');
    expect(run).toMatchObject({
      subject_kind: 'conversation',
      subject_id: String(conversation),
      conversation_id: conversation,
      patient_id: null,
      audience_ref: `conv:${conversation}`,
      anchor: first,
      state: 'active',
      next_step_id: 's1',
      next_due_at: new Date(T0 + DAY).toISOString(),
    });
    expect(outbound(r)).toEqual([]);

    // Just short of 24 hours: still nothing.
    moveTo(r.db, DAY - 60_000);
    await tick(r);
    expect(outbound(r)).toEqual([]);

    // At 24 hours it goes out, on the lead's own conversation: no second thread, no patient.
    moveTo(r.db, DAY);
    await tick(r);
    expect(sentTo(r, phone)).toEqual([textFor(LEAD_FOLLOWUP_SEED, 's1', '')]);
    expect(sentTo(r, phone)[0]?.startsWith('Hi, thanks for reaching out')).toBe(true);
    expect(r.db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'patient'").pluck().get()).toBe(1);
    const thread = listMessages(r.db, conversation).filter((m) => m.direction === 'out');
    expect(thread.map((m) => [m.author_kind, m.body])).toEqual([['workflow', textFor(LEAD_FOLLOWUP_SEED, 's1', '')]]);
    expect(run).toBeDefined();
    const runId = (run as { id: number }).id;
    expect(stepRows(r, runId)).toEqual([{ step_id: 's1', kind: 'message', channel: 'sms', outcome: 'sent', message_id: thread[0]?.id, conversation_id: conversation }]);
    expect(runsOf(r, 'speed_to_lead_followup')[0]).toMatchObject({ state: 'active', last_step_id: 's1', next_step_id: 's2', conversation_id: conversation });

    // Their reply ends the run before the next step, and nothing more is sent however far time goes.
    minutes(30);
    expect(await personWrites(r, phone, 'Yes, Thursday afternoon would be great')).toBe(conversation);
    minutes(1);
    await tick(r);
    expect(runsOf(r, 'speed_to_lead_followup')[0]).toMatchObject({ state: 'exited', exit_reason: 'replied', goal: null });
    for (const hours of [72, 80, 168, 200]) {
      moveTo(r.db, hours * HOUR);
      await tick(r);
    }
    expect(sentTo(r, phone)).toHaveLength(1);
    expect(stepRows(r, runId).map((s) => s.step_id)).toEqual(['s1']);
    expect(r.db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations'").pluck().get()).toBe(0);

    // The visit the assistant books on the thread later is still credited to the run, from the thread's visit_booked event.
    addEvent(r.db, conversation, 'visit_booked', { appointment_id: 'a_lead_one', rescheduled: false, via: 'wf:speed_to_lead_followup' }, { kind: 'assistant' });
    await tick(r);
    expect(runsOf(r, 'speed_to_lead_followup')[0]).toMatchObject({ state: 'exited', exit_reason: 'replied', goal: 'booked', goal_ref: 'a_lead_one' });
  });

  it('an email lead gets the follow-up as an email with the seed\'s subject, on the same conversation', async () => {
    const r = await rig([LEAD_FOLLOWUP_SEED]);
    const address = 'new.lead@example.com';
    const conversation = await personWrites(r, address, "Hello, I'd like to become a patient", { channel: 'email' });
    await tick(r);
    moveTo(r.db, DAY);
    await tick(r);
    const sent = outbound(r, 'email');
    expect(sent.map((m) => [m.to, m.subject, m.body.includes(textFor(LEAD_FOLLOWUP_SEED, 's1', ''))])).toEqual([[address, 'Your first visit at Atlantic Dental', true]]);
    expect(outbound(r)).toEqual([]);
    expect(r.db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'patient'").pluck().get()).toBe(1);
    expect(runsOf(r, 'speed_to_lead_followup')[0]).toMatchObject({ conversation_id: conversation, last_step_id: 's1', state: 'active' });
  });

  it('a no-show\'s reply rebooks through missed_visit, and the booking\'s via is wf:no_show_followup', async () => {
    const r = await rig([NO_SHOW_SEED]);
    // Off in Atlantic: the admin switches it on first, and nothing is sent before.
    expect(getWorkflow(r.db, 'no_show_followup')?.status).toBe('off');
    const p = bookablePatient(r.db);
    const missed = await missesYesterday(r, p.id);
    await tick(r);
    expect(outbound(r)).toEqual([]);
    expect(runsOf(r, 'no_show_followup')).toEqual([]);
    setStatus(r.db, 'no_show_followup', 'on');

    let first: Offer | undefined;
    r.deps.chatModel = scripted({
      // FD-162: the turn offers the times; the patient's pick of the first books it, in code, on the next.
      loop: [
        () => call('find_slots', { type: 'prophy' }),
        (req) => {
          const offered = optionsIn(req);
          first = offered[0];
          return say(`I have ${offered.map((o) => o.label).join(' or ')}. Which works for you?`);
        },
        () => say('Great, see you then!'),
      ],
    });

    // The miss is dated yesterday, so the day-1 text is due this morning.
    await tick(r);
    expect(sentTo(r, p.phone)).toEqual([textFor(NO_SHOW_SEED, 's1', p.first_name)]);
    const [run] = runsOf(r, 'no_show_followup');
    expect(run).toMatchObject({ subject_id: p.id, audience_ref: `appt:${missed}`, anchor: addDays(TODAY, -1), state: 'active', last_step_id: 's1', next_step_id: 's2' });

    minutes(60);
    const conversation = await personWrites(r, p.phone, 'Sorry I missed it, can I rebook?');
    minutes(1);
    // The reply ends the run before the booking is in the mirror: replied, no goal yet.
    await tick(r);
    expect(runsOf(r, 'no_show_followup')[0]).toMatchObject({ state: 'exited', exit_reason: 'replied', goal: null });
    expect(listEvents(r.db, conversation).filter((e) => e.type === 'visit_booked')).toEqual([]);

    minutes(1);
    const turn = await r.engine.runTurn(conversation, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('replied');
    // The classifier did not place the reply: the workflow's hint named the scenario and the via.
    expect(turn.steps.find((s) => s.kind === 'classified')?.detail).toMatchObject({ scenario_key: null, hint: 'workflow' });
    expect(turn.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'auto', scenario_key: 'missed_visit', via: 'wf:no_show_followup' });
    expect(listEvents(r.db, conversation).filter((e) => e.type === 'visit_booked')).toEqual([]);
    // The pick of the first offered time books it; the offer's turn named the scenario and the via.
    // A minute on, so the pick is newer than the offer that reached them: a reply, not proactive contact.
    minutes(1);
    await personWrites(r, p.phone, 'The first one works');
    const picked = await r.engine.runTurn(conversation, { signal: new AbortController().signal });
    expect(picked.outcome).toBe('replied');
    expect(picked.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'auto', scenario_key: 'missed_visit', via: 'wf:no_show_followup' });

    // One booking, by the assistant, carrying wf:no_show_followup.
    const booked = listEvents(r.db, conversation).filter((e) => e.type === 'visit_booked');
    expect(booked.map((e) => [e.actor_kind, (e.detail as { via: string }).via, (e.detail as { rescheduled: boolean }).rescheduled])).toEqual([['assistant', 'wf:no_show_followup', false]]);
    const appointmentId = (booked[0]?.detail as { appointment_id: string }).appointment_id;

    // It is the first offered slot, for a hygiene visit, in Dentrix itself.
    expect(first).toBeDefined();
    const offered = verifySlot(slotKey(KEY), first?.slot_id as string, conversation, realNowMs()) as SignedSlot;
    expect(dentrixAppointment(r, appointmentId)).toMatchObject({ patient_id: p.id, type: 'prophy', date: offered.date, start: offered.start, booked_by: 'assistant' });
    expect(sentTo(r, p.phone).at(-1)).toBe(`You're booked for ${first?.label}.`);

    // The booking refreshed this patient in the mirror: the next tick credits the goal to the run that exited replied.
    minutes(1);
    await tick(r);
    expect(runsOf(r, 'no_show_followup')[0]).toMatchObject({ state: 'exited', exit_reason: 'replied', goal: 'booked', goal_ref: appointmentId });
    const wf = getWorkflow(r.db, 'no_show_followup') as NonNullable<ReturnType<typeof getWorkflow>>;
    expect(cadenceLive(r.db, { ...wf, settings: wf.settings as CadenceSettings }, now())).toMatchObject({ goals_30d: 1, by_assistant_30d: 1 });
    // The workflow sent the one text; the reply that followed was the assistant's.
    expect(stepRows(r, (run as { id: number }).id).map((s) => [s.step_id, s.outcome])).toEqual([['s1', 'sent']]);
  });

  it('reactivation never enrols a patient who is in an active recall run', async () => {
    const r = await rig([RECALL_SEED, REACTIVATION_SEED]);
    // Only invented patients are left in either audience.
    r.db.prepare('UPDATE crm_patients SET recall_due = NULL, last_visit = NULL').run();
    const longAgo = '2024-06-01';
    const both = invented(r.db, 'p_both', { recall_due: addDays(TODAY, -1), last_visit: longAgo });
    const only = invented(r.db, 'p_only', { last_visit: longAgo, first_name: 'Orla' });
    expect(dormant.members(r.db, dormant.parse({}), now()).map((m) => m.subject_id)).toEqual(['p_both', 'p_only']);

    await tick(r);
    // Recall goes first (CADENCE_PRIORITY) and takes p_both; reactivation takes only p_only.
    expect(runsOf(r, 'recall').map((x) => x.subject_id)).toEqual(['p_both']);
    expect(runsOf(r, 'reactivation').map((x) => [x.subject_id, x.audience_ref, x.state])).toEqual([['p_only', `dormant:${longAgo}`, 'active']]);
    expect(sentTo(r, both)).toHaveLength(1);
    expect(sentTo(r, only)).toEqual([textFor(REACTIVATION_SEED, 's1', 'Orla')]);
    // The cause is the recall run: the engine names it as the reason p_both was left out.
    const react = getWorkflow(r.db, 'reactivation') as NonNullable<ReturnType<typeof getWorkflow>>;
    const out = enrolment(r.db, { ...react, settings: react.settings as CadenceSettings }, dormant, now());
    expect(out.eligible).toEqual([]);
    expect(out.excluded.in_other_run).toBe(1);

    // Days later, still in recall: still not in reactivation.
    moveTo(r.db, 3 * DAY);
    await tick(r);
    expect(runsOf(r, 'reactivation').map((x) => x.subject_id)).toEqual(['p_only']);

    // Once the recall run ends, the patient is dormant and unbooked, so reactivation takes them.
    const recallRun = runsOf(r, 'recall')[0] as { id: number };
    stopRun(r.db, recallRun.id, { kind: 'system' });
    await tick(r);
    expect(runsOf(r, 'reactivation').map((x) => x.subject_id)).toEqual(['p_only', 'p_both']);
  });
});
