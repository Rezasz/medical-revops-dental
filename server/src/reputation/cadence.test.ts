// Review requests on FD-44's engine and scheduler tick (FD-71), through FD-16's gate with the mock messaging provider.
// The clock is frozen on Tuesday 2026-11-10 in Phoenix and moved by hand; the audience is read from the CRM mirror, so
// a visit is a row there. Fictional patients only.

import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, captureLogger, fakeChatModel, makeDeps, seedAgent, testEnv, type TestDeps } from '../../test/helpers.js';
import { createAssistantEngine, type AssistantEngine } from '../assistant/engine.js';
import type { Classification, OutboundFlags } from '../assistant/classify.js';
import { handleInbound, inboundIdle } from '../channels/inbound.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import type { NormalizedInbound } from '../channels/types.js';
import { PRACTICE_TIME_ZONE, type ChatRequest } from '../contracts.js';
import { listEvents } from '../conversations/core.js';
import type { Db } from '../db/index.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { ReviewPlatformInfo } from '../integrations/contracts/reviews.js';
import { now, setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { previewCadence } from '../workflows/preview.js';
import { workflowHint } from '../workflows/hint.js';
import { setWorkflowStatus } from '../workflows/status.js';
import { getWorkflow, seedWorkflows } from '../workflows/store.js';
import { cadenceSettingsSchema } from '../workflows/types.js';
import { REVIEW_REQUESTS_SEED, saveReviewLinkSettings, visitCompletedAudience } from './requests.js';
import { upsertPlatforms } from './store.js';

const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const TODAY = '2026-11-10'; // a Tuesday: the send window is 08:00-19:00
const GOOGLE = 'https://reviews.example.test/google/write';
const YELP = 'https://reviews.example.test/yelp/write';
const PRACTICE_PHONE = '+16025550100';
let clockMs = phx(TODAY, '10:00');
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  await inboundIdle();
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  deps: TestDeps;
  db: Db;
  mocks: RunningMocks;
}

/** The real app deps over the mock messaging providers, outreach on, the seed written (off) and Google connected. */
async function rig(): Promise<Rig> {
  clockMs = phx(TODAY, '10:00');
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
  const { deps, tmp } = makeDeps({ env, log: captureLogger().log });
  cleanups.push(async () => {
    await deps.connectors.close();
    tmp.cleanup();
  });
  seedChannelsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
  deps.channels.reload();
  setOutreachPaused(tmp.db, false);
  seedAtlanticSetup(tmp.db);
  expect(seedWorkflows(tmp.db, 'atlantic', [REVIEW_REQUESTS_SEED])).toEqual({ written: ['review_requests'], skipped: [] });
  upsertPlatforms(tmp.db, [platform('google', GOOGLE), platform('yelp', YELP)]);
  return { deps, db: tmp.db, mocks };
}

const platform = (key: ReviewPlatformInfo['key'], reviewUrl: string): ReviewPlatformInfo => ({
  key,
  name: key,
  connected: true,
  rating: 4.7,
  review_count: 31,
  public_url: `https://reviews.example.test/${key}`,
  review_url: reviewUrl,
});

let phoneSeq = 40;
/** A patient with a lone number, texting preferred and no email, and a visit that ended at `end` today. */
function visited(r: Rig, id: string, firstName: string, end: string): string {
  phoneSeq += 1;
  const phone = `+160255501${phoneSeq}`;
  addCrmPatient(r.db, { id, phone, first_name: firstName, contact_email: false });
  r.db
    .prepare(
      `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
       VALUES (?, ?, 'pr_test', ?, '08:00', ?, 'prophy', '[]', 'completed', 'staff', '2026-11-10T15:00:00.000Z', '2026-11-10T15:00:00.000Z')`,
    )
    .run(`v_${id}`, id, TODAY, end);
  return phone;
}

const outbound = (r: Rig): { to: string; body: string; seq: number }[] =>
  listMockMessages(r.mocks.ctx, { channel: 'sms' })
    .filter((m) => m.direction === 'outbound')
    .sort((a, b) => a.seq - b.seq);
const sentTo = (r: Rig, to: string): string[] => outbound(r).filter((m) => m.to === to).map((m) => m.body);
const runs = (r: Rig) => r.db.prepare('SELECT * FROM workflow_runs ORDER BY id').all() as Record<string, unknown>[];

/** What the admin's switch does: the preview, then the status with its token. Answers the preview's count. */
function switchOn(r: Rig): number {
  const wf = getWorkflow(r.db, 'review_requests')!;
  const settings = cadenceSettingsSchema.parse(wf.settings);
  const preview = previewCadence(r.deps, wf, settings, visitCompletedAudience, now());
  expect(preview.unavailable_fields).toEqual([]);
  const done = setWorkflowStatus(r.deps, 'review_requests', 'on', preview.token, null);
  expect('refused' in done, JSON.stringify(done)).toBe(false);
  return preview.count;
}

const textFor = (firstName: string, link: string): string =>
  `Hi ${firstName}, thank you for visiting Atlantic Dental today. If you have a minute, a review helps others find us: ${link} Or just reply to this message to tell us privately how we did. Reply STOP to opt out.`;

describe('review requests on the workflow engine', () => {
  it('turned on with a preview token, a visit completed at 10:00 gets one text at 12:00 through the gate, holding the platform URL exactly', async () => {
    const r = await rig();
    const phone = visited(r, 'p_one', 'Quill', '10:00');

    // The preview counts the visit; the switch needs its token.
    expect(setWorkflowStatus(r.deps, 'review_requests', 'on', undefined, null)).toEqual({ refused: 'preview_required' });
    expect(switchOn(r)).toBe(1);
    expect(getWorkflow(r.db, 'review_requests')?.status).toBe('on');

    // At 10:00 the run is enrolled, and its first step waits for two hours after the visit's end.
    await r.deps.scheduler.tick();
    expect(runs(r)).toHaveLength(1);
    expect(runs(r)[0]).toMatchObject({ subject_id: 'p_one', audience_ref: 'appt:v_p_one', anchor: '2026-11-10T17:00:00.000Z', next_step_id: 's1', next_due_at: '2026-11-10T19:00:00.000Z' });
    clockMs = phx(TODAY, '11:59');
    await r.deps.scheduler.tick();
    expect(outbound(r)).toEqual([]);

    clockMs = phx(TODAY, '12:00');
    await r.deps.scheduler.tick();
    expect(sentTo(r, phone)).toEqual([textFor('Quill', GOOGLE)]);
    const run = runs(r)[0]!;
    expect([run.state, run.last_step_id, run.next_step_id]).toEqual(['active', 's1', 's2']);
    expect(r.db.prepare('SELECT client_ref, author_kind, workflow_key, priority, kind, outcome FROM send_log').all()).toEqual([
      { client_ref: `wf:${run.id}:s1:1`, author_kind: 'workflow', workflow_key: 'review_requests', priority: 'review', kind: 'proactive', outcome: 'sent' },
    ]);
    // The reminder is 72 hours after the visit, 17:00 on the 13th (a Friday), and carries the same link.
    expect(run.next_due_at).toBe('2026-11-13T17:00:00.000Z');
    clockMs = phx('2026-11-13', '10:00');
    await r.deps.scheduler.tick();
    expect(sentTo(r, phone)).toEqual([
      textFor('Quill', GOOGLE),
      `A quick reminder from Atlantic Dental: if you have a minute, a review helps others find us: ${GOOGLE} Or just reply to this message to tell us privately how we did. Reply STOP to opt out.`,
    ]);
  });

  it('the same text goes to every member', async () => {
    const r = await rig();
    // Everything a gate could read, differing by patient: a 1-star review, a 5-star one and a balance.
    const people = [
      { id: 'p_a', name: 'Quill', end: '10:00' },
      { id: 'p_b', name: 'Orla', end: '10:15' },
      { id: 'p_c', name: 'Pell', end: '10:30' },
      { id: 'p_d', name: 'Vik', end: '10:45' },
    ];
    const phones = people.map((p) => visited(r, p.id, p.name, p.end));
    const staff = seedAgent(r.db, { first_name: 'Odo', last_name: 'Quarry' });
    r.db
      .prepare(
        `INSERT INTO reviews (platform, external_id, author, rating, body, posted_at, topics, synced_at) VALUES
           ('google', 'rv_1', 'Pell T.', 1, 'Not happy.', '2026-11-09T16:00:00.000Z', '[]', '2026-11-09T16:00:00.000Z'),
           ('google', 'rv_2', 'Orla K.', 5, 'Lovely.', '2026-11-09T16:10:00.000Z', '[]', '2026-11-09T16:10:00.000Z')`,
      )
      .run();
    const link = r.db.prepare('INSERT INTO review_links (review_id, patient_id, linked_by, linked_at) VALUES (?, ?, ?, ?)');
    link.run(1, 'p_c', staff.id, '2026-11-09T17:00:00.000Z');
    link.run(2, 'p_b', staff.id, '2026-11-09T17:05:00.000Z');
    r.db.prepare("INSERT INTO crm_balances (patient_id, as_of, total_cents, d0_30, d31_60, d61_90, d90_plus, synced_at) VALUES ('p_d', ?, 40000, 40000, 0, 0, 0, ?)").run(TODAY, '2026-11-10T15:00:00.000Z');

    // Past the last visit's first step (10:45 + 2 hours): all four are due at once.
    clockMs = phx(TODAY, '13:00');
    expect(switchOn(r)).toBe(4);
    await r.deps.scheduler.tick();

    // Four patients, four texts: each one's own name and the same words and link.
    expect(outbound(r)).toHaveLength(4);
    people.forEach((p, i) => expect(sentTo(r, phones[i] as string)).toEqual([textFor(p.name, GOOGLE)]));
    expect(new Set(outbound(r).map((m) => m.body.replace(/^Hi \w+,/, 'Hi {name},'))).size).toBe(1);
  });

  it('a reply exits the run and hands the thread to Front Office under review_feedback', async () => {
    const r = await rig();
    const phone = visited(r, 'p_reply', 'Quill', '10:00');
    const engine: AssistantEngine = createAssistantEngine(r.deps);
    r.deps.assistant = engine;
    r.deps.turnHints = [workflowHint];
    // The classifier cannot place the reply, so the workflow's hint names the scenario.
    r.deps.chatModel = fakeChatModel((req: ChatRequest) => {
      const system = req.messages[0]?.content ?? '';
      if (system.startsWith('You sort the new messages')) {
        return { content: JSON.stringify({ scenario_key: null, confidence: 'low', language: 'en', reason: 'unclear', flags: FLAGS, summary: 'Replies to a review request.' }), tool_calls: [] };
      }
      if (system.startsWith('You check a reply')) return { content: JSON.stringify(CLEAN), tool_calls: [] };
      return { content: 'Thank you.', tool_calls: [] };
    });

    switchOn(r);
    await r.deps.scheduler.tick();
    clockMs = phx(TODAY, '12:00');
    await r.deps.scheduler.tick();
    expect(sentTo(r, phone)).toEqual([textFor('Quill', GOOGLE)]);

    clockMs = phx(TODAY, '12:05');
    const received: NormalizedInbound = {
      channel: 'sms',
      from: phone,
      to: PRACTICE_PHONE,
      body: 'The hygienist was rushed and I would rather tell you here.',
      subject: null,
      media: [],
      provider_message_id: 'sms_in_review_1',
      received_at: now().toISOString(),
    };
    const conversation = handleInbound(r.deps, received, []).conversation.id;
    await inboundIdle();
    clockMs = phx(TODAY, '12:06');
    await r.deps.scheduler.tick();
    expect(runs(r)[0]).toMatchObject({ state: 'exited', exit_reason: 'replied', goal: null });

    const turn = await engine.runTurn(conversation, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('handed_off');
    expect(turn.steps.find((s) => s.kind === 'classified')?.detail).toMatchObject({ scenario_key: null, hint: 'workflow' });
    expect(turn.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'human', scenario_key: 'review_feedback', via: 'wf:review_requests' });
    expect(listEvents(r.db, conversation).filter((e) => e.type === 'handoff').map((e) => e.detail)).toEqual([{ team: 'front_office', via: 'wf:review_requests' }]);

    // The reminder never goes: the run ended, and only the review text and the hand-off's holding message went out.
    clockMs = phx('2026-11-13', '10:00');
    await r.deps.scheduler.tick();
    const sent = sentTo(r, phone);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(textFor('Quill', GOOGLE));
    expect(sent.filter((b) => b.includes(GOOGLE))).toHaveLength(1);
  });

  it('while off, nothing is sent', async () => {
    const r = await rig();
    visited(r, 'p_off', 'Quill', '10:00');
    expect(getWorkflow(r.db, 'review_requests')?.status).toBe('off');
    for (const at of ['10:00', '12:00', '15:00']) {
      clockMs = phx(TODAY, at);
      await r.deps.scheduler.tick();
    }
    expect(outbound(r)).toEqual([]);
    expect(runs(r)).toEqual([]);
    expect(r.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(0);
    // Switching it on is what starts it, and the first saved platform is the link.
    saveReviewLinkSettings(r.db, { platforms: ['yelp', 'google'], rotate: false });
    switchOn(r);
    clockMs = phx(TODAY, '15:30');
    await r.deps.scheduler.tick();
    expect(outbound(r).map((m) => m.body)).toEqual([textFor('Quill', YELP)]);
  });
});

const FLAGS: Classification['flags'] = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN: OutboundFlags = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };
