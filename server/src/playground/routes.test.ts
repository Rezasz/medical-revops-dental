import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, seedAgent, testEnv, type CapturedLog, type FakeChatModel, type TestApp } from '../../test/helpers.js';
import { NOT_OFFERED } from '../actions/texts.js';
import { createAssistantEngine, type AssistantEngine, type TurnSubject } from '../assistant/engine.js';
import { fixedMessage } from '../assistant/guardrails/messages.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import type { AssistantService } from '../assistant/trigger.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type {
  ActionTrace,
  Channel,
  ChatRequest,
  ChatResponse,
  CrmPatientRow,
  PlaygroundMessage,
  PlaygroundSession,
  PlaygroundTurn,
  ToolCall,
} from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { findCrmPatientsByAddress } from '../crm/read.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { ATLANTIC_SCENARIOS } from '../seed/atlanticSetup.js';
import { GENERAL_OPENERS } from './openers.js';

const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00'); // the practice is open
const HUMAN = DEFAULT_ASSISTANT_SETTINGS.human_name;
const GREETING = DEFAULT_ASSISTANT_SETTINGS.greetings.text;
let clockMs = TUESDAY_10;

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Sent {
  channel: Channel;
  to: string;
  body: string;
}

interface Rig {
  t: TestApp;
  db: Db;
  mocks: RunningMocks;
  engine: AssistantEngine;
  /** every subject runDry was given, as given */
  seen: TurnSubject[];
  sent: Sent[];
  log: CapturedLog;
  staffId: number;
  cookie: string;
}

/** Fake providers behind the real registry: anything that reached a channel would land in `sent`. */
function withFakes(inner: ChannelRegistry, sent: Sent[]): ChannelRegistry {
  const fake = (channel: Channel): ChannelProvider => ({
    channel,
    integrationId: 0,
    from: channel === 'email' ? 'frontdesk@example.com' : '+16025550100',
    async send(to, content) {
      sent.push({ channel, to, body: content.body });
      return { provider_message_id: `${channel}_${sent.length}` };
    },
  });
  const providers: Partial<Record<Channel, ChannelProvider>> = { sms: fake('sms'), email: fake('email'), whatsapp: fake('whatsapp'), webchat: fake('webchat') };
  return { forChannel: (c) => providers[c] ?? inner.forChannel(c), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

const SCENARIOS = [
  {
    key: 'book_visit',
    title: 'Book a visit',
    when_applies: 'The patient wants to book a cleaning or check-up.',
    steps: '1. Check who it is with @verify_identity.\n2. Offer times with @find_slots.\n3. Book the one they pick with @book_slot.',
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'book_slot',
  },
  {
    key: 'hours',
    title: 'Hours, location and FAQ',
    when_applies: 'The patient asks when the practice is open or where it is.',
    steps: '1. Answer from the practice facts.',
    policy: 'auto',
    team_key: 'front_office',
  },
] as const;

async function rig(o: { log?: CapturedLog } = {}): Promise<Rig> {
  clockMs = TUESDAY_10;
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const log = o.log ?? captureLogger();
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env, log: log.log });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(t.deps)).ok).toBe(true);
  const sent: Sent[] = [];
  t.deps.channels = withFakes(t.deps.channels, sent);
  for (const [key, name] of [
    ['front_office', 'Front office'],
    ['billing', 'Billing'],
    ['clinical', 'Clinical'],
  ] as const) {
    createTeam(t.db, { key, name });
  }
  for (const s of SCENARIOS) upsertScenario(t.db, ScenarioInput.parse(s));
  const engine = createAssistantEngine(t.deps);
  const seen: TurnSubject[] = [];
  const watched: AssistantService = {
    onConversation: (id, signal) => engine.onConversation(id, signal),
    async runDry(subject, opts) {
      seen.push(structuredClone(subject));
      return engine.runDry(subject, opts);
    },
  };
  t.deps.assistant = watched;
  const staff = seedAgent(t.db);
  const cookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' });
  return { t, db: t.db, mocks, engine, seen, sent, log, staffId: staff.id, cookie };
}

// ───────────── the scripted model ─────────────

const FLAGS = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };
const USAGE = { input_tokens: 100, output_tokens: 20 };

interface Script {
  classify?: Record<string, unknown>;
  /** the tool loop's rounds, in order; the last one repeats */
  loop?: ((req: ChatRequest) => ChatResponse)[];
}

const kindOf = (req: ChatRequest): 'classify' | 'check' | 'loop' => {
  const system = req.messages[0]?.content ?? '';
  if (system.startsWith('You sort the new messages')) return 'classify';
  if (system.startsWith('You check a reply')) return 'check';
  return 'loop';
};

function scripted(s: Script): FakeChatModel {
  let round = 0;
  return fakeChatModel(async (req) => {
    const kind = kindOf(req);
    if (kind === 'classify') {
      return { content: JSON.stringify({ scenario_key: null, confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Wants help.', ...s.classify }), tool_calls: [], usage: USAGE };
    }
    if (kind === 'check') return { content: JSON.stringify(CLEAN), tool_calls: [], usage: USAGE };
    const steps = s.loop ?? [() => say('Happy to help.')];
    const step = steps[Math.min(round, steps.length - 1)] as (req: ChatRequest) => ChatResponse;
    round += 1;
    return { ...step(req), usage: USAGE };
  });
}

const say = (content: string): ChatResponse => ({ content, tool_calls: [] });
let callSeq = 0;
const call = (name: string, args: unknown): ChatResponse => ({ content: null, tool_calls: [{ id: `call_${(callSeq += 1)}`, name, arguments: JSON.stringify(args) } satisfies ToolCall] });
function lastTool(req: ChatRequest): { ok: boolean; value?: Record<string, unknown> } {
  const m = [...req.messages].reverse().find((x) => x.role === 'tool');
  return JSON.parse(m && m.role === 'tool' ? m.content : '{}') as { ok: boolean; value?: Record<string, unknown> };
}
const optionsIn = (req: ChatRequest): { slot_id: string; label: string }[] => (lastTool(req).value?.options as { slot_id: string; label: string }[]) ?? [];
const calls = (m: FakeChatModel, kind: 'classify' | 'check' | 'loop'): ChatRequest[] => m.requests.filter((r) => kindOf(r) === kind);

// ───────────── patients and requests ─────────────

/** Active, English-speaking, alone on their number, with an email, and not named like the human contact. */
function patients(r: Rig): CrmPatientRow[] {
  return r.db
    .prepare(
      `SELECT * FROM crm_patients WHERE status = 'active' AND preferred_language = 'en' AND email IS NOT NULL AND first_name <> ?
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id`,
    )
    .all(HUMAN) as CrmPatientRow[];
}
function patient(r: Rig, skip = 0): CrmPatientRow {
  const p = patients(r)[skip];
  if (!p) throw new Error('no such patient in the dataset');
  return p;
}

function inject(r: Rig, method: 'GET' | 'POST' | 'DELETE', url: string, o: { body?: unknown; cookie?: string } = {}): Promise<LightMyRequestResponse> {
  return r.t.app.inject({ method, url, headers: { cookie: o.cookie ?? r.cookie }, ...(o.body !== undefined ? { payload: o.body as object } : {}) });
}

async function start(r: Rig, body: Record<string, unknown>, cookie?: string): Promise<PlaygroundSession> {
  const res = await inject(r, 'POST', '/api/playground/sessions', { body, ...(cookie ? { cookie } : {}) });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { session: PlaygroundSession }).session;
}

async function play(r: Rig, id: number, body: string, cookie?: string): Promise<{ messages: PlaygroundMessage[]; turn: PlaygroundTurn }> {
  clockMs += 1_000;
  const res = await inject(r, 'POST', `/api/playground/sessions/${id}/messages`, { body: { body }, ...(cookie ? { cookie } : {}) });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { messages: PlaygroundMessage[]; turn: PlaygroundTurn };
}

const kinds = (t: PlaygroundTurn): string[] => t.steps.map((s) => s.kind);
const detailOf = (t: PlaygroundTurn, kind: string): Record<string, unknown> | undefined => t.steps.find((s) => s.kind === kind)?.detail as Record<string, unknown> | undefined;
const actionsOf = (t: PlaygroundTurn): ActionTrace[] => t.steps.filter((s) => s.kind === 'action').map((s) => s.detail as ActionTrace);

/** Row counts of every table but the playground's three, and what the mocks and channels hold. */
function counts(r: Rig): Record<string, number> {
  const tables = r.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'playground_%' ORDER BY name").pluck().all() as string[];
  const out: Record<string, number> = Object.fromEntries(tables.map((tb) => [tb, r.db.prepare(`SELECT count(*) FROM "${tb}"`).pluck().get() as number]));
  out['mocks:appointments'] = r.mocks.store.list<Appointment>('appointment').length;
  out['channels:sent'] = r.sent.length;
  return out;
}
const playgroundCounts = (r: Rig) =>
  Object.fromEntries(['playground_sessions', 'playground_messages', 'playground_turns'].map((tb) => [tb, r.db.prepare(`SELECT count(*) FROM ${tb}`).pluck().get() as number]));

describe('playground routes', () => {
  it('a chosen patient plays verified and linked on every channel; a new number plays unknown, a new email or chat address unverified, and neither is on file', async () => {
    const r = await rig();
    const p = patient(r);
    for (const channel of ['sms', 'whatsapp', 'email', 'webchat', 'voice'] as const) {
      r.t.deps.chatModel = scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 AM.')] });
      const s = await start(r, { channel, patient_id: p.id });
      expect(s, channel).toMatchObject({ channel, identity: 'verified', patient: { id: p.id, name: `${p.first_name} ${p.last_name}` }, assistant: 'on' });
      const { turn } = await play(r, s.id, 'What are your hours?');
      const c = r.seen.at(-1)?.conversation;
      expect(c, channel).toMatchObject({ id: -s.id, kind: 'patient', channel, patient_id: p.id, identity: 'verified', status: 'open' });
      expect(detailOf(turn, 'identified'), channel).toMatchObject({ tier: 'verified' });
      expect(turn.outcome, channel).toBe('replied');
    }
    for (const channel of ['sms', 'email'] as const) {
      r.t.deps.chatModel = scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 AM.')] });
      const s = await start(r, { channel, patient_id: null });
      expect(s, channel).toMatchObject({ channel, identity: 'unknown', patient: null });
      const { turn } = await play(r, s.id, 'What are your hours?');
      const c = r.seen.at(-1)?.conversation;
      expect(c, channel).toMatchObject({ id: -s.id, patient_id: null, identity: 'unknown' });
      expect(c?.address, channel).toMatch(channel === 'email' ? /^new\.\d{4}@example\.com$/ : /^\+1602555\d{4}$/);
      expect(findCrmPatientsByAddress(r.db, channel, c?.address ?? ''), channel).toEqual([]);
      // The engine's own tier for nobody on file: unknown by number; an email address is never more than unverified (FD-29).
      expect(detailOf(turn, 'identified'), channel).toMatchObject({ tier: channel === 'email' ? 'unverified' : 'unknown' });
    }
    // A patient the mirror does not hold, and a channel the patient has no address on.
    expect((await inject(r, 'POST', '/api/playground/sessions', { body: { channel: 'sms', patient_id: 'pat_nobody' } })).json()).toEqual({ error: 'unknown_patient' });
    const noEmail = r.db.prepare("SELECT id FROM crm_patients WHERE email IS NULL AND phone IS NOT NULL ORDER BY id LIMIT 1").pluck().get() as string;
    const refused = await inject(r, 'POST', '/api/playground/sessions', { body: { channel: 'email', patient_id: noEmail } });
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: 'no_address' }]);
  });

  // FD-162: the dry run holds the rule a real turn does: a time this turn found, which the patient never read, is not booked.
  it('a booking conversation runs dry: a time found in the same turn is never booked, the reply offers it, and no appointment, message, event, draft, conversation or assistant turn is written outside the playground', async () => {
    const r = await rig();
    const p = patient(r);
    const s = await start(r, { channel: 'sms', patient_id: p.id });
    let label = '';
    let refusal: unknown = null;
    r.t.deps.chatModel = scripted({
      classify: { scenario_key: 'book_visit' },
      loop: [
        () => call('find_slots', { type: 'prophy' }),
        (req) => {
          label = optionsIn(req)[0]?.label ?? '';
          return call('book_slot', { slot_id: optionsIn(req)[0]?.slot_id ?? 'none' });
        },
        (req) => {
          refusal = lastTool(req);
          return say(`I can offer ${label}. Does that work?`);
        },
      ],
    });
    const before = counts(r);
    const pgBefore = playgroundCounts(r);
    const { messages, turn } = await play(r, s.id, 'Can I book a cleaning?');

    expect(counts(r)).toEqual(before);
    expect(playgroundCounts(r)).toEqual({ ...pgBefore, playground_messages: pgBefore.playground_messages! + 2, playground_turns: pgBefore.playground_turns! + 1 });
    // find_slots signed its options with the negative id; the dry book_slot of one was refused as not offered.
    const acts = actionsOf(turn);
    expect(acts.map((a) => [a.name, a.dry_run, (a.result as { ok: boolean }).ok])).toEqual([
      ['find_slots', true, true],
      ['book_slot', true, false],
    ]);
    expect(refusal).toEqual({ ok: false, error: 'expired', hint: NOT_OFFERED });
    expect(label).not.toBe('');
    expect(turn.outcome).toBe('replied');
    expect(messages.map((m) => [m.direction, m.body, m.turn_id])).toEqual([
      ['in', 'Can I book a cleaning?', turn.id],
      ['out', `${GREETING}\n\nI can offer ${label}. Does that work?`, turn.id],
    ]);
  });

  it("a session's second reply carries no greeting, and a pick of the first turn's offer books dry", async () => {
    const r = await rig();
    const p = patient(r);
    const s = await start(r, { channel: 'sms', patient_id: p.id });
    let offered: { slot_id: string; label: string }[] = [];
    r.t.deps.chatModel = scripted({
      classify: { scenario_key: 'book_visit' },
      loop: [
        () => call('find_slots', { type: 'prophy' }),
        (req) => {
          offered = optionsIn(req);
          return say(`Options: ${offered.map((o, i) => `${i + 1}) ${o.label}`).join(' ')}`);
        },
      ],
    });
    const before = counts(r);
    const first = await play(r, s.id, 'I need a cleaning');
    expect(offered.length).toBeGreaterThan(1);
    expect(first.messages.at(-1)?.body).toBe(`${GREETING}\n\nOptions: ${offered.map((o, i) => `${i + 1}) ${o.label}`).join(' ')}`);

    // The model only chats: the pick books in code, from the offer the first turn holds.
    r.t.deps.chatModel = scripted({ classify: { scenario_key: 'book_visit' }, loop: [() => say('Great choice, see you then!')] });
    const second = await play(r, s.id, '1');
    expect(detailOf(second.turn, 'completion')).toEqual({ action: 'book_slot', picked: true });
    const book = actionsOf(second.turn);
    expect(book.map((a) => [a.name, a.dry_run, (a.result as { ok: boolean }).ok])).toEqual([['book_slot', true, true]]);
    expect(second.messages.at(-1)?.body).toBe(`You're booked for ${offered[0]!.label}.`);
    expect(r.seen.at(-1)?.offered?.options).toEqual(offered.map((o) => ({ slot_id: o.slot_id, label: o.label })));
    // Nothing outside the Playground's tables, and no appointment in the mock Dentrix.
    expect(counts(r)).toEqual(before);
  });

  it("a new number's name and date of birth, sent after the assistant asked for them, stay in new patient intake (FD-161)", async () => {
    const r = await rig();
    const seed = ATLANTIC_SCENARIOS.find((x) => x.key === 'new_patient_intake');
    if (!seed) throw new Error('no seed scenario new_patient_intake');
    upsertScenario(r.db, ScenarioInput.parse(seed));
    const s = await start(r, { channel: 'sms', patient_id: null });
    const before = counts(r);
    // The demo script's first two texts and the live run's classifications and replies (LIVE-SIM events.log).
    r.t.deps.chatModel = scripted({
      classify: { scenario_key: 'new_patient_intake', reason: 'The sender explicitly identifies as a new patient and is looking to schedule an initial visit for a cleaning.' },
      loop: [() => say('Welcome to Atlantic Dental! We are happy to help you with that. To get started, may I have your first name?')],
    });
    const first = await play(r, s.id, 'hi! are you taking new patients? i need a cleaning');
    expect(detailOf(first.turn, 'policy')).toEqual({ policy: 'auto', scenario_key: 'new_patient_intake', via: 'new_patient_intake' });

    let offered: { slot_id: string; label: string }[] = [];
    r.t.deps.chatModel = scripted({
      classify: { scenario_key: null, confidence: 'low', reason: '' },
      loop: [
        () => call('register_new_patient', { first_name: 'Noor', last_name: 'Valtierra', date_of_birth: '1985-06-14' }),
        () => call('find_slots', { type: 'new_patient_exam' }),
        (req) => {
          offered = optionsIn(req);
          return say(`Thank you, Noor. Here are our next available times for a new patient exam:\n\n${offered.map((o) => `- ${o.label}`).join('\n')}\n\nWhich of these works best for you?`);
        },
      ],
    });
    const second = await play(r, s.id, "I'm Noor Valtierra, dob 6/14/1985");
    // The session holds its scenario as a conversation does, and the engine places the turn with it.
    expect(r.seen.at(-1)?.active).toMatchObject({ scenario_key: 'new_patient_intake', via: 'new_patient_intake' });
    expect(detailOf(second.turn, 'classified')).toMatchObject({ scenario_key: null, confidence: 'low', hint: 'scenario' });
    expect(detailOf(second.turn, 'policy')).toEqual({ policy: 'auto', scenario_key: 'new_patient_intake', via: 'new_patient_intake' });
    expect(second.turn.outcome).toBe('replied');
    expect(offered.length).toBeGreaterThan(1);
    expect(second.messages.at(-1)?.body).toContain(offered[0]!.label);
    expect(counts(r)).toEqual(before);
  });

  it("a turn's steps come back in order — identified, classified with its reason, policy, actions with masked arguments, reply, gate — with latency and tokens", async () => {
    const r = await rig();
    const p = patient(r);
    const s = await start(r, { channel: 'sms', patient_id: p.id });
    r.t.deps.chatModel = scripted({
      classify: { scenario_key: 'book_visit', reason: 'Asks to book a cleaning' },
      loop: [
        () => call('verify_identity', { first_name: p.first_name, date_of_birth: p.date_of_birth }),
        () => call('find_slots', { type: 'prophy' }),
        () => say('I have a few times this week.'),
      ],
    });
    const { turn } = await play(r, s.id, 'I need a cleaning');
    expect(kinds(turn)).toEqual(['identified', 'classified', 'policy', 'action', 'action', 'reply', 'guard_out', 'gate']);
    expect(detailOf(turn, 'classified')).toMatchObject({ scenario_key: 'book_visit', reason: 'Asks to book a cleaning' });
    expect(detailOf(turn, 'policy')).toMatchObject({ policy: 'auto', scenario_key: 'book_visit' });
    expect(detailOf(turn, 'gate')).toEqual({ outcome: 'dry_run' });
    const [verify, find] = actionsOf(turn);
    expect(verify).toMatchObject({ name: 'verify_identity', dry_run: true, args: { first_name: `${[...p.first_name][0]}…`, date_of_birth: '••••-••-••' } });
    expect(find).toMatchObject({ name: 'find_slots', dry_run: true, args: { type: 'prophy' } });
    expect(JSON.stringify(verify?.args)).not.toContain(p.date_of_birth);
    expect(turn.scenario_key).toBe('book_visit');
    // Five model calls (classify, three rounds, the outbound check) at 100 in and 20 out each.
    expect([turn.tokens_in, turn.tokens_out]).toEqual([500, 100]);
    const at = turn.steps.map((x) => x.at_ms);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(turn.latency_ms).toBeGreaterThanOrEqual(at.at(-1) ?? 0);
    // Read back, the stored turn is the one returned.
    const read = (await inject(r, 'GET', `/api/playground/sessions/${s.id}`)).json() as { turns: PlaygroundTurn[] };
    expect(read.turns).toEqual([turn]);
  });

  it('history carries across turns, and a new session starts empty', async () => {
    const r = await rig();
    const p = patient(r);
    const model = scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('Sure, ask away.')] });
    r.t.deps.chatModel = model;
    const s = await start(r, { channel: 'sms', patient_id: p.id });
    await play(r, s.id, 'Hi, I have a question');
    await play(r, s.id, 'When do you open on Friday?');
    const second = calls(model, 'loop').at(-1);
    const text = JSON.stringify(second?.messages ?? []);
    expect(text).toContain('Hi, I have a question');
    expect(text).toContain('Sure, ask away.');
    expect(text).toContain('When do you open on Friday?');
    expect(r.seen.at(-1)?.history.map((m) => [m.direction, m.body.endsWith('Sure, ask away.') ? 'reply' : m.body])).toEqual([
      ['in', 'Hi, I have a question'],
      ['out', 'reply'],
      ['in', 'When do you open on Friday?'],
    ]);
    const read = (await inject(r, 'GET', `/api/playground/sessions/${s.id}`)).json() as { messages: PlaygroundMessage[]; turns: PlaygroundTurn[] };
    expect(read.messages.map((m) => m.direction)).toEqual(['in', 'out', 'in', 'out']);
    expect(read.turns).toHaveLength(2);

    const fresh = await start(r, { channel: 'sms', patient_id: p.id });
    expect((await inject(r, 'GET', `/api/playground/sessions/${fresh.id}`)).json()).toEqual({ session: fresh, messages: [], turns: [] });
    await play(r, fresh.id, 'Are you open Saturday?');
    expect(r.seen.at(-1)?.history.map((m) => m.body)).toEqual(['Are you open Saturday?']);
    expect(JSON.stringify(calls(model, 'loop').at(-1)?.messages ?? [])).not.toContain('Hi, I have a question');
  });

  it('a money opener hands off to Billing without a pause; a person request pauses the session, and the next message is answered only by a reply responder', async () => {
    const r = await rig();
    const answered: { dryRun: boolean; texts: string[] }[] = [];
    r.t.deps.replyResponders = [
      {
        key: 'stub_offer',
        async respond(_c, texts, o) {
          answered.push({ dryRun: o.dryRun, texts });
          return texts.includes('YES') ? { handled: true, reply: 'Done, see you Thursday at 9:00 AM.', detail: { picked: 1 } } : { handled: false };
        },
      },
    ];
    const model = scripted({});
    r.t.deps.chatModel = model;
    const p = patient(r);
    const s = await start(r, { channel: 'sms', patient_id: p.id });

    // The money card answers in code: its holding message, Billing. FD-30's money card does not pause the assistant
    // (guardrails/cards.ts, pauseAssistant false), so the session follows the handoff step and stays on.
    const money = await play(r, s.id, 'How much is a crown?');
    expect(money.turn.outcome).toBe('handed_off');
    expect(detailOf(money.turn, 'handoff')).toMatchObject({ team: 'billing', paused: false, via: 'card:money' });
    expect(money.messages.at(-1)?.body).toBe(fixedMessage('money_holding', 'en', { humanName: HUMAN }));
    expect(((await inject(r, 'GET', `/api/playground/sessions/${s.id}`)).json() as { session: PlaygroundSession }).session.assistant).toBe('on');

    // A hand-off that pauses (the person request) pauses the session.
    const person = await play(r, s.id, 'Can I talk to a person?');
    expect(detailOf(person.turn, 'handoff')).toMatchObject({ paused: true });
    expect(((await inject(r, 'GET', `/api/playground/sessions/${s.id}`)).json() as { session: PlaygroundSession }).session.assistant).toBe('paused');
    // Two requests: the classifier behind each card, asked with no scenarios for its emergency flag (FD-109).
    expect(model.requests.map((q) => [kindOf(q), (q.messages[0]?.content ?? '').includes('\nScenarios:\n- (none)\n')])).toEqual([
      ['classify', true],
      ['classify', true],
    ]);

    // Paused: only the reply responder answers; anything else is skipped, with no model call.
    const yes = await play(r, s.id, 'YES');
    expect(yes.turn.outcome).toBe('replied');
    expect(kinds(yes.turn)).toContain('responder');
    // No greeting: the holding messages before it were the assistant's, as on the saved twin (FD-110).
    expect(yes.messages.at(-1)?.body).toBe('Done, see you Thursday at 9:00 AM.');
    expect(r.seen.at(-1)?.conversation).toMatchObject({ assistant: 'paused', assistant_paused_until: null });
    const other = await play(r, s.id, 'What are your hours?');
    expect(other.turn.outcome).toBe('skipped');
    expect(other.messages).toHaveLength(1);
    expect(answered.map((a) => a.dryRun)).toEqual([true, true]);
    // Still only the two behind the cards: the paused turns asked none.
    expect(model.requests).toHaveLength(2);
    expect(r.sent).toEqual([]);

    // Start over is a fresh session with the same channel and player: the assistant is on again.
    const again = await start(r, { channel: 'sms', patient_id: p.id });
    expect(again).toMatchObject({ assistant: 'on', identity: 'verified' });
  });

  it('sessions are private to their creator and capped at 20', async () => {
    const r = await rig();
    const p = patient(r);
    const other = seedAgent(r.db);
    const otherCookie = authCookie(r.t.app, r.db, { kind: 'staff', staff_id: other.id, role: 'staff' });
    const ownerCookie = authCookie(r.t.app, r.db, { kind: 'owner' });
    r.t.deps.chatModel = scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 AM.')] });
    const first = await start(r, { channel: 'sms', patient_id: p.id });
    await play(r, first.id, 'What are your hours?');

    for (const cookie of [otherCookie, ownerCookie]) {
      expect((await inject(r, 'GET', `/api/playground/sessions/${first.id}`, { cookie })).statusCode).toBe(404);
      expect((await inject(r, 'POST', `/api/playground/sessions/${first.id}/messages`, { cookie, body: { body: 'Hello' } })).statusCode).toBe(404);
      expect((await inject(r, 'DELETE', `/api/playground/sessions/${first.id}`, { cookie })).statusCode).toBe(404);
      expect((await inject(r, 'GET', '/api/playground/sessions', { cookie })).json()).toEqual({ sessions: [] });
    }
    // The owner's sessions are the owner's.
    const owners = await start(r, { channel: 'sms', patient_id: null }, ownerCookie);
    expect(((await inject(r, 'GET', '/api/playground/sessions', { cookie: ownerCookie })).json() as { sessions: PlaygroundSession[] }).sessions.map((x) => x.id)).toEqual([owners.id]);

    const made = [first.id];
    for (let i = 0; i < 20; i += 1) made.push((await start(r, { channel: 'sms', patient_id: null })).id);
    const listed = ((await inject(r, 'GET', '/api/playground/sessions')).json() as { sessions: PlaygroundSession[] }).sessions.map((x) => x.id);
    expect(listed).toEqual(made.slice(1).reverse());
    expect((await inject(r, 'GET', `/api/playground/sessions/${first.id}`)).statusCode).toBe(404);
    // The oldest went with its messages and turns; the owner's session is untouched.
    expect(r.db.prepare('SELECT count(*) FROM playground_messages WHERE session_id = ?').pluck().get(first.id)).toBe(0);
    expect(r.db.prepare('SELECT count(*) FROM playground_turns WHERE session_id = ?').pluck().get(first.id)).toBe(0);
    expect((await inject(r, 'GET', `/api/playground/sessions/${owners.id}`, { cookie: ownerCookie })).statusCode).toBe(200);

    // Delete: theirs only, then gone.
    const last = made.at(-1) as number;
    expect((await inject(r, 'DELETE', `/api/playground/sessions/${last}`)).statusCode).toBe(204);
    expect((await inject(r, 'GET', `/api/playground/sessions/${last}`)).statusCode).toBe(404);
  });

  it('a second message while a turn runs is refused', async () => {
    const r = await rig();
    const p = patient(r);
    const s = await start(r, { channel: 'sms', patient_id: p.id });
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = (): void => {};
    const inModel = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const inner = scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 AM.')] });
    r.t.deps.chatModel = fakeChatModel(async (req) => {
      entered();
      await held;
      return inner.complete(req);
    });
    const first = inject(r, 'POST', `/api/playground/sessions/${s.id}/messages`, { body: { body: 'What are your hours?' } });
    await inModel;
    // A turn that is not refused would wait on the held model: the timer ends that wait, so the test fails here.
    const timer = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000));
    const second = await Promise.race([inject(r, 'POST', `/api/playground/sessions/${s.id}/messages`, { body: { body: 'Hello?' } }), timer]);
    expect(second && [second.statusCode, second.json()]).toEqual([409, { error: 'turn_running' }]);
    // Another session of the same person is not held up.
    const elsewhere = await start(r, { channel: 'sms', patient_id: null });
    r.t.deps.assistant = { onConversation: async () => {}, runDry: async () => ({ turn_id: 0, outcome: 'skipped', reply: null, steps: [], tokens_in: null, tokens_out: null, latency_ms: 0 }) };
    expect((await inject(r, 'POST', `/api/playground/sessions/${elsewhere.id}/messages`, { body: { body: 'Hi' } })).statusCode).toBe(200);
    release();
    expect((await first).statusCode).toBe(200);
    // The refused message was never stored.
    const read = (await inject(r, 'GET', `/api/playground/sessions/${s.id}`)).json() as { messages: PlaygroundMessage[] };
    expect(read.messages.map((m) => m.body)).not.toContain('Hello?');

    // A turn that throws still lets go of the session.
    r.t.deps.assistant = {
      onConversation: async () => {},
      runDry: async () => {
        throw new Error('engine down');
      },
    };
    expect((await inject(r, 'POST', `/api/playground/sessions/${s.id}/messages`, { body: { body: 'Still there?' } })).statusCode).toBe(500);
    // The failed turn leaves no message: a retry would otherwise show it twice, and the next turn's history would carry it.
    const afterFail = (await inject(r, 'GET', `/api/playground/sessions/${s.id}`)).json() as { messages: PlaygroundMessage[] };
    expect(afterFail.messages.map((m) => m.body)).not.toContain('Still there?');
    r.t.deps.assistant = { onConversation: async () => {}, runDry: async () => ({ turn_id: 0, outcome: 'skipped', reply: null, steps: [], tokens_in: null, tokens_out: null, latency_ms: 0 }) };
    expect((await inject(r, 'POST', `/api/playground/sessions/${s.id}/messages`, { body: { body: 'Hello again' } })).statusCode).toBe(200);
  });

  it('a session deleted while its turn runs lends neither its id nor its turn to the next session', async () => {
    const r = await rig();
    const p = patient(r);
    const a = await start(r, { channel: 'sms', patient_id: p.id });
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = (): void => {};
    const inModel = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const inner = scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 AM.')] });
    r.t.deps.chatModel = fakeChatModel(async (req) => {
      entered();
      await held;
      return inner.complete(req);
    });
    const first = inject(r, 'POST', `/api/playground/sessions/${a.id}/messages`, { body: { body: 'What are your hours?' } });
    await inModel;
    expect((await inject(r, 'DELETE', `/api/playground/sessions/${a.id}`)).statusCode).toBe(204);
    const b = await start(r, { channel: 'sms', patient_id: null });
    expect(b.id).not.toBe(a.id);
    r.t.deps.assistant = { onConversation: async () => {}, runDry: async () => ({ turn_id: 0, outcome: 'skipped', reply: null, steps: [], tokens_in: null, tokens_out: null, latency_ms: 0 }) };
    expect((await inject(r, 'POST', `/api/playground/sessions/${b.id}/messages`, { body: { body: 'Hi from B' } })).statusCode).toBe(200);
    release();
    expect((await first).statusCode).toBe(404);
    const read = (await inject(r, 'GET', `/api/playground/sessions/${b.id}`)).json() as { messages: PlaygroundMessage[]; turns: PlaygroundTurn[] };
    expect(read.messages.map((m) => m.body)).toEqual(['Hi from B']);
    expect(read.turns).toHaveLength(1);
  });

  it('each person runs at most 20 turns a minute', async () => {
    const r = await rig();
    r.t.deps.assistant = { onConversation: async () => {}, runDry: async () => ({ turn_id: 0, outcome: 'skipped', reply: null, steps: [], tokens_in: null, tokens_out: null, latency_ms: 0 }) };
    const s = await start(r, { channel: 'sms', patient_id: null });
    for (let i = 0; i < 20; i += 1) expect((await inject(r, 'POST', `/api/playground/sessions/${s.id}/messages`, { body: { body: `try ${i}` } })).statusCode).toBe(200);
    const over = await inject(r, 'POST', `/api/playground/sessions/${s.id}/messages`, { body: { body: 'one more' } });
    expect([over.statusCode, over.json()]).toEqual([429, { error: 'rate_limited' }]);
    // Someone else is not counted with them.
    const other = seedAgent(r.db);
    const otherCookie = authCookie(r.t.app, r.db, { kind: 'staff', staff_id: other.id, role: 'staff' });
    const theirs = await start(r, { channel: 'sms', patient_id: null }, otherCookie);
    expect((await inject(r, 'POST', `/api/playground/sessions/${theirs.id}/messages`, { cookie: otherCookie, body: { body: 'hi' } })).statusCode).toBe(200);
  });

  it("openers: a scenario's own first, then the general ones", async () => {
    const r = await rig();
    upsertScenario(r.db, ScenarioInput.parse({ ...SCENARIOS[0], openers: ['Can I book a cleaning?', '¿Tienen citas el sábado?'] }));
    upsertScenario(r.db, ScenarioInput.parse({ ...SCENARIOS[1], openers: ['When do you open?'], enabled: false }));
    const get = async (q: string) => ((await inject(r, 'GET', `/api/playground/openers${q}`)).json() as { openers: unknown[] }).openers;
    expect(await get('?scenario=book_visit')).toEqual([{ text: 'Can I book a cleaning?', lang: 'en' }, { text: '¿Tienen citas el sábado?', lang: 'es' }, ...GENERAL_OPENERS]);
    expect(await get('')).toEqual(GENERAL_OPENERS);
    expect(await get('?scenario=no_such_scenario')).toEqual(GENERAL_OPENERS);
    expect(await get('?scenario=hours')).toEqual(GENERAL_OPENERS);
    // A session started from a scenario keeps its key; an unknown key is refused.
    expect(await start(r, { channel: 'sms', patient_id: null, scenario_key: 'book_visit' })).toMatchObject({ scenario_key: 'book_visit' });
    const unknown = await inject(r, 'POST', '/api/playground/sessions', { body: { channel: 'sms', patient_id: null, scenario_key: 'no_such_scenario' } });
    expect([unknown.statusCode, unknown.json()]).toEqual([400, { error: 'unknown_scenario' }]);
  });

  it('typed text and replies never reach the logs', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    const p = patient(r);
    r.t.deps.chatModel = scripted({ classify: { scenario_key: 'hours', reason: 'Quillwort reason' }, loop: [() => say('Marzipan answer about hours.')] });
    const s = await start(r, { channel: 'sms', patient_id: p.id });
    const { turn } = await play(r, s.id, 'Zanzibar question about Saturday hours');
    const money = await play(r, s.id, 'How much is a crown?');
    const lines = log.lines().filter((l) => l.msg === 'playground turn');
    expect(lines.map((l) => l.turn_id)).toEqual([turn.id, money.turn.id]);
    for (const line of lines) {
      const { level: _l, time: _t, pid: _p, hostname: _h, msg: _m, ...rest } = line;
      expect(Object.keys(rest).sort()).toEqual(['ms', 'outcome', 'session_id', 'turn_id']);
    }
    const text = log.text();
    const address = r.seen[0]?.conversation.address ?? '';
    for (const secret of ['Zanzibar', 'Marzipan', 'Quillwort', 'How much', 'crown', p.first_name, p.last_name, address, address.slice(2)]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('a request body cannot set the subject', async () => {
    const r = await rig();
    const p = patient(r);
    const extras = { identity: 'verified', address: p.phone, conversation: { id: 1, patient_id: p.id }, assistant: 'paused', id: 1 };
    for (const [key, value] of Object.entries(extras)) {
      const res = await inject(r, 'POST', '/api/playground/sessions', { body: { channel: 'sms', patient_id: null, [key]: value } });
      expect([res.statusCode, (res.json() as { error: string }).error], key).toEqual([400, 'invalid_request']);
    }
    expect(r.db.prepare('SELECT count(*) FROM playground_sessions').pluck().get()).toBe(0);
    r.t.deps.chatModel = scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 AM.')] });
    const s = await start(r, { channel: 'sms', patient_id: null });
    for (const [key, value] of Object.entries(extras)) {
      const res = await inject(r, 'POST', `/api/playground/sessions/${s.id}/messages`, { body: { body: 'Who am I?', [key]: value } });
      expect([res.statusCode, (res.json() as { error: string }).error], key).toEqual([400, 'invalid_request']);
    }
    expect(r.seen).toEqual([]);
    const { turn } = await play(r, s.id, 'Who am I?');
    expect(r.seen.at(-1)?.conversation).toMatchObject({ id: -s.id, patient_id: null, identity: 'unknown', assistant: 'on' });
    expect(r.seen.at(-1)?.conversation.address).not.toBe(p.phone);
    expect(detailOf(turn, 'identified')).toMatchObject({ tier: 'unknown' });
  });

  it('playing a chosen patient records one patient view, and a new number none', async () => {
    const r = await rig();
    const p = patient(r);
    const views = () =>
      r.db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'patient.view' ORDER BY id").all() as Record<string, unknown>[];
    r.t.deps.chatModel = scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 AM.')] });
    const s = await start(r, { channel: 'sms', patient_id: p.id });
    await play(r, s.id, 'What are your hours?');
    await inject(r, 'GET', `/api/playground/sessions/${s.id}`);
    expect(views()).toEqual([{ actor_kind: 'staff', actor_id: r.staffId, target_kind: 'patient', target_id: p.id, detail: JSON.stringify({ section: 'playground' }) }]);
    const fresh = await start(r, { channel: 'sms', patient_id: null });
    await play(r, fresh.id, 'What are your hours?');
    expect(views()).toHaveLength(1);
    // The owner's view is break-glass.
    await start(r, { channel: 'email', patient_id: p.id }, authCookie(r.t.app, r.db, { kind: 'owner' }));
    expect(views().at(-1)).toMatchObject({ actor_kind: 'break_glass', actor_id: null, target_id: p.id });
  });
});
