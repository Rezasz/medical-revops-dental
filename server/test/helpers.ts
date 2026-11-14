// Shared test helpers (orchestrator-owned). A real temp SQLite file for anything touching the
// database; fakes only behind our own service interfaces from contracts.ts.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { buildApp, createLogger, createStubServices } from '../src/app.js';
import { noopAssistant, type AssistantTrigger } from '../src/assistant/trigger.js';
import { createChannelRegistry } from '../src/channels/registry.js';
import type { InboundResult } from '../src/conversations/types.js';
import { createConnectorRegistry } from '../src/connectors/registry.js';
import { MOCK_CONNECTOR_SEEDS } from '../src/connectors/seed.js';
import { parseSettingsKey } from '../src/integrations/crypto.js';
import { setSecret, updateIntegration } from '../src/integrations/store.js';
import { createSuiteRunner } from '../src/suites/runner.js';
import { createScheduler } from '../src/workflows/scheduler.js';
import type {
  Agent,
  AgentPins,
  ChatModel,
  ChatRequest,
  ChatResponse,
  ModelTask,
  Notifier,
  PushMessage,
  PushRecipient,
  SendResult,
  SessionUser,
  StaffRole,
  ToolDef,
  WaOwner,
  WaSender,
  WaSessions,
  WaSessionView,
} from '../src/contracts.js';
import { SESSION_COOKIE } from '../src/contracts.js';
import { getAgent, initSettings, nowIso, openDb, type Db } from '../src/db/index.js';
import type { AppDeps, Logger } from '../src/deps.js';
import { realNowMs, setClockForTests } from '../src/lib/clock.js';
import type { Env } from '../src/env.js';
import { z } from 'zod';
import type { CadenceKind, CadenceSettings } from '../src/contracts.js';
import type { AudienceDef } from '../src/workflows/types.js';

// ───────────── env, db, logger ─────────────

/** A fixed SETTINGS_KEY for tests (base64 of 32 bytes): a test value, never a production key. */
export const TEST_SETTINGS_KEY = Buffer.alloc(32, 0x5a).toString('base64');

export function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    NODE_ENV: 'test',
    PORT: 0,
    HOST: '127.0.0.1',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'correct horse battery staple',
    WA_BUSINESS_NUMBER: '+971500000002',
    SESSION_SECRET: 'test-session-secret-that-is-long-enough-0123456789',
    SETTINGS_KEY: TEST_SETTINGS_KEY,
    PUBLIC_URL: 'https://prima.example.test',
    DATA_DIR: join(tmpdir(), 'lead-desk-test-unused'),
    // Unset (FD-83): the four only seed the store at the first boot, and the test app uses fakeChatModel.
    OPENAI_API_KEY: undefined,
    DEEPINFRA_API_KEY: undefined,
    LLM_PROVIDER: undefined,
    LLM_MODEL: undefined,
    CONNECTOR_HOST_ALLOWLIST: [],
    SEED_CONNECTORS: 'none',
    MOCKS_URL: undefined,
    MOCK_DENTRIX_TOKEN: undefined,
    AI_PAUSE_HOURS: 12,
    DATA_MODE: 'fictional',
    WEB_DIST: join(tmpdir(), 'lead-desk-no-web'),
    INSTALL_PROFILE: 'none',
    CRM_SYNC_INTERVAL_MS: 300_000,
    // Off in the test app (FD-78): a test that wants the history runs it by hand.
    DEMO_HISTORY: 'off',
    DEMO_HISTORY_SEED: 20_261_110,
    ...overrides,
  };
}

/**
 * Pins the clock to `iso` (practice time and real time alike) and returns the restore, which also zeroes any
 * demo offset. Call the restore in afterEach.
 */
export function freezeClock(iso: string): () => void {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) throw new RangeError('freezeClock needs an ISO date-time');
  setClockForTests(() => at);
  return () => setClockForTests(null);
}

export interface TmpDb {
  db: Db;
  dir: string;
  file: string;
  cleanup(): void;
}

/** A fresh migrated SQLite file in a temp dir, with default settings. Call cleanup() in afterEach. */
export function tmpDb(): TmpDb {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-'));
  const file = join(dir, 'lead-desk.sqlite');
  const db = openDb(file);
  initSettings(db);
  return {
    db,
    dir,
    file,
    cleanup() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * A copy of `template`'s database, with everything it holds, in a fresh temp dir of its own: writes to the copy never
 * reach the template or another copy. For a test file that builds an expensive state once (a full sync) and gives each
 * test its own copy. Call cleanup() on the copy in afterEach; the template's is the file's to call.
 */
export function tmpDbFrom(template: TmpDb): TmpDb {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-'));
  const file = join(dir, 'lead-desk.sqlite');
  // serialize() reads the database as the connection sees it, WAL included, so the copy needs no checkpoint first.
  writeFileSync(file, template.db.serialize());
  const db = openDb(file);
  return {
    db,
    dir,
    file,
    cleanup() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Points each connector seedConnectorsFromEnv made (the roles `env` names a token for) at the mocks `env` describes:
 * its URL and its sealed auth header. A database synced against one mocks server then talks to another. A role the
 * database holds no connector for is left alone.
 */
export function repointMockConnectors(db: Db, env: Env): void {
  if (env.SEED_CONNECTORS !== 'mocks' || !env.MOCKS_URL) return;
  const key = parseSettingsKey(env.SETTINGS_KEY);
  for (const seed of MOCK_CONNECTOR_SEEDS) {
    const token = (env as Record<string, unknown>)[seed.tokenEnv];
    if (typeof token !== 'string' || token === '') continue;
    const id = db.prepare("SELECT id FROM integrations WHERE kind = 'connector' AND role = ? LIMIT 1").pluck().get(seed.role) as number | undefined;
    if (id === undefined) continue;
    updateIntegration(db, id, { config: { url: new URL(seed.path, env.MOCKS_URL).href } });
    setSecret(db, key, id, 'auth_header', `Bearer ${token}`);
  }
}

export interface CapturedLog {
  log: Logger;
  /** parsed JSON log lines */
  lines(): Record<string, unknown>[];
  /** everything logged, for "never logs X" assertions: pino's own time, pid and hostname are left out, so a digit check cannot match them */
  text(): string;
}

/** A real pino logger at trace level writing into memory, so "logs nothing" checks cover every level. */
export function captureLogger(): CapturedLog {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(String(chunk));
      cb();
    },
  });
  const log = createLogger({ NODE_ENV: 'development' }, stream);
  log.level = 'trace';
  const lines = () =>
    chunks
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  return {
    log,
    // Stripped from the raw text, not from a parsed line: a parsed object keeps only the last of two same-named keys, so
    // an app field called `time`, `pid` or `hostname` would be lost with pino's own. pino opens every line with these.
    text: () => chunks.join('').replace(/^\{"level":(\d+),"time":\d+,"pid":\d+,"hostname":"[^"\\]*",/gm, '{"level":$1,'),
    lines,
  };
}

// ───────────── seeds ─────────────

let seq = 0;

export function seedAgent(
  db: Db,
  a: Partial<Omit<Agent, 'id' | 'pin_void' | 'pin_locked_until'>> & { pin_hash?: string | null; role?: StaffRole; title?: string | null } = {},
): Agent {
  seq += 1;
  const res = db
    .prepare(
      `INSERT INTO agents (first_name, last_name, email, whatsapp, pin_hash, active, created_at, demo, role, title)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      a.first_name ?? `Agent${seq}`,
      a.last_name ?? 'Test',
      a.email ?? `agent${seq}@example.test`,
      a.whatsapp ?? `+97150${String(1_000_000 + seq).slice(-7)}`,
      a.pin_hash ?? null,
      a.active === false ? 0 : 1,
      a.created_at ?? nowIso(),
      a.demo ? 1 : 0,
      a.role ?? 'staff',
      a.title ?? null,
    );
  return getAgent(db, Number(res.lastInsertRowid))!;
}

// ───────────── fakes behind our interfaces ─────────────

function view(owner: WaOwner, status: WaSessionView['status'] = 'unlinked', linked: string | null = null): WaSessionView {
  return { owner, status, qr_data_url: status === 'waiting_qr' ? 'data:image/png;base64,QR' : null, linked_number: linked };
}

export interface FakeWaSessions extends WaSessions {
  views: Map<WaOwner, WaSessionView>;
  calls: { op: 'link' | 'unlink'; owner: WaOwner }[];
}

export function fakeWaSessions(): FakeWaSessions {
  const views = new Map<WaOwner, WaSessionView>();
  const calls: FakeWaSessions['calls'] = [];
  return {
    views,
    calls,
    async link(owner) {
      calls.push({ op: 'link', owner });
      const v = view(owner, 'waiting_qr');
      views.set(owner, v);
      return v;
    },
    qr: (owner) => views.get(owner)?.qr_data_url ?? null,
    status: (owner) => views.get(owner) ?? view(owner),
    async unlink(owner) {
      calls.push({ op: 'unlink', owner });
      const v = view(owner);
      views.set(owner, v);
      return v;
    },
    restoreAll: async () => {},
    stopAll: async () => {},
  };
}

export interface FakeSend {
  to: string;
  text: string;
}

export interface FakeWaSender extends WaSender {
  sent: FakeSend[];
  linked: boolean;
}

/** Records sends; nothing is stored, as with the real sender. */
export function fakeWaSender(): FakeWaSender {
  let n = 0;
  const sender: FakeWaSender = {
    sent: [],
    linked: true,
    status: () => (sender.linked ? view('business', 'linked', '+971500000002') : view('business')),
    async sendToNumber(phone, text): Promise<SendResult> {
      if (!sender.linked) return { ok: false, error: 'not_linked' };
      n += 1;
      sender.sent.push({ to: phone, text });
      return { ok: true, wa_message_id: `FAKE-OUT-${n}` };
    },
  };
  return sender;
}

export interface FakeChatModel extends ChatModel {
  requests: ChatRequest[];
  /** audio each transcribe call received; tests replace transcribe to answer */
  heard: { audio: Buffer; mime: string }[];
  /** what ready(task) answers (FD-83): true, or false for a test of the "no model key" state; a function per task */
  keyed: boolean | ((task: ModelTask) => boolean);
  /** each task ready() was asked about, in order */
  asked: ModelTask[];
}

/** reply(req, index) decides each response; default: plain "ok". Ready for every task unless `o.keyed` says not. */
export function fakeChatModel(
  reply: (req: ChatRequest, index: number) => ChatResponse | Promise<ChatResponse> = () => ({ content: 'ok', tool_calls: [] }),
  o: { keyed?: FakeChatModel['keyed'] } = {},
): FakeChatModel {
  const requests: ChatRequest[] = [];
  const heard: FakeChatModel['heard'] = [];
  const model: FakeChatModel = {
    requests,
    async complete(req) {
      requests.push(req);
      return reply(req, requests.length - 1);
    },
    check: async () => ({ ok: true, latency_ms: 1 }),
    heard,
    async transcribe(audio, mime) {
      heard.push({ audio, mime });
      throw new Error('no transcript in this test');
    },
    keyed: o.keyed ?? true,
    asked: [],
    ready(task) {
      model.asked.push(task);
      return typeof model.keyed === 'function' ? model.keyed(task) : model.keyed;
    },
  };
  return model;
}

export interface FakePins extends AgentPins {
  issued: number[];
}

export function fakePins(): FakePins {
  const issued: number[] = [];
  return {
    issued,
    async issuePin(agentId) {
      issued.push(agentId);
      return { ok: true };
    },
  };
}

export interface FakeNotifier extends Notifier {
  sent: { to: PushRecipient; msg: PushMessage }[];
}

/** Records every notification at call time, so a fire-and-forget notify is visible straight away. */
export function fakeNotifier(): FakeNotifier {
  const sent: FakeNotifier['sent'] = [];
  return {
    sent,
    notify(to, msg) {
      sent.push({ to, msg });
      return Promise.resolve(1);
    },
  };
}

export interface FakeAssistantTrigger extends AssistantTrigger {
  /** every inbound result the last inbound handler handed on */
  heard: InboundResult[];
}

/** Records what the inbound chain hands the trigger and runs no turn; trigger tests build the real one. */
export function fakeAssistantTrigger(): FakeAssistantTrigger {
  const heard: InboundResult[] = [];
  return { heard, onInbound: (result) => void heard.push(result), stop: () => {}, idle: async () => {} };
}

export interface TestDeps extends AppDeps {
  waSessions: FakeWaSessions;
  waSender: FakeWaSender;
  chatModel: FakeChatModel;
  assistantTrigger: FakeAssistantTrigger;
  pins: FakePins;
  notifier: FakeNotifier;
}

/**
 * AppDeps over a real temp db with every service faked. Override any service with your own
 * (e.g. the real one under test); the returned type still names the fakes, so cast overridden ones.
 */
export function makeDeps(overrides: Partial<AppDeps> = {}, db: TmpDb = tmpDb()): { deps: TestDeps; tmp: TmpDb } {
  const env = overrides.env ?? testEnv();
  const log = overrides.log ?? createLogger({ NODE_ENV: 'test' });
  const base: TestDeps = {
    env,
    db: db.db,
    log,
    waSessions: fakeWaSessions(),
    waSender: fakeWaSender(),
    chatModel: fakeChatModel(),
    // The real registry over the test's own database (and env: an allowlist set there applies): it holds no
    // connector until a test creates one, and builds nothing until asked for a role.
    connectors: overrides.connectors ?? createConnectorRegistry({ db: db.db, env, settingsKey: parseSettingsKey(env.SETTINGS_KEY), log }),
    // Replaced below by the real registry over these deps, so it reads the WhatsApp services a test sets on them.
    channels: { forChannel: () => null, reload: () => {}, webhookSecret: () => null },
    assistant: noopAssistant,
    assistantTrigger: fakeAssistantTrigger(),
    pins: fakePins(),
    notifier: fakeNotifier(),
    // Replaced below by the real runner over these deps.
    suiteRunner: createStubServices().suiteRunner,
    // Replaced below by the real scheduler over these deps.
    scheduler: createStubServices().scheduler,
    jobs: createStubServices().jobs,
    maintenance: false,
  };
  const deps = { ...base, ...overrides } as TestDeps;
  // The real registry too: no channel until a test creates one.
  deps.channels = overrides.channels ?? createChannelRegistry(deps);
  // The real suite runner (FD-42): building it starts nothing.
  deps.suiteRunner = overrides.suiteRunner ?? createSuiteRunner(deps);
  // The real workflow scheduler (FD-44): created, never started; a test ticks it.
  deps.scheduler = overrides.scheduler ?? createScheduler(deps);
  return { deps, tmp: db };
}

export interface TestApp {
  app: FastifyInstance;
  deps: TestDeps;
  db: Db;
  cleanup(): Promise<void>;
}

/** The real buildApp over makeDeps(), on `db` when given (e.g. tmpDbFrom). Use app.inject(); call cleanup() in afterEach. */
export async function buildTestApp(overrides: Partial<AppDeps> = {}, db?: TmpDb): Promise<TestApp> {
  const { deps, tmp } = makeDeps(overrides, db);
  const app = await buildApp(deps);
  await app.ready();
  return {
    app,
    deps,
    db: tmp.db,
    async cleanup() {
      await app.close();
      await deps.connectors.close();
      tmp.cleanup();
    },
  };
}

/** The session shapes from before FD-6, still accepted by authCookie: `admin` is the owner, `agent` a staff member. */
export type LegacySessionUser = { role: 'admin' } | { role: 'agent'; agent_id: number };

/**
 * Creates a session row and returns a Cookie header value for app.inject({ headers: { cookie } }).
 * A staff session stores only the member's id: the role the request gets is whatever agents.role says, so seed the
 * member with the role you want (seedAgent({ role: 'admin' })). A `role` that differs from the row throws, since the
 * test would otherwise run as the row's role; the legacy `agent` shape names no role and takes the row's.
 */
export function authCookie(app: FastifyInstance, db: Db, user: SessionUser | LegacySessionUser, ttlMs = 3_600_000): string {
  if ('kind' in user && user.kind === 'staff') {
    const rowRole = db.prepare('SELECT role FROM agents WHERE id = ?').pluck().get(user.staff_id) as string | undefined;
    if (rowRole === undefined) throw new Error(`authCookie: no member ${user.staff_id}`);
    if (rowRole !== user.role) throw new Error(`authCookie: role ${user.role} differs from member ${user.staff_id}'s ${rowRole}`);
  }
  const id = randomBytes(32).toString('base64url');
  const staffId = 'kind' in user ? (user.kind === 'staff' ? user.staff_id : null) : user.role === 'agent' ? user.agent_id : null;
  db.prepare('INSERT INTO sessions (id, role, agent_id, expires_at) VALUES (?, ?, ?, ?)').run(
    id,
    staffId === null ? 'admin' : 'agent',
    staffId,
    new Date(realNowMs() + ttlMs).toISOString(), // real time, as production writes sessions
  );
  return `${SESSION_COOKIE}=${app.signCookie(id)}`;
}

// ───────────── workflows (FD-44) ─────────────

/** An invented patient in the CRM mirror: numbers +1 602 55501xx, emails @example.com. */
export function addCrmPatient(
  db: Db,
  p: {
    id: string;
    first_name?: string;
    phone?: string | null;
    email?: string | null;
    preferred_channel?: 'sms' | 'email' | 'phone' | 'whatsapp';
    preferred_language?: 'en' | 'es' | 'fa';
    contact_sms?: boolean;
    contact_email?: boolean;
    status?: 'active' | 'inactive';
    recall_due?: string | null;
  },
): void {
  const at = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO crm_patients (id, first_name, last_name, date_of_birth, phone, email, household_id, preferred_channel, preferred_language,
       contact_sms, contact_email, contact_phone, insurance_carrier, insurance_plan_type, insurance_member_last4, recall_type, recall_due,
       last_visit, medical_alert, status, pms_created_at, pms_updated_at, open_treatment_count, open_treatment_cents, search, synced_at)
     VALUES (?, ?, 'Testperson', '1980-01-01', ?, ?, NULL, ?, ?, ?, ?, 1, NULL, NULL, NULL, 'prophy', ?, NULL, 0, ?, ?, ?, 0, 0, '', ?)`,
  ).run(
    p.id,
    p.first_name ?? 'Quill',
    p.phone === undefined ? null : p.phone,
    p.email === undefined ? null : p.email,
    p.preferred_channel ?? 'sms',
    p.preferred_language ?? 'en',
    p.contact_sms === false ? 0 : 1,
    p.contact_email === false ? 0 : 1,
    p.recall_due ?? null,
    p.status ?? 'active',
    at,
    at,
    at,
  );
}

/** What a test audience's hooks answer: subjects that stop matching, and goals met by subject. */
export interface TestAudienceState {
  notMatching: Set<string>;
  goals: Map<string, { ref: string; at: string }>;
}

/**
 * A test audience over the CRM mirror: every patient with a recall_due is a member, anchored on it (a date, or 16:00Z
 * that day for an instant anchor), with audience_ref `due:<date>`. Tests pass it through the engine's audiences
 * parameter, never by pushing into AUDIENCES.
 */
export function testAudience(
  o: Partial<Omit<AudienceDef, 'members' | 'stillMatches' | 'goalMet' | 'parse'>> & { state?: TestAudienceState } = {},
): AudienceDef & { state: TestAudienceState } {
  const state = o.state ?? { notMatching: new Set<string>(), goals: new Map() };
  const params = z.strictObject({ days: z.number().int().min(1).max(60).default(30) });
  const anchor = o.anchor ?? 'date';
  const { state: _s, ...rest } = o;
  return {
    key: 'test_recall',
    kind: 'recall' as CadenceKind,
    label: 'Test recall',
    description: 'Patients with a recall date.',
    subject: 'patient',
    goal: 'booked',
    reply_scenario: null,
    params: [{ name: 'days', label: 'Days', type: 'int', min: 1, max: 60, unit: 'days', default: 30 }],
    ...rest,
    anchor,
    state,
    parse: (raw) => params.parse(raw),
    members: (db) =>
      (db.prepare('SELECT id, first_name, preferred_language, recall_due FROM crm_patients WHERE recall_due IS NOT NULL ORDER BY id').all() as {
        id: string;
        first_name: string;
        preferred_language: string;
        recall_due: string;
      }[]).map((r) => ({
        subject_id: r.id,
        patient_id: r.id,
        conversation_id: null,
        audience_ref: `due:${r.recall_due}`,
        anchor: anchor === 'date' ? r.recall_due : `${r.recall_due}T16:00:00.000Z`,
        rank: 0,
        first_name: r.first_name,
        language: r.preferred_language,
      })),
    stillMatches: (_db, _params, run) => !state.notMatching.has(run.subject_id),
    goalMet: (_db, run) => state.goals.get(run.subject_id) ?? null,
  };
}

/** A cadence's settings over the test audience: one bland SMS step on the due day, unless overridden. */
export function testCadence(over: Partial<CadenceSettings> = {}): CadenceSettings {
  return {
    audience: { key: 'test_recall', params: { days: 30 } },
    steps: [
      {
        id: 's1',
        timing: { day: 0 },
        kind: 'message',
        channel: 'sms',
        template: 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.',
      },
    ],
    exit_on: ['booked', 'replied'],
    on_exhausted: null,
    daily_cap: 20,
    ...over,
  };
}
