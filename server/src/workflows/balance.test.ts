// The Balance reminders workflow end to end (FD-50): the seed on FD-44's engine, over FD-7's mock Dentrix (which makes
// the pay links and plays the pay page) and messaging providers, the mirror synced by runFullSync and runIncrementalSync,
// FD-30's engine behind a scripted model, and the scheduler ticked by hand. A patient's replies are recorded as the
// inbound chain records them; the clock is frozen on Tuesday 2026-11-10 at 10:00 in Phoenix and moves by saveDemoOffset.

import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, captureLogger, fakeChatModel, testEnv, TEST_SETTINGS_KEY, type CapturedLog, type FakeChatModel, type TestApp } from '../../test/helpers.js';
import { createAssistantEngine, type AssistantEngine } from '../assistant/engine.js';
import type { Classification, OutboundFlags } from '../assistant/classify.js';
import { fixedMessage } from '../assistant/guardrails/messages.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { handleInbound, inboundIdle } from '../channels/inbound.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import type { NormalizedInbound } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { CadenceSettings, ChatRequest, ChatResponse } from '../contracts.js';
import { runFullSync, runIncrementalSync } from '../crm/sync.js';
import type { Db } from '../db/index.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Balance, Patient } from '../integrations/contracts/pms.js';
import { now, setClockForTests } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule, type MockMessage } from '../mocks/messaging/module.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { balanceAging } from './audiences/balanceAging.js';
import { BALANCE_SEED } from './seeds/balance.js';
import { seedWorkflows } from './store.js';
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
  /** The one patient in the audience, and what Dentrix owes: 48,217 cents, never to appear in a message. */
  p: Pick;
}

// An amount no message may carry, in the forms it could be written in. A link is taken out before a message is read for
// them: its random id and its port are digits of their own and could spell any of these by chance.
const OWED_CENTS = 48_217;
const AMOUNT_FORMS = ['482.17', '48217', '48,217', '482', '$'];

/** The real app over the mock Dentrix and messaging providers; the mirror synced; the Balance seed on; outreach switched on. */
async function rig(o: { language?: 'en' | 'es'; log?: CapturedLog } = {}): Promise<Rig> {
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
  const t = await buildTestApp({ env, ...(o.log ? { log: o.log.log } : {}) });
  cleanups.push(() => t.cleanup());
  const { deps, db } = t;
  seedConnectorsFromEnv(db, env, KEY);
  seedChannelsFromEnv(db, env, KEY);
  deps.channels.reload();
  seedAtlanticSetup(db);
  setOutreachPaused(db, false);
  expect((await runFullSync(deps)).ok).toBe(true);
  expect(seedWorkflows(db, 'atlantic', [BALANCE_SEED])).toEqual({ written: ['balance_reminders'], skipped: [] });
  deps.chatModel = scripted({ loop: [() => say('Happy to help.')] });
  const engine = createAssistantEngine(deps);
  deps.assistant = engine;
  deps.turnHints = [workflowHint];
  const p = await onlyMember(deps, db, mocks, o.language ?? 'en');
  return { t, deps, db, mocks, engine, p };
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

/** The classifier cannot place the reply (no scenario, low confidence): the workflow's hint must. */
function scripted(s: { language?: 'en' | 'es'; loop: ((req: ChatRequest) => ChatResponse)[] }): FakeChatModel {
  let round = 0;
  return fakeChatModel((req) => {
    const kind = kindOf(req);
    if (kind === 'classify') {
      return { content: JSON.stringify({ scenario_key: null, confidence: 'low', language: s.language ?? 'en', reason: 'unclear', flags: FLAGS, summary: 'Replies to a balance reminder.' }), tool_calls: [] };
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
  email: string;
  language: string;
}

/**
 * One Atlantic patient who can be texted and emailed (a lone number, not the mock carrier's undeliverable 0199, an
 * address that does not bounce), given a known balance in Dentrix and made the only member: a full sync
 * syncs it in, and Dentrix is left holding no other balance.
 */
async function onlyMember(deps: TestApp['deps'], db: Db, mocks: RunningMocks, language: 'en' | 'es'): Promise<Pick> {
  const row = db
    .prepare(
      `SELECT id, first_name, phone, email, preferred_language AS language FROM crm_patients
        WHERE status = 'active' AND preferred_language = ? AND contact_sms = 1 AND contact_email = 1
          AND phone IS NOT NULL AND phone NOT LIKE '%0199' AND email IS NOT NULL AND email NOT LIKE '%@bounce.example.com'
          AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
          AND email IN (SELECT email FROM crm_patients WHERE email IS NOT NULL GROUP BY email HAVING COUNT(*) = 1)
        ORDER BY id LIMIT 1`,
    )
    .get(language) as Pick | undefined;
  if (!row) throw new Error(`no ${language} patient in the dataset to remind`);
  const balance: Balance = { patient_id: row.id, as_of: '2026-11-09', total_cents: OWED_CENTS, aging: { d0_30: 1_217, d31_60: 7_000, d61_90: 0, d90_plus: 40_000 } };
  mocks.store.put('balance', row.id, balance);
  // Dentrix lists this one balance and no other, so every later sync, incremental or full, agrees with the mirror.
  for (const other of mocks.store.list<Balance>('balance')) if (other.patient_id !== row.id) mocks.store.remove('balance', other.patient_id);
  expect((await runFullSync(deps)).ok).toBe(true);
  expect(db.prepare('SELECT COUNT(*) FROM crm_balances').pluck().get()).toBe(1);
  expect(db.prepare('SELECT total_cents FROM crm_balances WHERE patient_id = ?').pluck().get(row.id)).toBe(OWED_CENTS);
  expect(balanceAging.members(db, balanceAging.parse({}), now()).map((m) => m.subject_id)).toEqual([row.id]);
  return row;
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

/** The patient's text arrives, recorded as the inbound chain records it. */
async function patientWrites(r: Rig, from: string, body: string): Promise<number> {
  seq += 1;
  const message: NormalizedInbound = {
    channel: 'sms',
    from,
    to: PRACTICE_PHONE,
    body,
    subject: null,
    media: [],
    provider_message_id: `sms_in_balance_${seq}`,
    received_at: now().toISOString(),
  };
  const id = handleInbound(r.deps, message, []).conversation.id;
  await inboundIdle();
  return id;
}

const outbound = (r: Rig, channel: 'sms' | 'email'): MockMessage[] =>
  listMockMessages(r.mocks.ctx, { channel })
    .filter((m) => m.direction === 'outbound')
    .sort((a, b) => a.seq - b.seq);
/** Everything the practice sent, both channels, in order. */
const sentAll = (r: Rig): MockMessage[] => [...outbound(r, 'sms'), ...outbound(r, 'email')].sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq);
const runOf = (r: Rig) => r.db.prepare('SELECT * FROM workflow_runs WHERE subject_id = ? ORDER BY id DESC LIMIT 1').get(r.p.id) as Record<string, unknown> & { id: number };
const stepRows = (r: Rig) =>
  r.db
    .prepare('SELECT s.step_id, s.kind, s.channel, s.outcome, s.reason FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id WHERE w.subject_id = ? ORDER BY s.id')
    .all(r.p.id) as { step_id: string; kind: string; channel: string | null; outcome: string; reason: string | null }[];
const tasks = (r: Rig) =>
  r.db
    .prepare(
      `SELECT c.title, t.key AS team, c.priority, c.ops_ref FROM conversations c JOIN teams t ON t.id = c.team_id
        WHERE c.kind = 'operations' AND c.ops_type = 'workflow_task' ORDER BY c.id`,
    )
    .all() as { title: string; team: string; priority: string; ops_ref: string }[];

// ───────────── the links ─────────────

interface LinkRow {
  id: string;
  patient_id: string;
  expires_at: string;
  paid_at: string | null;
}
/** The links Dentrix Pay has made, oldest first. */
const links = (r: Rig): LinkRow[] => r.mocks.store.list<LinkRow>('pay_link').sort((a, b) => (a.expires_at < b.expires_at ? -1 : a.expires_at > b.expires_at ? 1 : 0));
const payUrl = (r: Rig, link: LinkRow): string => `${r.mocks.env.MOCKS_PUBLIC_URL}/dentrix/pay/${link.id}`;
/** The one http link a message carries. */
function linkIn(body: string): string {
  const found = body.match(/https?:\/\/[^\s]+?(?=[.,]?(\s|$))/g) ?? [];
  expect(found, body).toHaveLength(1);
  // The patient's own link is the pay page's path and one random id: no query, nothing to carry an amount.
  expect(found[0], body).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/dentrix\/pay\/[A-Za-z0-9_-]{22}$/);
  return found[0] as string;
}

const seedSteps = (BALANCE_SEED.settings as CadenceSettings).steps;
/** A step's text for a patient: the seed's own wording with the placeholders replaced. */
function textFor(stepId: string, language: string | null, firstName: string, link: string): string {
  const step = seedSteps.find((s) => s.id === stepId);
  if (!step || step.kind !== 'message') throw new Error(`no message step ${stepId}`);
  const raw = language === 'es' ? (step.template_es as string) : step.template;
  return raw.replaceAll('{first_name}', firstName).replaceAll('{practice_name}', 'Atlantic Dental').replaceAll('{practice_phone}', '(602) 555-0100').replaceAll('{pay_link}', link);
}
const noAmount = (text: string, label: string): void => {
  const words = text.replace(/https?:\/\/\S+/g, '');
  for (const form of AMOUNT_FORMS) expect(words, `${label} holds ${form}`).not.toContain(form);
  expect(words, label).not.toMatch(/balance due|\bowe\b|\bdebe\b/i);
};
const practiceDay = (): string => localParts(now(), PRACTICE_TIME_ZONE).date;

async function http(method: 'GET' | 'POST', url: string): Promise<{ status: number; body: string }> {
  const res = await fetch(url, method === 'POST' ? { method, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' } : { method });
  return { status: res.status, body: await res.text() };
}

// ───────────── the flow ─────────────

describe('the Balance reminders workflow on the mocks', () => {
  it('the day-1 email carries the patient\'s own pay link and no amount', async () => {
    const r = await rig();
    const { p } = r;
    // The first tick enrols the patient: day 1 is tomorrow at 10:00, so nothing goes today.
    await tick(r);
    expect(runOf(r)).toMatchObject({ state: 'active', next_step_id: 's1', anchor: TODAY, audience_ref: 'balance' });
    expect(sentAll(r)).toEqual([]);
    expect(links(r)).toEqual([]);

    moveTo(r.db, DAY);
    expect(practiceDay()).toBe('2026-11-11');
    await tick(r);

    // One email, to the patient's own address, and nothing by text.
    expect(outbound(r, 'sms')).toEqual([]);
    const [mail] = outbound(r, 'email');
    expect(outbound(r, 'email')).toHaveLength(1);
    expect(mail).toMatchObject({ to: p.email, subject: 'A message from Atlantic Dental billing' });
    // The link is the patient's own: the one Dentrix Pay made for them, on its public address.
    const [made] = links(r);
    expect(links(r)).toHaveLength(1);
    expect(made).toMatchObject({ patient_id: p.id, paid_at: null });
    const link = payUrl(r, made as LinkRow);
    expect(mail?.body).toBe(textFor('s1', 'en', p.first_name, link));
    expect(linkIn(mail?.body as string)).toBe(link);
    // And no amount, in the body or the subject, in any form.
    noAmount(mail?.body as string, 'body');
    noAmount(mail?.subject as string, 'subject');
    expect(stepRows(r)).toEqual([{ step_id: 's1', kind: 'message', channel: 'email', outcome: 'sent', reason: null }]);

    // The amount is shown only on the page behind the link.
    const page = await http('GET', link);
    expect(page.status).toBe(200);
    expect(page.body).toContain('Balance due: $482.17');
    expect(page.body).toContain('Pay now (demo)');

    // The message holds the link, and it lives nowhere else in the app's own tables: its id is in the message and
    // in no other table (not a log of steps, an event, an audit row or a setting).
    const tables = r.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
    const holding: string[] = [];
    for (const table of tables) {
      const columns = (r.db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);
      for (const column of columns) {
        const hit = r.db.prepare(`SELECT 1 FROM "${table}" WHERE CAST("${column}" AS TEXT) LIKE '%' || ? || '%' LIMIT 1`).get((made as LinkRow).id);
        if (hit) holding.push(`${table}.${column}`);
      }
    }
    expect(holding).toEqual(['conversation_messages.body']);
  });

  it('a Spanish patient gets the Spanish text, the same link and no amount', async () => {
    const r = await rig({ language: 'es' });
    const { p } = r;
    await tick(r);
    moveTo(r.db, DAY);
    await tick(r);
    const [mail] = outbound(r, 'email');
    expect(outbound(r, 'email')).toHaveLength(1);
    const link = payUrl(r, links(r)[0] as LinkRow);
    expect(mail?.body).toBe(textFor('s1', 'es', p.first_name, link));
    expect(mail?.body).toMatch(/Responda STOP para cancelar la suscripción\.$/);
    // The subject is the English one: a step has no Spanish subject.
    expect(mail?.subject).toBe('A message from Atlantic Dental billing');
    noAmount(mail?.body as string, 'body');
  });

  it('paying on the mock page ends the run as paid after the next sync, and nothing more is sent', async () => {
    const r = await rig();
    const { p } = r;
    await tick(r);
    moveTo(r.db, DAY);
    await tick(r);
    moveTo(r.db, 7 * DAY);
    await tick(r);
    // Day 1 an email, day 7 a text, each with its own link.
    expect(stepRows(r).map((s) => [s.step_id, s.channel, s.outcome])).toEqual([
      ['s1', 'email', 'sent'],
      ['s2', 'sms', 'sent'],
    ]);
    const [first, second] = links(r);
    expect(links(r)).toHaveLength(2);
    expect(first?.id).not.toBe(second?.id);
    const [text] = outbound(r, 'sms');
    expect(outbound(r, 'sms')).toHaveLength(1);
    expect(text).toMatchObject({ to: p.phone });
    expect(linkIn(text?.body as string)).toBe(payUrl(r, links(r).find((l) => text?.body.includes(l.id)) as LinkRow));
    noAmount(text?.body as string, 'sms');

    // The patient pays on the page the text links to, the next day.
    moveTo(r.db, 8 * DAY);
    const link = linkIn(text?.body as string);
    expect((await http('POST', link)).body).toContain('Paid (demo)');
    // The mirror has not heard yet, and the run is still on.
    expect(r.db.prepare('SELECT total_cents FROM crm_balances WHERE patient_id = ?').pluck().get(p.id)).toBe(OWED_CENTS);
    minutes(5);
    await tick(r);
    expect(runOf(r)).toMatchObject({ state: 'active', next_step_id: 's3' });
    // The incremental sync brings the zero in.
    expect((await runIncrementalSync(r.deps)).ok).toBe(true);
    expect(r.db.prepare('SELECT total_cents, d31_60, d90_plus, as_of FROM crm_balances WHERE patient_id = ?').get(p.id)).toEqual({ total_cents: 0, d31_60: 0, d90_plus: 0, as_of: '2026-11-18' });

    // Day 14 would have sent the next email: the next tick ends the run instead, paid, and nothing goes.
    const sentBefore = sentAll(r).length;
    moveTo(r.db, 14 * DAY);
    await tick(r);
    const run = runOf(r);
    expect(run).toMatchObject({ state: 'exited', exit_reason: 'paid', goal: 'paid', goal_ref: 'balance', goal_at: '2026-11-18T07:00:00.000Z' });
    // The episode's audience_ref is freed, and a patient at zero is not a member again.
    expect(run.audience_ref).toBe(`balance#${run.id}`);
    expect(balanceAging.members(r.db, balanceAging.parse({ min_dollars: 0, min_bucket: 'd0_30' }), now())).toEqual([]);
    for (const day of [15, 21, 30, 45, 60]) {
      moveTo(r.db, day * DAY);
      await tick(r);
    }
    expect(sentAll(r)).toHaveLength(sentBefore);
    expect(sentAll(r)).toHaveLength(2);
    expect(tasks(r)).toEqual([]);
    expect(stepRows(r).map((s) => s.step_id)).toEqual(['s1', 's2']);
    expect(links(r)).toHaveLength(2);
    // The page behind the link is gone once paid.
    expect((await http('GET', link)).status).toBe(404);
  });

  it('a reply ends the run, and the balance_reply scenario hands off to Billing', async () => {
    const r = await rig();
    const { p } = r;
    await tick(r);
    moveTo(r.db, DAY);
    await tick(r);
    moveTo(r.db, 7 * DAY);
    await tick(r);
    expect(stepRows(r).map((s) => [s.step_id, s.channel, s.outcome])).toEqual([
      ['s1', 'email', 'sent'],
      ['s2', 'sms', 'sent'],
    ]);

    minutes(60);
    const conversation = await patientWrites(r, p.phone, 'Hi, I got your message about my account.');
    minutes(1);
    await tick(r);
    // The reply ends the run before the balance is paid: replied, no goal.
    expect(runOf(r)).toMatchObject({ state: 'exited', exit_reason: 'replied', goal: null });

    minutes(1);
    const turn = await r.engine.runTurn(conversation, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('handed_off');
    // The classifier did not place the reply: the workflow's hint named balance_reply, human policy, with the workflow as via.
    expect(turn.steps.find((s) => s.kind === 'classified')?.detail).toMatchObject({ scenario_key: null, hint: 'workflow' });
    expect(turn.steps.find((s) => s.kind === 'policy')?.detail).toEqual({ policy: 'human', scenario_key: 'balance_reply', via: 'wf:balance_reminders' });
    // The thread is Billing's, and the patient is told a person will call, with no amount in it.
    const team = r.db.prepare('SELECT t.key FROM conversations c JOIN teams t ON t.id = c.team_id WHERE c.id = ?').pluck().get(conversation);
    expect(team).toBe('billing');
    const holding = fixedMessage('money_holding', 'en', { humanName: humanFirstName(getAssistantSettings(r.db)) });
    expect(outbound(r, 'sms').at(-1)?.body).toBe(holding);
    noAmount(holding, 'holding message');

    // The reminders stay stopped while Billing talks: no more messages, and no Billing task for the cadence.
    const sentBefore = sentAll(r).length;
    for (const day of [14, 21, 30, 45]) {
      moveTo(r.db, day * DAY);
      await tick(r);
    }
    expect(sentAll(r)).toHaveLength(sentBefore);
    expect(tasks(r)).toEqual([]);
    expect(runOf(r)).toMatchObject({ state: 'exited', exit_reason: 'replied' });
  });

  it('with no payment, day 30 and day 45 open Billing tasks, the second at high priority', async () => {
    const r = await rig();
    const { p } = r;
    // A tick every practice day through day 46.
    const sentOn: string[] = [];
    for (let d = 0; d <= 46; d += 1) {
      moveTo(r.db, d * DAY);
      const before = sentAll(r).length;
      await tick(r);
      if (sentAll(r).length > before) sentOn.push(practiceDay());
    }
    // Days 1, 7, 14 and 21 from the day the patient entered the audience, each at 10:00.
    expect(sentOn).toEqual(['2026-11-11', '2026-11-17', '2026-11-24', '2026-12-01']);
    expect(stepRows(r).map((s) => [s.step_id, s.kind, s.channel, s.outcome])).toEqual([
      ['s1', 'message', 'email', 'sent'],
      ['s2', 'message', 'sms', 'sent'],
      ['s3', 'message', 'email', 'sent'],
      ['s4', 'message', 'sms', 'sent'],
      ['s5', 'task', null, 'task'],
      ['s6', 'task', null, 'task'],
    ]);
    // Each reminder has its own link, a patient's own, and no amount.
    const all = links(r);
    expect(all).toHaveLength(4);
    expect(new Set(all.map((l) => l.id)).size).toBe(4);
    expect(all.every((l) => l.patient_id === p.id)).toBe(true);
    const bodies = sentAll(r).map((m) => m.body);
    expect(bodies).toEqual(['s1', 's2', 's3', 's4'].map((id, i) => textFor(id, 'en', p.first_name, payUrl(r, all[i] as LinkRow))));
    expect(sentAll(r).map((m) => m.channel)).toEqual(['email', 'sms', 'email', 'sms']);
    for (const m of sentAll(r)) noAmount(`${m.subject ?? ''} ${m.body}`, `${m.channel} message`);

    const run = runOf(r);
    expect(tasks(r)).toEqual([
      { title: 'Balance: no payment after 30 days', team: 'billing', priority: 'normal', ops_ref: `wf:${run.id}:s5` },
      { title: 'Balance: escalation after 45 days', team: 'billing', priority: 'high', ops_ref: `wf:${run.id}:s6` },
    ]);
    // The escalation is the end: the run is completed with no exhausted task after it.
    expect(run).toMatchObject({ state: 'completed', exit_reason: 'exhausted', goal: null });
    expect(tasks(r)).toHaveLength(2);
  });

  it('a link the pms cannot make retries the step in 30 minutes', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    const { p } = r;
    await tick(r);
    // Dentrix does not know the patient just now: the link cannot be made.
    const record = r.mocks.store.get<Patient>('patient', p.id) as Patient;
    r.mocks.store.remove('patient', p.id);

    moveTo(r.db, DAY);
    await tick(r);
    const at = now().toISOString();
    // Nothing went out, no half-made link is left, the failure is on the step, and it is due again in 30 minutes.
    expect(sentAll(r)).toEqual([]);
    expect(links(r)).toEqual([]);
    expect(stepRows(r)).toEqual([{ step_id: 's1', kind: 'message', channel: 'email', outcome: 'failed', reason: 'field_values' }]);
    const waiting = runOf(r);
    expect(waiting).toMatchObject({ state: 'active', next_step_id: 's1' });
    expect(waiting.next_due_at).toBe(new Date(Date.parse(at) + 30 * 60_000).toISOString());

    // Before the 30 minutes: not tried again.
    minutes(29);
    await tick(r);
    expect(stepRows(r)).toHaveLength(1);
    // Dentrix is back; the retry at 30 minutes sends the day-1 email with the patient's link.
    r.mocks.store.put('patient', p.id, record);
    minutes(1);
    await tick(r);
    expect(stepRows(r).map((s) => [s.step_id, s.outcome, s.reason])).toEqual([
      ['s1', 'failed', 'field_values'],
      ['s1', 'sent', null],
    ]);
    const [mail] = outbound(r, 'email');
    expect(outbound(r, 'email')).toHaveLength(1);
    expect(mail?.body).toBe(textFor('s1', 'en', p.first_name, payUrl(r, links(r)[0] as LinkRow)));
    // The failure left no link and no patient in the log.
    expect(log.text()).not.toContain('/dentrix/pay/');
    expect(log.text()).not.toContain(p.email);
  });

  it('no log line carries a pay link, a link id or an amount', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    const { p } = r;
    await tick(r);
    for (const day of [1, 7]) {
      moveTo(r.db, day * DAY);
      await tick(r);
    }
    const [, second] = links(r);
    moveTo(r.db, 8 * DAY);
    expect((await http('POST', payUrl(r, second as LinkRow))).status).toBe(200);
    expect((await runIncrementalSync(r.deps)).ok).toBe(true);
    moveTo(r.db, 14 * DAY);
    await tick(r);
    expect(runOf(r)).toMatchObject({ state: 'exited', exit_reason: 'paid' });

    // The flow did log (this is not a silent logger), and nothing in it is the link, its id or the amount.
    const lines = log.lines();
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.some((l) => l.msg === 'workflow step')).toBe(true);
    const text = log.text();
    expect(links(r)).toHaveLength(2);
    for (const l of links(r)) expect(text).not.toContain(l.id);
    expect(text).not.toContain('/dentrix/pay/');
    expect(text).not.toMatch(/https?:\/\/[^"\s]*pay/i);
    // (Ports are digits too: a bare 48217 counts only when it is not a port.)
    for (const form of ['482.17', '48,217', '$482']) expect(text).not.toContain(form);
    expect(text).not.toMatch(/(?<![:\d])48217(?!\d)/);
    // No message text or address either.
    expect(text).not.toContain(p.email);
    expect(text).not.toContain(p.phone);
    expect(text).not.toContain('balance on your account');
  });
});
