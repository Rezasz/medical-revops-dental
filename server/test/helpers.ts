// Shared test helpers (orchestrator-owned). A real temp SQLite file for anything touching the
// database; fakes only behind our own service interfaces from contracts.ts.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { buildApp, createLogger } from '../src/app.js';
import type {
  Actor,
  Agent,
  AgentChatObserver,
  AgentPins,
  AiEngine,
  AssignResult,
  BitrixClient,
  Category,
  ChatModel,
  ChatRequest,
  ChatResponse,
  Handover,
  HandoverResult,
  Lead,
  LeadSource,
  LeadStatus,
  Notifier,
  Playbook,
  PropertyTools,
  PushMessage,
  SendResult,
  SessionUser,
  ToolDef,
  WaInbound,
  WaOwner,
  WaSender,
  WaSessions,
  WaSessionView,
} from '../src/contracts.js';
import { BUILT_IN_CATEGORIES, SESSION_COOKIE } from '../src/contracts.js';
import {
  getAgent,
  getLead,
  initSettings,
  insertLead,
  insertMessage,
  nowIso,
  openDb,
  type Db,
} from '../src/db/index.js';
import type { AppDeps, Logger, Portals } from '../src/deps.js';
import type { Env } from '../src/env.js';

// ───────────── env, db, logger ─────────────

export function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    NODE_ENV: 'test',
    PORT: 0,
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'correct horse battery staple',
    ADMIN_MOBILE: '+971500000001',
    WA_BUSINESS_NUMBER: '+971500000002',
    SESSION_SECRET: 'test-session-secret-that-is-long-enough-0123456789',
    PUBLIC_URL: 'https://prima.example.test',
    DATA_DIR: join(tmpdir(), 'lead-desk-test-unused'),
    OPENAI_API_KEY: 'sk-test',
    DEEPINFRA_API_KEY: 'di-test',
    LLM_PROVIDER: 'openai',
    LLM_MODEL: 'gpt-test',
    MCP_SERVERS: [],
    MCP_TOOLS: undefined,
    BITRIX_WEBHOOK_URL: 'https://bitrix.example.test/rest/1/abc/',
    BITRIX_QUALIFIED_STATUS_ID: 'QUALIFIED',
    BAYUT_WEBHOOK_SECRET: 'bayut-secret',
    PF_WEBHOOK_SECRET: 'pf-secret',
    AI_PAUSE_HOURS: 12,
    WEB_DIST: join(tmpdir(), 'lead-desk-no-web'),
    ...overrides,
  };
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
  initSettings(db, { llm_provider: 'openai', llm_model: 'gpt-test' });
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

export interface CapturedLog {
  log: Logger;
  /** parsed JSON log lines */
  lines(): Record<string, unknown>[];
  /** everything logged, raw, for "never logs X" assertions */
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
  return {
    log,
    text: () => chunks.join(''),
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

// ───────────── seeds ─────────────

let seq = 0;

export function seedAgent(
  db: Db,
  a: Partial<Omit<Agent, 'id' | 'pin_void' | 'pin_locked_until'>> & { pin_hash?: string | null } = {},
): Agent {
  seq += 1;
  const res = db
    .prepare(
      `INSERT INTO agents (first_name, last_name, email, whatsapp, pin_hash, categories, bitrix_user_id,
         bayut_agent_ref, pf_agent_ref, active, last_assigned_at, created_at, demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      a.first_name ?? `Agent${seq}`,
      a.last_name ?? 'Test',
      a.email ?? `agent${seq}@example.test`,
      a.whatsapp ?? `+97150${String(1_000_000 + seq).slice(-7)}`,
      a.pin_hash ?? null,
      JSON.stringify(a.categories ?? ['offplan', 'secondary', 'rental']),
      a.bitrix_user_id ?? null,
      a.bayut_agent_ref ?? null,
      a.pf_agent_ref ?? null,
      a.active === false ? 0 : 1,
      a.last_assigned_at ?? null,
      a.created_at ?? nowIso(),
      a.demo ? 1 : 0,
    );
  return getAgent(db, Number(res.lastInsertRowid))!;
}

export function seedLead(
  db: Db,
  l: Partial<Omit<Lead, 'id' | 'collected'>> & { collected?: Record<string, string>; source?: LeadSource; status?: LeadStatus } = {},
): Lead {
  seq += 1;
  const phone = l.phone ?? `+97155${String(1_000_000 + seq).slice(-7)}`;
  const lead = insertLead(db, {
    source: l.source ?? 'whatsapp',
    external_id: l.external_id ?? `${phone}:${seq}`,
    phone,
    name: l.name ?? `Lead ${seq}`,
    email: l.email ?? null,
    category: l.category ?? null,
    status: l.status ?? 'new',
    listing_ref: l.listing_ref ?? null,
    portal_agent_ref: l.portal_agent_ref ?? null,
    demo: l.demo,
    created_at: l.created_at,
  })!;
  // Direct column writes are fine in seeds; production code uses changeLeadStatus.
  db.prepare(
    `UPDATE leads SET agent_id = ?, collected = ?, summary = ?, attention_reason = ?, ai_paused_until = ?,
       bitrix_lead_id = ?, bitrix_sync_error = ?, opening_sent_at = ? WHERE id = ?`,
  ).run(
    l.agent_id ?? null,
    JSON.stringify(l.collected ?? {}),
    l.summary ?? null,
    l.attention_reason ?? null,
    l.ai_paused_until ?? null,
    l.bitrix_lead_id ?? null,
    l.bitrix_sync_error ?? null,
    l.opening_sent_at ?? null,
    lead.id,
  );
  return getLead(db, lead.id)!;
}

const nextOrder = (db: Db) => (db.prepare('SELECT COALESCE(MAX(sort_order), 3) + 1 FROM playbooks').pluck().get() as number);

const BUILT_IN_LABELS: Record<string, string> = { offplan: 'Off-plan', secondary: 'Secondary', rental: 'Rental' };

export function seedPlaybook(db: Db, category: Category, p: Partial<Omit<Playbook, 'category'>> = {}): void {
  db.prepare(
    `INSERT INTO playbooks (label, when_to_use, active, built_in, sort_order, category, system_prompt, fields, opening_message,
       handover_message_to_lead, agent_message_template, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (category) DO UPDATE SET label = excluded.label, when_to_use = excluded.when_to_use, active = excluded.active,
       system_prompt = excluded.system_prompt, fields = excluded.fields,
       opening_message = excluded.opening_message, handover_message_to_lead = excluded.handover_message_to_lead,
       agent_message_template = excluded.agent_message_template, updated_at = excluded.updated_at`,
  ).run(
    p.label ?? (BUILT_IN_LABELS[category] ?? category),
    p.when_to_use ?? `Leads who want ${category}.`,
    p.active === false ? 0 : 1,
    (BUILT_IN_CATEGORIES as readonly string[]).includes(category) ? 1 : 0,
    // built-ins first in their usual order, then added types in the order they were seeded
    p.sort_order ?? ((BUILT_IN_CATEGORIES as readonly string[]).indexOf(category) + 1 || nextOrder(db)),
    category,
    p.system_prompt ?? `You help ${category} leads.`,
    JSON.stringify(
      p.fields ?? [
        { key: 'area', label: 'Area', required: true },
        { key: 'budget', label: 'Budget (AED)', required: true },
        { key: 'name', label: 'Name', required: true },
        { key: 'timeline', label: 'Timeline', required: false },
      ],
    ),
    p.opening_message ?? 'Hi {lead_name}, thanks for your enquiry about {listing_ref}.',
    p.handover_message_to_lead ?? '{agent_first_name} from Prima will contact you shortly.',
    p.agent_message_template ??
      'New {category} lead: {lead_name} {lead_phone}\n{summary}\nListing: {listing_ref} ({source})\n{wa_link}\n{app_link}',
    p.updated_at ?? nowIso(),
  );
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
  lead_id: number | null;
  author: 'ai' | 'admin' | 'system' | null;
}

export interface FakeWaSender extends WaSender {
  sent: FakeSend[];
  linked: boolean;
  notOnWhatsApp: Set<string>;
}

/** Records sends; sendToLead also stores the message like the real sender does. */
export function fakeWaSender(db: Db): FakeWaSender {
  let n = 0;
  const sender: FakeWaSender = {
    sent: [],
    linked: true,
    notOnWhatsApp: new Set(),
    status: () => (sender.linked ? view('business', 'linked', '+971500000002') : view('business')),
    isOnWhatsApp: async (phone) => !sender.notOnWhatsApp.has(phone),
    async sendToLead(leadId, text, author): Promise<SendResult> {
      if (!sender.linked) return { ok: false, error: 'not_linked' };
      const lead = getLead(db, leadId);
      if (!lead) return { ok: false, error: 'send_failed' };
      if (sender.notOnWhatsApp.has(lead.phone)) return { ok: false, error: 'not_on_whatsapp' };
      n += 1;
      const id = `FAKE-OUT-${n}`;
      sender.sent.push({ to: lead.phone, text, lead_id: leadId, author });
      insertMessage(db, { lead_id: leadId, direction: 'out', author, text, wa_message_id: id });
      return { ok: true, wa_message_id: id };
    },
    async sendToNumber(phone, text): Promise<SendResult> {
      if (!sender.linked) return { ok: false, error: 'not_linked' };
      n += 1;
      sender.sent.push({ to: phone, text, lead_id: null, author: null });
      return { ok: true, wa_message_id: `FAKE-OUT-${n}` };
    },
  };
  return sender;
}

export interface FakeChatModel extends ChatModel {
  requests: ChatRequest[];
  /** audio each transcribe call received; tests replace transcribe to answer */
  heard: { audio: Buffer; mime: string }[];
}

/** reply(req, index) decides each response; default: plain "ok". */
export function fakeChatModel(
  reply: (req: ChatRequest, index: number) => ChatResponse | Promise<ChatResponse> = () => ({ content: 'ok', tool_calls: [] }),
): FakeChatModel {
  const requests: ChatRequest[] = [];
  const heard: FakeChatModel['heard'] = [];
  return {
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
  };
}

export interface FakeTools extends PropertyTools {
  calls: { name: string; args: unknown }[];
}

export function fakeTools(handlers: Record<string, { def?: Partial<ToolDef>; run: (args: unknown) => string | Promise<string> }> = {}): FakeTools {
  const calls: FakeTools['calls'] = [];
  return {
    calls,
    start: async () => {},
    stop: async () => {},
    list: () =>
      Object.entries(handlers).map(([name, h]) => ({
        name,
        description: h.def?.description ?? name,
        parameters: h.def?.parameters ?? { type: 'object', properties: {} },
      })),
    async call(name, args) {
      calls.push({ name, args });
      const h = handlers[name];
      if (!h) throw new Error(`unknown tool ${name}`);
      return (await h.run(args)).slice(0, 8000);
    },
    /** The handler's text, parsed: handlers return what callJson would (a list already out of {result}). */
    async callJson(name, args) {
      calls.push({ name, args });
      const h = handlers[name];
      if (!h) throw new Error(`unknown tool ${name}`);
      return JSON.parse(await h.run(args)) as unknown;
    },
    status: () => [{ name: 'fake', connected: true, tool_count: Object.keys(handlers).length, error: null }],
  };
}

export interface FakeBitrix extends BitrixClient {
  calls: { op: string; args: unknown[] }[];
}

export function fakeBitrix(): FakeBitrix {
  const calls: FakeBitrix['calls'] = [];
  return {
    calls,
    async call(method, params) {
      calls.push({ op: 'call', args: [method, params] });
      return undefined as never;
    },
    async ensureLead(leadId, firstMessage) {
      calls.push({ op: 'ensureLead', args: [leadId, firstMessage] });
    },
    async onQualified(leadId) {
      calls.push({ op: 'onQualified', args: [leadId] });
    },
    async addComment(leadId, text) {
      calls.push({ op: 'addComment', args: [leadId, text] });
    },
    test: async () => ({ ok: true }),
  };
}

export interface FakeAi extends AiEngine {
  calls: number[];
}

export function fakeAi(onTurn?: (leadId: number) => Promise<void> | void): FakeAi {
  const calls: number[] = [];
  return {
    calls,
    async onLeadMessages(leadId) {
      calls.push(leadId);
      await onTurn?.(leadId);
    },
    testChat: async () => ({ transcript: [], tool_calls: [], collected: {}, qualified: false, error: null }),
  };
}

export interface FakeHandover extends Handover {
  qualified: number[];
  assigned: { leadId: number; agentId: number; actor: Actor }[];
}

export function fakeHandover(result: HandoverResult = { outcome: 'needs_agent' }, assignResult: AssignResult = { ok: true }): FakeHandover {
  const h: FakeHandover = {
    qualified: [],
    assigned: [],
    async onQualified(leadId) {
      h.qualified.push(leadId);
      return result;
    },
    async assign(leadId, agentId, actor) {
      h.assigned.push({ leadId, agentId, actor });
      return assignResult;
    },
  };
  return h;
}

export interface FakeObserver extends AgentChatObserver {
  seen: { agentId: number; msg: WaInbound }[];
}

export function fakeAgentObserver(): FakeObserver {
  const seen: FakeObserver['seen'] = [];
  return {
    seen,
    async onAgentMessage(agentId, msg) {
      seen.push({ agentId, msg });
    },
  };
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

export interface FakePortals extends Portals {
  resumed: number;
  received: { source: string; payload: unknown }[];
}

export function fakePortals(): FakePortals {
  const p: FakePortals = {
    resumed: 0,
    received: [],
    async receive(source, payload) {
      p.received.push({ source, payload });
      return { status: 202, lead_id: null };
    },
    async resumePending() {
      p.resumed += 1;
    },
  };
  return p;
}

export interface FakeNotifier extends Notifier {
  sent: { to: SessionUser; msg: PushMessage }[];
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

export interface TestDeps extends AppDeps {
  waSessions: FakeWaSessions;
  waSender: FakeWaSender;
  agentObserver: FakeObserver;
  chatModel: FakeChatModel;
  tools: FakeTools;
  bitrix: FakeBitrix;
  ai: FakeAi;
  handover: FakeHandover;
  pins: FakePins;
  portals: FakePortals;
  notifier: FakeNotifier;
}

/**
 * AppDeps over a real temp db with every service faked. Override any service with your own
 * (e.g. the real one under test); the returned type still names the fakes, so cast overridden ones.
 */
export function makeDeps(overrides: Partial<AppDeps> = {}, db: TmpDb = tmpDb()): { deps: TestDeps; tmp: TmpDb } {
  const base: TestDeps = {
    env: testEnv(),
    db: db.db,
    log: createLogger({ NODE_ENV: 'test' }),
    waSessions: fakeWaSessions(),
    waSender: fakeWaSender(db.db),
    agentObserver: fakeAgentObserver(),
    chatModel: fakeChatModel(),
    tools: fakeTools(),
    bitrix: fakeBitrix(),
    ai: fakeAi(),
    handover: fakeHandover(),
    pins: fakePins(),
    portals: fakePortals(),
    notifier: fakeNotifier(),
  };
  return { deps: { ...base, ...overrides } as TestDeps, tmp: db };
}

export interface TestApp {
  app: FastifyInstance;
  deps: TestDeps;
  db: Db;
  cleanup(): Promise<void>;
}

/** The real buildApp over makeDeps(). Use app.inject(); call cleanup() in afterEach. */
export async function buildTestApp(overrides: Partial<AppDeps> = {}): Promise<TestApp> {
  const { deps, tmp } = makeDeps(overrides);
  const app = await buildApp(deps);
  await app.ready();
  return {
    app,
    deps,
    db: tmp.db,
    async cleanup() {
      await app.close();
      tmp.cleanup();
    },
  };
}

/** Creates a session row and returns a Cookie header value for app.inject({ headers: { cookie } }). */
export function authCookie(app: FastifyInstance, db: Db, user: SessionUser, ttlMs = 3_600_000): string {
  const id = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (id, role, agent_id, expires_at) VALUES (?, ?, ?, ?)').run(
    id,
    user.role,
    user.role === 'agent' ? user.agent_id : null,
    new Date(Date.now() + ttlMs).toISOString(),
  );
  return `${SESSION_COOKIE}=${app.signCookie(id)}`;
}
