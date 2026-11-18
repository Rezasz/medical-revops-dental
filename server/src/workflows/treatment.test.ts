// The Treatment follow-up workflow end to end (FD-49): the seed on FD-44's engine, over FD-7's mock Dentrix and messaging providers,
// the mirror synced by runFullSync, FD-30's engine behind a scripted model, and the scheduler ticked by hand. A
// patient's replies are recorded as the inbound chain records them; the clock is frozen on Tuesday 2026-11-10 at 10:00
// in Phoenix and moves by saveDemoOffset.

import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, fakeChatModel, testEnv, TEST_SETTINGS_KEY, type FakeChatModel, type TestApp } from '../../test/helpers.js';
import { createAssistantEngine, type AssistantEngine } from '../assistant/engine.js';
import type { Classification, OutboundFlags } from '../assistant/classify.js';
import { handleInbound, inboundIdle } from '../channels/inbound.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import type { NormalizedInbound } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { CadenceSettings, ChatRequest, ChatResponse, ToolCall } from '../contracts.js';
import { listEvents } from '../conversations/core.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/index.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { now, setClockForTests } from '../lib/clock.js';
import { addDays, localParts } from '../lib/time.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule, type MockMessage } from '../mocks/messaging/module.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { treatmentUnscheduled } from './audiences/treatmentUnscheduled.js';
import { WORKFLOW_SENDS } from './scheduler.js';
import { TREATMENT_SEED } from './seeds/treatment.js';
import { seedWorkflows } from './store.js';
import { upgradeTreatmentScenario } from '../treatment/reasons.js';
import { workflowHint } from './hint.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z'); // Tuesday 10:00 in Phoenix
const TODAY = '2026-11-10';
const DAY = 86_400_000;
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
  expect(seedWorkflows(db, 'atlantic', [TREATMENT_SEED])).toEqual({ written: ['treatment_followup'], skipped: [] });
  // What boot does under the Atlantic profile (services.ts).
  upgradeTreatmentScenario(db);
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

// ───────────── the patient, the clock and the messages ─────────────

interface Pick {
  id: string;
  first_name: string;
  phone: string;
  plan_id: string;
}

/**
 * One Atlantic patient the assistant can text (a lone number, texting preferred, not the mock carrier's undeliverable
 * 0199 numbers) with an open plan that has a proposed A or B item, made the only member: every other plan is closed in the
 * mirror, and this one was presented 10 days ago: a run starts at the first step due no earlier than 7 days ago, which is
 * the day 7 assistant step (s2), overdue by 3 days and so sent in the first tick.
 */
function onlyMember(db: Db): Pick {
  const row = db
    .prepare(
      `SELECT pt.id, pt.first_name, pt.phone, p.id AS plan_id FROM crm_patients pt JOIN crm_treatment_plans p ON p.patient_id = pt.id
        WHERE pt.status = 'active' AND pt.preferred_language = 'en' AND pt.preferred_channel = 'sms' AND pt.contact_sms = 1
          AND pt.phone IS NOT NULL AND pt.phone NOT LIKE '%0199'
          AND pt.phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
          AND p.status = 'open' AND p.id IN (SELECT value FROM json_each(?))
        ORDER BY pt.id LIMIT 1`,
    )
    .get(JSON.stringify(treatmentUnscheduled.members(db, treatmentUnscheduled.parse({}), now()).map((m) => m.audience_ref.slice('plan:'.length)))) as Pick | undefined;
  if (!row) throw new Error('no patient in the dataset to follow up');
  db.prepare("UPDATE crm_treatment_plans SET status = 'closed' WHERE id != ?").run(row.plan_id);
  db.prepare('UPDATE crm_treatment_plans SET created_on = ? WHERE id = ?').run(addDays(TODAY, -10), row.plan_id);
  return row;
}

/** Every item on the plan, as Dentrix would show it once the visit is booked. */
const scheduleAll = (db: Db, planId: string): void =>
  void db.prepare("UPDATE crm_treatment_plans SET items = (SELECT json_group_array(json_set(value, '$.status', 'scheduled')) FROM json_each(items)) WHERE id = ?").run(planId);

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
async function patientWrites(r: Rig, from: string, body: string): Promise<number> {
  seq += 1;
  const message: NormalizedInbound = {
    channel: 'sms',
    from,
    to: PRACTICE_PHONE,
    body,
    subject: null,
    media: [],
    provider_message_id: `sms_in_treatment_${seq}`,
    received_at: now().toISOString(),
  };
  const id = handleInbound(r.deps, message, []).conversation.id;
  await inboundIdle();
  return id;
}

const outbound = (r: Rig): MockMessage[] =>
  listMockMessages(r.mocks.ctx, { channel: 'sms' })
    .filter((m) => m.direction === 'outbound')
    .sort((a, b) => a.seq - b.seq);
const sentTo = (r: Rig, to: string): string[] => outbound(r).filter((m) => m.to === to).map((m) => m.body);
const runOf = (r: Rig, patient: string) => r.db.prepare('SELECT * FROM workflow_runs WHERE subject_id = ? ORDER BY id DESC LIMIT 1').get(patient) as Record<string, unknown> | undefined;
const stepRows = (r: Rig, patient: string) =>
  r.db
    .prepare('SELECT s.step_id, s.kind, s.channel, s.outcome FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id WHERE w.subject_id = ? ORDER BY s.id')
    .all(patient) as { step_id: string; kind: string; channel: string | null; outcome: string }[];
const reasonsOf = (r: Rig, patient: string) =>
  r.db.prepare('SELECT reason, follow_up_on, source, actor_kind, plan_id, run_id FROM treatment_reasons WHERE patient_id = ? ORDER BY id').all(patient);

const seedSteps = (TREATMENT_SEED.settings as CadenceSettings).steps;
/** A step's text for a patient: the seed's own wording with the three placeholders replaced. */
function textFor(stepId: string, firstName: string): string {
  const step = seedSteps.find((s) => s.id === stepId);
  if (!step || step.kind === 'task' || step.kind === 'call') throw new Error(`no message step ${stepId}`);
  return step.template.replaceAll('{first_name}', firstName).replaceAll('{practice_name}', 'Atlantic Dental').replaceAll('{practice_phone}', '(602) 555-0100');
}

/** The reply that starts the quiet period and the assistant's turn that answers it. */
async function patientReplies(r: Rig, p: Pick, text: string): Promise<{ conversation: number; turn: Awaited<ReturnType<AssistantEngine['runTurn']>> }> {
  minutes(60);
  const conversation = await patientWrites(r, p.phone, text);
  minutes(1);
  const turn = await r.engine.runTurn(conversation, { signal: new AbortController().signal });
  return { conversation, turn };
}

// ───────────── the flow ─────────────

describe('the Treatment follow-up workflow on the mocks', () => {
  it('a tick sends at most 10 follow-ups, best priority first, each from a plan that has a proposed item', async () => {
    const r = await rig();
    const members = treatmentUnscheduled.members(r.db, treatmentUnscheduled.parse({}), now());
    // The Atlantic dataset at this frozen time: the members with default params (priorities A and B, 365 days).
    expect(members.length).toBeGreaterThan(WORKFLOW_SENDS);
    const ranks = members.map((m) => m.rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(new Set(members.map((m) => m.subject_id)).size).toBe(members.length);
    expect(ranks.filter((x) => x === 0).length).toBeGreaterThanOrEqual(1);

    const result = await tick(r);
    expect(result).toMatchObject({ workflows: 1 });
    const sent = r.db
      .prepare(`SELECT w.subject_id, w.rank, s.step_id FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id WHERE s.outcome = 'sent' ORDER BY s.id`)
      .all() as { subject_id: string; rank: number; step_id: string }[];
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThanOrEqual(WORKFLOW_SENDS);
    expect(outbound(r).length).toBeLessThanOrEqual(WORKFLOW_SENDS);
    // Best first: the sends are of priority A plans while any are due, never a B before an A.
    const sentRanks = sent.map((s) => s.rank);
    expect(sentRanks).toEqual([...sentRanks].sort((a, b) => a - b));
    expect(sentRanks[0]).toBe(0);
  });

  /** The first tick sends s2; the patient says `text`, and the assistant records `reason` with a date `days` on. */
  async function patientHolds(reason: 'spouse' | 'wait', days: number, text: string) {
    const r = await rig();
    const p = onlyMember(r.db);
    const date = addDays(TODAY, days);
    let seen: Record<string, unknown> | undefined;
    r.deps.chatModel = scripted({
      loop: [
        () => call('record_treatment_reason', { reason, follow_up_on: date }),
        (req) => {
          seen = lastTool(req).value;
          return say('Of course. We will check in with you then.');
        },
      ],
    });

    await tick(r);
    expect(sentTo(r, p.phone)).toEqual([textFor('s2', p.first_name)]);
    expect(runOf(r, p.id)).toMatchObject({ state: 'active', last_step_id: 's2', next_step_id: 's3', audience_ref: `plan:${p.plan_id}` });

    const { conversation, turn } = await patientReplies(r, p, text);
    expect(turn.outcome).toBe('replied');
    expect(turn.steps.find((s) => s.kind === 'classified')?.detail).toMatchObject({ scenario_key: null, hint: 'workflow' });
    expect(turn.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'auto', scenario_key: 'treatment_followup', via: 'wf:treatment_followup' });

    // The reason is one row, the assistant's, on the run's plan; the action's answer says what happens next.
    const run = runOf(r, p.id) as { id: number };
    expect(reasonsOf(r, p.id)).toEqual([{ reason, follow_up_on: date, source: 'assistant', actor_kind: 'assistant', plan_id: p.plan_id, run_id: run.id }]);
    expect(seen).toMatchObject({ reason, next: 'defer' });
    expect(listEvents(r.db, conversation).filter((e) => e.type === 'treatment_reason').map((e) => [e.actor_kind, e.detail])).toEqual([['assistant', { reason }]]);
    // No task: a held date is the patient's to answer, not a team's.
    expect(r.db.prepare("SELECT COUNT(*) FROM conversations WHERE ops_type = 'treatment_reason'").pluck().get()).toBe(0);
    // The run waits for the date at 10:00 practice time (17:00 UTC; Phoenix has no daylight saving).
    expect(runOf(r, p.id)).toMatchObject({ state: 'active', next_due_at: `${date}T17:00:00.000Z` });
    // The assistant's first answer on the thread opens with its greeting; the reply follows it.
    expect(sentTo(r, p.phone).at(-1)).toMatch(/Of course\. We will check in with you then\.$/);
    return { r, p, date, before: sentTo(r, p.phone).length };
  }

  const FRIDAY = 'My husband wants to talk it over, can you text me Friday?';

  // FD-123: a deferral is the patient's own date; the quiet gap and the stale rule do not move it (spec §6.6).
  it('a reply "My husband wants to talk it over, can you text me Friday?" records spouse through the assistant and the next step waits until Friday 10:00', async () => {
    // Friday 2026-11-13 is 3 days on; the day 14 step is not overdue then, so it goes out on the date, once.
    const { r, p, before } = await patientHolds('spouse', 3, FRIDAY);
    // The reply came at 11:00 Tuesday; the quiet gap (reply + 3 days = 11:00 Friday) does not push the held step.
    expect(runOf(r, p.id)).toMatchObject({ next_step_id: 's3', next_due_at: '2026-11-13T17:00:00.000Z' });
    for (const d of [1, 2]) {
      moveTo(r.db, d * DAY);
      await tick(r);
    }
    moveTo(r.db, 3 * DAY - 60 * 60_000); // Friday 09:00
    await tick(r);
    expect(sentTo(r, p.phone)).toHaveLength(before);
    moveTo(r.db, 3 * DAY); // Friday 10:00
    await tick(r);
    expect(sentTo(r, p.phone).slice(before)).toEqual([textFor('s3', p.first_name)]);
    expect(stepRows(r, p.id).map((x) => [x.step_id, x.outcome])).toEqual([['s2', 'sent'], ['s3', 'sent']]);
    await tick(r);
    expect(sentTo(r, p.phone)).toHaveLength(before + 1);
  });

  it('a family date one day ahead sends on that date at 10:00', async () => {
    const { r, p, before } = await patientHolds('spouse', 1, 'My husband wants to talk it over, can you text me tomorrow?');
    // Not pushed to reply + 3 days.
    expect(runOf(r, p.id)).toMatchObject({ next_step_id: 's3', next_due_at: '2026-11-11T17:00:00.000Z' });
    moveTo(r.db, DAY - 60 * 60_000); // Wednesday 09:00
    await tick(r);
    expect(sentTo(r, p.phone)).toHaveLength(before);
    moveTo(r.db, DAY);
    await tick(r);
    expect(sentTo(r, p.phone).slice(before)).toEqual([textFor('s3', p.first_name)]);
    await tick(r);
    expect(sentTo(r, p.phone)).toHaveLength(before + 1);
  });

  it('a 21-day deferral sends the held step on its date, then the next by the usual gap', async () => {
    const { r, p, before } = await patientHolds('spouse', 21, 'My husband wants to talk it over, can you text me in three weeks?');
    for (const d of [7, 14, 20]) {
      moveTo(r.db, d * DAY);
      await tick(r);
    }
    expect(sentTo(r, p.phone)).toHaveLength(before);
    moveTo(r.db, 21 * DAY); // Tuesday 2026-12-01 10:00
    await tick(r);
    // The held step goes out on its date: it is not skipped as stale for having waited, and the day 30 reminder is not sent in its place.
    expect(sentTo(r, p.phone).slice(before)).toEqual([textFor('s3', p.first_name)]);
    expect(stepRows(r, p.id).map((x) => [x.step_id, x.outcome])).toEqual([['s2', 'sent'], ['s3', 'sent']]);
    // Then the engine's usual rule (no new spacing): s4's own day was 2026-11-30, so it is due the last send + 3 days.
    expect(runOf(r, p.id)).toMatchObject({ next_step_id: 's4', next_due_at: '2026-12-04T17:00:00.000Z' });
    await tick(r);
    moveTo(r.db, 24 * DAY - 60 * 60_000);
    await tick(r);
    expect(sentTo(r, p.phone)).toHaveLength(before + 1);
    moveTo(r.db, 24 * DAY); // Friday 2026-12-04 10:00
    await tick(r);
    expect(sentTo(r, p.phone).slice(before)).toEqual([textFor('s3', p.first_name), textFor('s4', p.first_name)]);
    expect(stepRows(r, p.id).map((x) => [x.step_id, x.outcome])).toEqual([['s2', 'sent'], ['s3', 'sent'], ['s4', 'sent']]);
    await tick(r);
    expect(sentTo(r, p.phone)).toHaveLength(before + 2);
  });

  it.each([
    ['wait', 120, 'on 2027-03-10', 'Can you text me in March, I want to wait?'],
    ['wait', 365, 'on 2027-11-10', 'I want to wait a year, can you text me then?'],
    ['spouse', 89, 'on Sunday 2027-02-07, at the send window that opens next', 'My husband wants to talk it over, can you text me in three months?'],
  ] as const)(
    'a wait of 120 or 365 days, or a family date 89 days ahead, sends the held step on its date; the run is not exhausted and no Front Office task opens before then (%s, %i days %s)',
    async (reason, days, _when, text) => {
      const { r, p, date, before } = await patientHolds(reason, days, text);
      const held = `${date}T17:00:00.000Z`;
      expect(runOf(r, p.id)).toMatchObject({ state: 'active', next_step_id: 's3', next_due_at: held });
      const exhaustedTasks = (): unknown =>
        r.db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND ops_ref = ?").pluck().get(`wf:${(runOf(r, p.id) as { id: number }).id}:exhausted`);
      // Ordinary ticks all the way to the day before: nothing is skipped, nothing is sent, nothing is opened.
      for (const d of [30, 60, days - 1]) {
        moveTo(r.db, d * DAY);
        await tick(r);
      }
      expect(sentTo(r, p.phone)).toHaveLength(before);
      expect(stepRows(r, p.id).map((x) => [x.step_id, x.outcome])).toEqual([['s2', 'sent']]);
      expect(runOf(r, p.id)).toMatchObject({ state: 'active', exit_reason: null, next_step_id: 's3', next_due_at: held });
      expect(exhaustedTasks()).toBe(0);
      // The held date: s3 goes out, once, and the run is still going.
      moveTo(r.db, days * DAY);
      await tick(r);
      if (localParts(now(), PRACTICE_TIME_ZONE).weekday === 'sun') {
        // Sundays are outside the send window (spec §6.3): the held step waits for Monday 08:00, and is still not stale.
        expect(sentTo(r, p.phone)).toHaveLength(before);
        moveTo(r.db, days * DAY + 22 * 60 * 60_000); // Monday 08:00
        await tick(r);
      }
      expect(sentTo(r, p.phone).slice(before)).toEqual([textFor('s3', p.first_name)]);
      expect(stepRows(r, p.id).map((x) => [x.step_id, x.outcome])).toEqual([['s2', 'sent'], ['s3', 'sent']]);
      expect(runOf(r, p.id)).toMatchObject({ state: 'active', exit_reason: null, next_step_id: 's4' });
      expect(exhaustedTasks()).toBe(0);
      await tick(r);
      expect(sentTo(r, p.phone)).toHaveLength(before + 1);
    },
  );

  it('"it is not in my budget" hands the patient to Billing with one task and ends the run handed_off; no step goes out after', async () => {
    const r = await rig();
    const p = onlyMember(r.db);
    r.deps.chatModel = scripted({ loop: [() => call('record_treatment_reason', { reason: 'cost' }), () => say('A member of our team will follow up with you.')] });
    await tick(r);

    // No money word: FD-30's input guard answers those itself (a card that hands off to Billing), before any scenario runs.
    const { conversation, turn } = await patientReplies(r, p, 'Honestly it just is not in my budget right now');
    expect(turn.outcome).toBe('replied');
    expect(turn.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'auto', scenario_key: 'treatment_followup', via: 'wf:treatment_followup' });
    expect(reasonsOf(r, p.id)).toEqual([expect.objectContaining({ reason: 'cost', follow_up_on: null, source: 'assistant' })]);
    expect(runOf(r, p.id)).toMatchObject({ state: 'exited', exit_reason: 'handed_off' });

    const tasks = r.db
      .prepare(`SELECT c.title, t.key AS team, c.ops_ref, c.patient_id FROM conversations c JOIN teams t ON t.id = c.team_id WHERE c.ops_type = 'treatment_reason'`)
      .all();
    const reasonId = r.db.prepare('SELECT id FROM treatment_reasons WHERE patient_id = ?').pluck().get(p.id);
    expect(tasks).toEqual([{ title: 'Treatment follow-up: cost question', team: 'billing', ops_ref: `treason:${reasonId}`, patient_id: p.id }]);
    expect(listEvents(r.db, conversation).filter((e) => e.type === 'treatment_reason').map((e) => e.detail)).toEqual([{ reason: 'cost' }]);

    // The cadence is over: however far time moves, nothing more goes out from it.
    const rows = stepRows(r, p.id).length;
    const texts = sentTo(r, p.phone).length;
    for (const days of [14, 30, 60, 90]) {
      moveTo(r.db, days * DAY);
      await tick(r);
    }
    expect(stepRows(r, p.id)).toHaveLength(rows);
    expect(sentTo(r, p.phone)).toHaveLength(texts);
  });

  it('a plan Dentrix shows as scheduled gives the run its goal and nothing more is sent', async () => {
    const r = await rig();
    const p = onlyMember(r.db);
    await tick(r);
    expect(runOf(r, p.id)).toMatchObject({ state: 'active', goal: null });
    const sent = sentTo(r, p.phone).length;

    // The patient books by phone; Dentrix schedules every item and the mirror refreshes.
    minutes(120);
    scheduleAll(r.db, p.plan_id);
    await tick(r);
    expect(runOf(r, p.id)).toMatchObject({ state: 'exited', exit_reason: 'treatment_scheduled', goal: 'treatment_scheduled', goal_ref: p.plan_id });
    // The plan is out of the audience, and the days after send nothing.
    expect(treatmentUnscheduled.members(r.db, treatmentUnscheduled.parse({}), now()).map((m) => m.subject_id)).not.toContain(p.id);
    for (const days of [7, 20, 30]) {
      moveTo(r.db, days * DAY);
      await tick(r);
    }
    expect(sentTo(r, p.phone)).toHaveLength(sent);
  });

  it('with no reply, demo time moved to +60 days walks every step, then opens one Front Office task and completes the run', async () => {
    const r = await rig();
    const p = onlyMember(r.db);
    // Presented today: s1 is 2 days on, s5 60 days on.
    r.db.prepare('UPDATE crm_treatment_plans SET created_on = ? WHERE id = ?').run(TODAY, p.plan_id);
    const sentOn: string[] = [];
    for (let d = 0; d <= 66; d += 1) {
      moveTo(r.db, d * DAY);
      const before = sentTo(r, p.phone).length;
      await tick(r);
      if (sentTo(r, p.phone).length > before) sentOn.push(addDays(TODAY, d));
    }
    expect(localParts(new Date(T0), PRACTICE_TIME_ZONE).time).toBe('10:00');
    expect(sentOn).toEqual(['2026-11-12', '2026-11-17', '2026-11-24', '2026-12-10', '2027-01-09']);
    expect(sentTo(r, p.phone)).toEqual(['s1', 's2', 's3', 's4', 's5'].map((id) => textFor(id, p.first_name)));
    expect(stepRows(r, p.id).map((s) => [s.step_id, s.kind, s.channel, s.outcome])).toEqual([
      ['s1', 'message', 'sms', 'sent'],
      ['s2', 'assistant', 'sms', 'sent'],
      ['s3', 'assistant', 'sms', 'sent'],
      ['s4', 'message', 'sms', 'sent'],
      ['s5', 'message', 'sms', 'sent'],
    ]);
    const run = runOf(r, p.id) as { id: number };
    expect(run).toMatchObject({ state: 'completed', exit_reason: 'exhausted', goal: null });
    const tasks = r.db
      .prepare(`SELECT c.title, t.key AS team, c.ops_ref FROM conversations c JOIN teams t ON t.id = c.team_id WHERE c.kind = 'operations' AND c.ops_type = 'workflow_task'`)
      .all();
    expect(tasks).toEqual([{ title: 'Treatment follow-up: no reply after 60 days', team: 'front_office', ops_ref: `wf:${run.id}:exhausted` }]);
  });
});
