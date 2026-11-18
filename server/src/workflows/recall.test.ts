// The Recall workflow end to end (FD-47): the seed on FD-44's engine, over FD-7's mock Dentrix and messaging providers,
// the mirror synced by runFullSync, FD-30's engine behind a scripted model, and the scheduler ticked by hand. A
// patient's replies are recorded as the inbound chain records them; the clock is frozen on Tuesday 2026-11-10 at 10:00
// in Phoenix and moves by saveDemoOffset.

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
import { listEvents, listMessages } from '../conversations/core.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/index.js';
import { isOptedOut, optOutHandler } from '../gate/optOut.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment } from '../integrations/contracts/pms.js';
import { now, realNowMs, setClockForTests } from '../lib/clock.js';
import { addDays, localParts } from '../lib/time.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule, type MockMessage } from '../mocks/messaging/module.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { recallDue } from './audiences/recallDue.js';
import { cadenceLive } from './live.js';
import { WORKFLOW_SENDS } from './scheduler.js';
import { RECALL_SEED } from './seeds/recall.js';
import { getWorkflow, seedWorkflows } from './store.js';
import { workflowHint } from './hint.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z'); // Tuesday 10:00 in Phoenix
const TODAY = '2026-11-10';
const DAY = 86_400_000;
const MAX_DEMO_OFFSET = 30 * DAY; // practice/demoTime.ts
const PRACTICE_PHONE = '+16025550100';
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
const STOP_ES = 'Responda STOP para no recibir más mensajes.';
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

/** The real app over the mock Dentrix and messaging providers; the mirror synced; the Recall seed on; outreach switched on. */
async function rig(): Promise<Rig> {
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
  expect(seedWorkflows(db, 'atlantic', [RECALL_SEED])).toEqual({ written: ['recall'], skipped: [] });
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
      return { content: JSON.stringify({ scenario_key: null, confidence: 'low', language: s.language ?? 'en', reason: 'unclear', flags: FLAGS, summary: 'Replies to a reminder.' }), tool_calls: [] };
    }
    if (kind === 'check') return { content: JSON.stringify(CLEAN), tool_calls: [] };
    const step = s.loop[Math.min(round, s.loop.length - 1)] as (req: ChatRequest) => ChatResponse;
    round += 1;
    return step(req);
  });
}

// ───────────── the patients, the clock and the messages ─────────────

interface Pick {
  id: string;
  first_name: string;
  phone: string;
  language: string;
}

/**
 * One Atlantic patient the assistant can book by SMS (a lone number, texting preferred, a prophy recall, not the
 * mock carrier's undeliverable 0199 numbers), made the only member: every other patient's due date is cleared in the
 * mirror, and this one's is yesterday's, so the due-date SMS (s2) is the step due now.
 */
function onlyMember(db: Db, language: 'en' | 'es'): Pick {
  const row = db
    .prepare(
      `SELECT id, first_name, phone, preferred_language AS language FROM crm_patients
        WHERE status = 'active' AND preferred_language = ? AND preferred_channel = 'sms' AND contact_sms = 1 AND recall_type = 'prophy'
          AND phone IS NOT NULL AND phone NOT LIKE '%0199'
          AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
          AND id IN (SELECT value FROM json_each(?))
        ORDER BY id LIMIT 1`,
    )
    .get(language, JSON.stringify(recallDue.members(db, recallDue.parse({}), now()).map((m) => m.subject_id))) as Pick | undefined;
  if (!row) throw new Error(`no ${language} patient in the dataset to book`);
  db.prepare('UPDATE crm_patients SET recall_due = NULL WHERE id != ?').run(row.id);
  db.prepare('UPDATE crm_patients SET recall_due = ? WHERE id = ?').run(addDays(TODAY, -1), row.id);
  return row;
}

/** Clears every due date in the mirror: the test then writes its own invented patients. */
const clearDueDates = (db: Db): void => void db.prepare('UPDATE crm_patients SET recall_due = NULL').run();

let phoneSeq = 40;
function invented(db: Db, id: string, o: { recall_due: string; first_name?: string }): string {
  phoneSeq += 1;
  const phone = `+160255501${phoneSeq}`;
  addCrmPatient(db, { id, phone, first_name: o.first_name ?? 'Quill', recall_due: o.recall_due, contact_email: false });
  return phone;
}

function appt(db: Db, patient: string, o: { date: string; type: string; status?: string }): void {
  seq += 1;
  db.prepare(
    `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
     VALUES (?, ?, 'pr_test', ?, '09:00', '10:00', ?, '[]', ?, 'staff', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
  ).run(`a_inv_${seq}`, patient, o.date, o.type, o.status ?? 'scheduled');
}

/**
 * Moves practice time to T0 + `ms`. saveDemoOffset holds at most 30 days, so the rest is real time passing: the frozen
 * instant moves in a whole block and the demo offset carries the remainder.
 */
function moveTo(db: Db, ms: number): void {
  const offset = Math.min(ms, MAX_DEMO_OFFSET);
  clockMs = T0 + (ms - offset);
  saveDemoOffset(db, offset);
}
/** Real time passing, a minute at a time, so a reply is later than the message before it. */
const minutes = (n: number): void => void (clockMs += n * 60_000);

const tick = (r: Rig) => r.deps.scheduler.tick();

/** The patient's text arrives, recorded as the inbound chain records it; `handlers` run on it (none: just recorded). */
async function patientWrites(r: Rig, from: string, body: string, handlers: Parameters<typeof handleInbound>[2] = []): Promise<number> {
  seq += 1;
  const message: NormalizedInbound = {
    channel: 'sms',
    from,
    to: PRACTICE_PHONE,
    body,
    subject: null,
    media: [],
    provider_message_id: `sms_in_recall_${seq}`,
    received_at: now().toISOString(),
  };
  const id = handleInbound(r.deps, message, handlers).conversation.id;
  await inboundIdle();
  return id;
}

const outbound = (r: Rig, channel: 'sms' | 'email' = 'sms'): MockMessage[] =>
  listMockMessages(r.mocks.ctx, { channel })
    .filter((m) => m.direction === 'outbound')
    .sort((a, b) => a.seq - b.seq);
const sentTo = (r: Rig, to: string): string[] => outbound(r).filter((m) => m.to === to).map((m) => m.body);
const runOf = (r: Rig, patient: string) => r.db.prepare('SELECT * FROM workflow_runs WHERE subject_id = ? ORDER BY id DESC LIMIT 1').get(patient) as Record<string, unknown> | undefined;
const stepRows = (r: Rig, patient: string) =>
  r.db
    .prepare('SELECT s.step_id, s.kind, s.channel, s.outcome, s.message_id FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id WHERE w.subject_id = ? ORDER BY s.id')
    .all(patient) as { step_id: string; kind: string; channel: string | null; outcome: string; message_id: number | null }[];

// ───────────── what the seed says, filled the way a patient reads it ─────────────

const seedSteps = (RECALL_SEED.settings as CadenceSettings).steps;
/** A step's text for a patient: the seed's own wording with the three placeholders replaced. */
function textFor(stepId: string, language: string | null, firstName: string): string {
  const step = seedSteps.find((s) => s.id === stepId);
  if (!step || step.kind === 'task') throw new Error(`no message step ${stepId}`);
  const texts = step.kind === 'call' ? step.fallback : step;
  const raw = language === 'es' ? (texts.template_es as string) : texts.template;
  return raw.replaceAll('{first_name}', firstName).replaceAll('{practice_name}', 'Atlantic Dental').replaceAll('{practice_phone}', '(602) 555-0100');
}

/** The appointment Dentrix holds, by id. */
const dentrixAppointment = (r: Rig, id: string): Appointment | undefined => r.mocks.store.list<Appointment>('appointment').find((a) => a.id === id);

// ───────────── the flow ─────────────

describe('the Recall workflow on the mocks', () => {
  it('a tick sends at most 10 recall messages, each recorded in the patient\'s conversation and the mock outbox', async () => {
    const r = await rig();
    // Counted before the tick, on the Atlantic dataset at this frozen time (the report's decision 2 figures).
    const members = recallDue.members(r.db, recallDue.parse({}), now());
    expect(members.length).toBeGreaterThan(WORKFLOW_SENDS);

    const result = await tick(r);
    // 10 is the cap a workflow gets in one tick (scheduler.ts WORKFLOW_SENDS); the audience is far larger.
    expect(result).toMatchObject({ workflows: 1, sends: WORKFLOW_SENDS });
    const runs = r.db.prepare('SELECT COUNT(*) FROM workflow_runs').pluck().get() as number;
    expect(runs).toBeGreaterThan(WORKFLOW_SENDS);

    const sent = r.db
      .prepare(
        `SELECT s.step_id, s.channel, s.message_id, w.subject_id FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id WHERE s.outcome = 'sent' ORDER BY s.id`,
      )
      .all() as { step_id: string; channel: 'sms' | 'email'; message_id: number; subject_id: string }[];
    expect(sent).toHaveLength(WORKFLOW_SENDS);
    expect(new Set(sent.map((s) => s.subject_id)).size).toBe(WORKFLOW_SENDS);
    // Nobody else was texted or emailed.
    expect(outbound(r).length + outbound(r, 'email').length).toBe(WORKFLOW_SENDS);

    for (const s of sent) {
      const p = r.db.prepare('SELECT first_name, preferred_language, phone, email FROM crm_patients WHERE id = ?').get(s.subject_id) as {
        first_name: string;
        preferred_language: string;
        phone: string | null;
        email: string | null;
      };
      const want = textFor(s.step_id, p.preferred_language, p.first_name);
      const address = s.channel === 'sms' ? p.phone : p.email;
      // The mock provider got it, once, at the patient's address.
      expect(outbound(r, s.channel).filter((m) => m.to === address && m.body === want), `${s.subject_id} ${s.step_id}`).toHaveLength(1);
      // And the patient's conversation holds it, written by the workflow.
      const conversation = r.db.prepare("SELECT id FROM conversations WHERE kind = 'patient' AND channel = ? AND address = ?").pluck().get(s.channel, address) as number;
      const message = listMessages(r.db, conversation).find((m) => m.id === s.message_id);
      expect(message, `${s.subject_id} message`).toMatchObject({ direction: 'out', author_kind: 'workflow', body: want });
    }
  });

  it('a "Yes please" to the due-date SMS runs recall_reply through the hint, books the first offered hygiene slot via wf:recall, and the run exits replied with goal booked once the mirror refreshes', async () => {
    const r = await rig();
    const p = onlyMember(r.db, 'en');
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

    await tick(r);
    expect(sentTo(r, p.phone)).toEqual([textFor('s2', 'en', p.first_name)]);
    const run = runOf(r, p.id) as { id: number };
    expect(run).toMatchObject({ state: 'active', last_step_id: 's2', next_step_id: 's3' });

    minutes(60);
    const conversation = await patientWrites(r, p.phone, 'Yes please');
    minutes(1);
    // The reply ends the run before the booking is in the mirror: replied, no goal yet.
    await tick(r);
    expect(runOf(r, p.id)).toMatchObject({ state: 'exited', exit_reason: 'replied', goal: null });
    expect(listEvents(r.db, conversation).filter((e) => e.type === 'visit_booked')).toEqual([]);

    minutes(1);
    const turn = await r.engine.runTurn(conversation, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('replied');
    // The classifier did not place the reply: the workflow's hint named the scenario and the via.
    expect(turn.steps.find((s) => s.kind === 'classified')?.detail).toMatchObject({ scenario_key: null, hint: 'workflow' });
    expect(turn.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'auto', scenario_key: 'recall_reply', via: 'wf:recall' });
    expect(listEvents(r.db, conversation).filter((e) => e.type === 'visit_booked')).toEqual([]);
    // The pick of the first offered time books it; the offer's turn named the scenario and the via.
    // A minute on, so the pick is newer than the offer that reached them: a reply, not proactive contact.
    minutes(1);
    await patientWrites(r, p.phone, 'The first one works');
    const picked = await r.engine.runTurn(conversation, { signal: new AbortController().signal });
    expect(picked.outcome).toBe('replied');
    expect(picked.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'auto', scenario_key: 'recall_reply', via: 'wf:recall' });

    // One booking, by the assistant, carrying wf:recall.
    const booked = listEvents(r.db, conversation).filter((e) => e.type === 'visit_booked');
    expect(booked.map((e) => [e.actor_kind, (e.detail as { via: string }).via, (e.detail as { rescheduled: boolean }).rescheduled])).toEqual([['assistant', 'wf:recall', false]]);
    const appointmentId = (booked[0]?.detail as { appointment_id: string }).appointment_id;

    // It is the first offered slot, for a hygiene visit, in Dentrix itself.
    expect(first).toBeDefined();
    const offered = verifySlot(slotKey(KEY), first?.slot_id as string, conversation, realNowMs()) as SignedSlot;
    expect(offered.type).toBe('prophy');
    expect(dentrixAppointment(r, appointmentId)).toMatchObject({ patient_id: p.id, type: 'prophy', date: offered.date, start: offered.start, booked_by: 'assistant' });
    expect(sentTo(r, p.phone).at(-1)).toBe(`You're booked for ${first?.label}.`);

    // The booking refreshed this patient in the mirror: the next tick credits the goal to the run that exited replied.
    minutes(1);
    await tick(r);
    expect(runOf(r, p.id)).toMatchObject({ state: 'exited', exit_reason: 'replied', goal: 'booked', goal_ref: appointmentId });
    // And it counts as the assistant's, from the visit_booked event, not as staff's.
    const wf = getWorkflow(r.db, 'recall') as NonNullable<ReturnType<typeof getWorkflow>>;
    expect(cadenceLive(r.db, { ...wf, settings: wf.settings as CadenceSettings }, now())).toMatchObject({ goals_30d: 1, by_assistant_30d: 1 });
    // The workflow sent the one text; the reply that followed was the assistant's.
    expect(stepRows(r, p.id).map((s) => [s.step_id, s.outcome])).toEqual([['s2', 'sent']]);
  });

  it('a Spanish patient gets the Spanish text and a Spanish reply books the same way', async () => {
    const r = await rig();
    const p = onlyMember(r.db, 'es');
    let first: Offer | undefined;
    r.deps.chatModel = scripted({
      language: 'es',
      // FD-162: the turn offers the times; the patient's pick of the first books it, in code, on the next.
      loop: [
        () => call('find_slots', { type: 'prophy' }),
        (req) => {
          const offered = optionsIn(req);
          first = offered[0];
          return say(`Tengo ${offered.map((o) => o.label).join(' o ')}. ¿Cuál le queda mejor?`);
        },
        () => say('¡Perfecto, nos vemos!'),
      ],
    });

    await tick(r);
    const text = sentTo(r, p.phone);
    expect(text).toEqual([textFor('s2', 'es', p.first_name)]);
    expect(text[0]?.endsWith(STOP_ES)).toBe(true);
    expect(text[0]).not.toBe(textFor('s2', 'en', p.first_name));

    minutes(60);
    const conversation = await patientWrites(r, p.phone, 'Sí, por favor');
    minutes(1);
    const turn = await r.engine.runTurn(conversation, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('replied');
    expect(turn.steps.find((s) => s.kind === 'classified')?.detail).toMatchObject({ language: 'es', scenario_key: null, hint: 'workflow' });
    expect(turn.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'auto', scenario_key: 'recall_reply', via: 'wf:recall' });
    // The model was told to answer in Spanish, and the slots it read out are labelled in Spanish.
    const loopSystem = (r.deps.chatModel as FakeChatModel).requests.find((q) => kindOf(q) === 'loop')?.messages[0]?.content ?? '';
    expect(loopSystem).toContain('Answer in Spanish.');
    expect(first?.label).toMatch(/^(lun|mar|mié|jue|vie|sáb|dom) \d{1,2} \S+ a las? /i);
    // A minute on, so the pick is newer than the offer that reached them: a reply, not proactive contact.
    minutes(1);
    await patientWrites(r, p.phone, 'La primera, por favor');
    expect((await r.engine.runTurn(conversation, { signal: new AbortController().signal })).outcome).toBe('replied');

    const booked = listEvents(r.db, conversation).filter((e) => e.type === 'visit_booked');
    expect(booked.map((e) => (e.detail as { via: string }).via)).toEqual(['wf:recall']);
    const appointmentId = (booked[0]?.detail as { appointment_id: string }).appointment_id;
    expect(dentrixAppointment(r, appointmentId)).toMatchObject({ patient_id: p.id, type: 'prophy', booked_by: 'assistant' });
    expect(sentTo(r, p.phone).at(-1)).toBe(`Su cita quedó para ${first?.label}.`);
  });

  it('STOP exits the run opted_out and nothing more is sent to that number', async () => {
    const r = await rig();
    const p = onlyMember(r.db, 'en');
    // Texting is this patient's only channel: opted_out is every usable channel opted out, so a patient who also has an
    // email on file would leave on the reply instead (the engine's order of exits).
    r.db.prepare('UPDATE crm_patients SET contact_email = 0 WHERE id = ?').run(p.id);
    await tick(r);
    expect(sentTo(r, p.phone)).toEqual([textFor('s2', 'en', p.first_name)]);

    minutes(30);
    await patientWrites(r, p.phone, 'STOP', [optOutHandler]);
    minutes(1);
    expect(isOptedOut(r.db, 'sms', p.phone)).toBe(true);
    await tick(r);
    expect(runOf(r, p.id)).toMatchObject({ state: 'exited', exit_reason: 'opted_out' });
    const rowsAfterStop = stepRows(r, p.id).length;

    // The one text after STOP is the confirmation FD-16 sends; the cadence's later steps never go out, however far demo time moves.
    for (const days of [14, 30, 60, 90, 120]) {
      moveTo(r.db, days * DAY);
      await tick(r);
    }
    const texts = sentTo(r, p.phone);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toMatch(/^You're unsubscribed from Atlantic Dental texts\./);
    expect(stepRows(r, p.id)).toHaveLength(rowsAfterStop);
    expect(runOf(r, p.id)).toMatchObject({ state: 'exited', exit_reason: 'opted_out' });
  });

  it('with no reply, demo time moved to +90 days walks the run through every step (the calls as SMS), then opens one Front Office task and completes the run', async () => {
    const r = await rig();
    clearDueDates(r.db);
    // Due 30 days out: the first step (30 days before) is today's; the last is 90 days after the due date.
    const due = addDays(TODAY, 30);
    const phone = invented(r.db, 'p_walk', { recall_due: due });
    r.db.prepare("UPDATE crm_patients SET preferred_channel = 'sms' WHERE id = 'p_walk'").run();

    // A tick every practice day at 10:00 until past +90 days from the due date (30 + 90 = 120 days from now).
    const sentOn: string[] = [];
    for (let d = 0; d <= 125; d += 1) {
      moveTo(r.db, d * DAY);
      const before = sentTo(r, phone).length;
      await tick(r);
      if (sentTo(r, phone).length > before) sentOn.push(addDays(TODAY, d));
    }

    // Each step is on its day at 10:00, the Sunday one (due 2027-01-24) on Monday, when the send window next opens.
    expect(sentOn).toEqual(['2026-11-10', '2026-12-10', '2026-12-24', '2027-01-09', '2027-01-25', '2027-02-08', '2027-03-10']);
    expect(localParts(new Date(T0), PRACTICE_TIME_ZONE).time).toBe('10:00');
    expect(sentTo(r, phone)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7'].map((id) => textFor(id, 'en', 'Quill')));
    // The calls went out as SMS.
    expect(stepRows(r, 'p_walk').map((s) => [s.step_id, s.kind, s.channel, s.outcome])).toEqual([
      ['s1', 'message', 'sms', 'sent'],
      ['s2', 'message', 'sms', 'sent'],
      ['s3', 'message', 'sms', 'sent'],
      ['s4', 'assistant', 'sms', 'sent'],
      ['s5', 'call', 'sms', 'sent'],
      ['s6', 'call', 'sms', 'sent'],
      ['s7', 'message', 'sms', 'sent'],
    ]);
    expect(outbound(r, 'email')).toEqual([]);

    // Exhausted: one task for Front Office, and the run is completed.
    const run = runOf(r, 'p_walk') as { id: number };
    expect(run).toMatchObject({ state: 'completed', exit_reason: 'exhausted', goal: null });
    const tasks = r.db
      .prepare(
        `SELECT c.title, t.key AS team, c.ops_ref FROM conversations c JOIN teams t ON t.id = c.team_id
          WHERE c.kind = 'operations' AND c.ops_type = 'workflow_task'`,
      )
      .all();
    expect(tasks).toEqual([{ title: 'Recall: no reply after 90 days', team: 'front_office', ops_ref: `wf:${run.id}:exhausted` }]);
  });

  it('a patient with a future hygiene visit is never enrolled', async () => {
    const r = await rig();
    clearDueDates(r.db);
    const yesterday = addDays(TODAY, -1);
    const phones = {
      a_sched: invented(r.db, 'p_sched', { recall_due: yesterday }),
      a_conf: invented(r.db, 'p_conf', { recall_due: yesterday }),
      a_filling: invented(r.db, 'p_filling', { recall_due: yesterday }),
      a_plain: invented(r.db, 'p_plain', { recall_due: yesterday }),
    };
    appt(r.db, 'p_sched', { date: addDays(TODAY, 14), type: 'prophy', status: 'scheduled' });
    appt(r.db, 'p_conf', { date: addDays(TODAY, 21), type: 'perio_maint', status: 'confirmed' });
    appt(r.db, 'p_filling', { date: addDays(TODAY, 14), type: 'filling', status: 'scheduled' });

    await tick(r);
    // The two without a hygiene visit coming up are texted; the two with one have no run at all.
    expect(sentTo(r, phones.a_plain)).toEqual([textFor('s2', 'en', 'Quill')]);
    expect(sentTo(r, phones.a_filling)).toEqual([textFor('s2', 'en', 'Quill')]);
    expect(sentTo(r, phones.a_sched)).toEqual([]);
    expect(sentTo(r, phones.a_conf)).toEqual([]);
    expect(r.db.prepare("SELECT subject_id FROM workflow_runs ORDER BY subject_id").pluck().all()).toEqual(['p_filling', 'p_plain']);

    // Still none days on, while the visits stand ...
    moveTo(r.db, 5 * DAY);
    await tick(r);
    expect(r.db.prepare("SELECT subject_id FROM workflow_runs ORDER BY subject_id").pluck().all()).toEqual(['p_filling', 'p_plain']);
    // ... and the visit is the reason: once Dentrix cancels it, the patient is enrolled.
    r.db.prepare("UPDATE crm_appointments SET status = 'cancelled' WHERE patient_id = 'p_sched'").run();
    await tick(r);
    expect(r.db.prepare("SELECT subject_id FROM workflow_runs ORDER BY subject_id").pluck().all()).toEqual(['p_filling', 'p_plain', 'p_sched']);
    expect(leftOut(r)).toEqual(['p_conf']);
  });
});

/** Patients in the mirror with a hygiene visit still to come and no run: what the audience leaves out. */
function leftOut(r: Rig): string[] {
  return r.db
    .prepare(
      `SELECT id FROM crm_patients WHERE recall_due IS NOT NULL AND id NOT IN (SELECT subject_id FROM workflow_runs) ORDER BY id`,
    )
    .pluck()
    .all() as string[];
}
