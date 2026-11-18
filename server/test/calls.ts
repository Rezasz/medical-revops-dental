// FD-64's call rig: the real app listening on a port, FD-63's mock voice provider and the Dentrix mock in this process,
// the voice channel seeded from the env as SEED_CONNECTORS=mocks does, FD-18's mirror synced, FD-30's engine over a
// scripted model behind the call runner, and FD-22's trigger (no quiet period on voice). The clock is pinned, practice
// time and real time alike, so the provider's timed steps run only when a test moves it or gives a zero delay.
// Invented names and numbers only; the scenarios are the test's own.

import type { AddressInfo } from 'node:net';
import { createAssistantEngine, type AssistantEngine } from '../src/assistant/engine.js';
import { ScenarioInput, upsertScenario } from '../src/assistant/scenarios.js';
import { createAssistantTrigger } from '../src/assistant/trigger.js';
import type { Classification, OutboundFlags } from '../src/assistant/classify.js';
import { callsIdle } from '../src/calls/events.js';
import { createCallRunner } from '../src/calls/runner.js';
import { inboundIdle } from '../src/channels/inbound.js';
import { seedChannelsFromEnv } from '../src/channels/seed.js';
import { seedConnectorsFromEnv } from '../src/connectors/seed.js';
import type { ChatRequest, ChatResponse, CrmPatientRow, ToolCall } from '../src/contracts.js';
import { createTeam } from '../src/conversations/teams.js';
import { runFullSync } from '../src/crm/sync.js';
import type { Db } from '../src/db/core.js';
import { parseSettingsKey } from '../src/integrations/crypto.js';
import { setClockForTests } from '../src/lib/clock.js';
import { dentrixModule } from '../src/mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../src/mocks/harness.js';
import { listMockCalls, type MockCall, type VoiceTimings } from '../src/mocks/voice/calls.js';
import { createVoiceModule } from '../src/mocks/voice/module.js';
import { buildTestApp, captureLogger, fakeChatModel, testEnv, type CapturedLog, type FakeChatModel, type TestApp, type TestDeps } from './helpers.js';

/** A Tuesday: open 07:30–16:30 practice time. */
export const OPEN_AT = '2026-11-10T10:00:00-07:00';
export const CLOSED_AT = '2026-11-10T20:00:00-07:00';
export const PRACTICE_PHONE = '+16025550100';

export interface CallRig {
  m: RunningMocks;
  t: TestApp;
  deps: TestDeps;
  db: Db;
  engine: AssistantEngine;
  log: CapturedLog;
  /** the pinned clock, in ms; move it with `advance` */
  now(): number;
  advance(ms: number): void;
  close(): Promise<void>;
}

const SCENARIOS = [
  {
    key: 'book_visit',
    title: 'Book a visit',
    when_applies: 'The caller wants to book a cleaning or check-up.',
    steps: '1. Offer times with @find_slots.\n2. Book the one they pick with @book_slot.',
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'book_slot',
  },
  {
    key: 'move_visit',
    title: 'Reschedule',
    when_applies: 'The caller wants to move a visit.',
    steps: '1. Check who it is with @verify_identity.\n2. Offer times with @find_slots.\n3. Book with @book_slot.',
    policy: 'draft',
    team_key: 'front_office',
  },
  {
    key: 'account',
    title: 'Account questions',
    when_applies: 'The caller asks about their own visits or account.',
    steps: '1. Check who it is with @verify_identity.\n2. Read the chart with @get_patient_overview.',
    policy: 'auto',
    team_key: 'front_office',
  },
  {
    key: 'hours',
    title: 'Hours, location and FAQ',
    when_applies: 'The caller asks when the practice is open or where it is.',
    steps: '1. Answer from the practice facts.',
    policy: 'auto',
    team_key: 'front_office',
  },
] as const;

/** Small provider timings: the desk answers and the box picks up on the next poll; nothing decides on its own. */
const TIMINGS: Partial<VoiceTimings> & { retryDelaysMs: number[] } = {
  pollMs: 10,
  decideMs: 3_600_000,
  deskAnswerMs: 0,
  deskRingMs: 0,
  ringMs: 3_600_000,
  scriptDelayMs: 0,
  maxCallMs: 3_600_000,
  retryDelaysMs: [1_000, 1_000, 1_000, 1_000],
};

export async function callRig(o: { at: string; log?: CapturedLog; model?: FakeChatModel; timings?: Partial<VoiceTimings> } = { at: CLOSED_AT }): Promise<CallRig> {
  let clockMs = Date.parse(o.at);
  setClockForTests(() => clockMs);
  const m = await startMocks({ modules: [dentrixModule, createVoiceModule({ ...TIMINGS, ...o.timings })] });
  const log = o.log ?? captureLogger();
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: m.url,
    MOCK_DENTRIX_TOKEN: m.token('dentrix'),
    MOCK_VOICE_API_KEY: m.ctx.secret('MOCK_VOICE_API_KEY'),
    MOCK_VOICE_WEBHOOK_SECRET: m.ctx.secret('MOCK_VOICE_WEBHOOK_SECRET'),
  });
  const t = await buildTestApp({ env, log: log.log, chatModel: o.model ?? scripted({}) });
  const key = parseSettingsKey(env.SETTINGS_KEY);
  seedConnectorsFromEnv(t.db, env, key);
  const synced = await runFullSync(t.deps);
  if (!synced.ok) throw new Error('mirror sync failed');
  seedChannelsFromEnv(t.db, env, key);
  t.deps.channels.reload();
  for (const [k, name] of [
    ['front_office', 'Front office'],
    ['billing', 'Billing'],
    ['clinical', 'Clinical'],
  ] as const) {
    createTeam(t.db, { key: k, name });
  }
  for (const s of SCENARIOS) upsertScenario(t.db, ScenarioInput.parse(s));
  // As wireServices does: the engine behind the call runner, and the trigger with its default quiet periods.
  const engine = createAssistantEngine(t.deps);
  t.deps.assistant = createCallRunner(t.deps, engine);
  // The real trigger; `heard` only satisfies the test deps' type and stays empty.
  t.deps.assistantTrigger = Object.assign(createAssistantTrigger(t.deps), { heard: [] });
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  m.env.MOCKS_APP_WEBHOOK_BASE = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}/webhooks`;
  return {
    m,
    t,
    deps: t.deps,
    db: t.db,
    engine,
    log,
    now: () => clockMs,
    advance(ms) {
      clockMs += ms;
    },
    async close() {
      t.deps.assistantTrigger.stop();
      await inboundIdle();
      await callsIdle();
      await m.close();
      await t.cleanup();
      setClockForTests(null);
    },
  };
}

/**
 * Polls `check` every 10 ms of real time until it holds, at most `ms`; then it answers what `check` last answered, so
 * the test's own assertion after it is what fails. `what` names the wait for the reader.
 */
export async function until<T>(_what: string, check: () => T | null | undefined | false, ms = 3_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if ((value !== null && value !== undefined && value !== false) || Date.now() > deadline) return value as T;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Waits for the app to settle: queued handlers, the trigger's turns and what call events started. */
export async function settle(r: CallRig): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await inboundIdle();
    await r.deps.assistantTrigger.idle();
    await callsIdle();
  }
}

export function mockCall(r: CallRig, id: string): MockCall {
  const call = listMockCalls(r.m.ctx).find((c) => c.id === id);
  if (!call) throw new Error('no such mock call');
  return call;
}

export interface CallRow {
  id: number;
  provider_call_id: string;
  conversation_id: number;
  direction: string;
  after_hours: number;
  coverage: string | null;
  state: string;
  answered_by: string | null;
  handled_by: string | null;
  end_reason: string | null;
  outcome: string | null;
  patient_id: string | null;
  dial_message_id: number | null;
  message_floor: number;
  message_ceiling: number | null;
  handoff_team: string | null;
  handoff_via: string | null;
  facts: string;
  actions: string;
  duration_s: number | null;
}

export const callRow = (db: Db, providerCallId: string): CallRow | undefined =>
  db.prepare('SELECT * FROM calls WHERE provider_call_id = ?').get(providerCallId) as CallRow | undefined;

/** A patient on file for exactly one number, English-speaking. */
export function soloPatient(db: Db, skip = 0): CrmPatientRow & { phone: string } {
  const rows = db
    .prepare(
      `SELECT * FROM crm_patients WHERE status = 'active' AND preferred_language = 'en'
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id`,
    )
    .all() as (CrmPatientRow & { phone: string })[];
  const p = rows[skip];
  if (!p) throw new Error('no such patient in the dataset');
  return p;
}

// ───────────── the scripted model (as engine.test.ts's) ─────────────

const FLAGS: Classification['flags'] = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN: OutboundFlags = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };

export interface Script {
  classify?: Partial<Classification>;
  check?: Partial<OutboundFlags>;
  /** the tool loop's rounds, in order; the last one repeats */
  loop?: ((req: ChatRequest) => ChatResponse)[];
}

export const kindOf = (req: ChatRequest): 'classify' | 'check' | 'loop' => {
  const system = req.messages[0]?.content ?? '';
  if (system.startsWith('You sort the new messages')) return 'classify';
  if (system.startsWith('You check a reply')) return 'check';
  return 'loop';
};

export function scripted(s: Script | (() => Script)): FakeChatModel {
  let round = 0;
  return fakeChatModel(async (req) => {
    const now = typeof s === 'function' ? s() : s;
    const kind = kindOf(req);
    if (kind === 'classify') {
      return { content: JSON.stringify({ scenario_key: null, confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Wants help.', ...now.classify }), tool_calls: [] };
    }
    if (kind === 'check') return { content: JSON.stringify({ ...CLEAN, ...now.check }), tool_calls: [] };
    const steps = now.loop ?? [() => say('Happy to help.')];
    const step = steps[Math.min(round, steps.length - 1)] as (req: ChatRequest) => ChatResponse;
    round += 1;
    return step(req);
  });
}

export const say = (content: string): ChatResponse => ({ content, tool_calls: [] });
let toolSeq = 0;
export const tool = (name: string, args: unknown): ChatResponse => ({
  content: null,
  tool_calls: [{ id: `tool_${(toolSeq += 1)}`, name, arguments: JSON.stringify(args) } satisfies ToolCall],
});
