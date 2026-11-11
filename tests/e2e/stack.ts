// Demo 1's stack (plan FD-36): the mocks (FD-7's harness, with the Dentrix, messaging and simulator modules) and the app,
// in this test process. The app is composed as server/src/main.ts composes it (L13-36): the same exported functions in
// the same order, each call below naming the main.ts line it mirrors, over an env that parseEnv reads from the variables
// docs/demo-1.md gives a person (appEnvFor, mocksEnvFor). Stopping mirrors main.ts's shutdown (L41-45).
//
// The test-only differences from main.ts, and nothing else:
// 1. deps.chatModel is the scripted model (script.ts), kept by wireServices with keep: ['chatModel'];
// 2. the assistant trigger runs with debounceMs 0: the one wireServices made is stopped, and
//    deps.assistantTrigger = createAssistantTrigger(deps, { debounceMs: 0 });
// 3. the app listens on 127.0.0.1 on a free port (main.ts: 0.0.0.0 and PORT). The port is taken first with a throwaway
//    listener, because the mocks need the app's webhook URL before the app listens;
// 4. the clock is frozen (setClockForTests) before the mocks seed their practice, and demo time moves it on through the
//    mocks' POST /admin/clock, which shares the clock module with the app: by PATIENT_GAP_MS before each patient
//    message (the gate takes a message as a reply only when the patient wrote after the last answer), and where a case
//    says so;
// 5. the logger is createLogger's own, writing to a captured stream (its second argument) instead of stdout, so a case
//    can check the app's log lines.
//
// Waiting is on the app and the mocks, never on a sleep: FD-13's delivery (the mock outbox has nothing pending), the
// inbound handlers (inboundIdle) and the assistant trigger (idle()).

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { buildApp, createLogger, createStubServices } from '../../server/src/app.js';
import { createAssistantTrigger } from '../../server/src/assistant/trigger.js';
import { seedChannelsFromEnv } from '../../server/src/channels/seed.js';
import { inboundIdle } from '../../server/src/channels/inbound.js';
import { seedConnectorsFromEnv } from '../../server/src/connectors/seed.js';
import type { ChatModel, MeResponse, StaffMember, TemporaryPasswordResponse, TodayResponse } from '../../server/src/contracts.js';
import { runFullSync } from '../../server/src/crm/sync.js';
import { initSettings, openDb } from '../../server/src/db/index.js';
import type { AppDeps } from '../../server/src/deps.js';
import { parseEnv, type Env } from '../../server/src/env.js';
import { parseSettingsKey } from '../../server/src/integrations/crypto.js';
import { setClockForTests } from '../../server/src/lib/clock.js';
import { dentrixModule } from '../../server/src/mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../../server/src/mocks/harness.js';
import { listOutbox, messagingModule, type MockMessage, type OutboxEntry } from '../../server/src/mocks/messaging/module.js';
import type { BookDay } from '../../server/src/mocks/sim/book.js';
import { simModule } from '../../server/src/mocks/sim/routes.js';
import { loadDemoOffset } from '../../server/src/practice/demoTime.js';
import { seedInstallProfile } from '../../server/src/seed/atlantic.js';
import { startBackgroundJobs, stopForShutdown, wireServices } from '../../server/src/services.js';

/** Tuesday 2026-11-10 at 09:00 in Phoenix (UTC−7 all year): inside the practice's opening hours. */
export const DEMO_START = '2026-11-10T09:00:00-07:00';
/** The demo time between the practice's last answer and the patient's next message, as a person types. */
export const PATIENT_GAP_MS = 30_000;
/** How long a wait for the app and the mocks may take before the case fails, naming what it waited for. */
const WAIT_LIMIT_MS = 10_000;
const POLL_MS = 10;

const secret = (): string => randomBytes(24).toString('hex'); // 48 characters, as openssl rand -hex 24

/** The values the mocks' side takes from the runbook (the harness generates its admin token and module tokens). */
export interface SharedSecrets {
  MOCK_SMS_API_KEY: string;
  MOCK_SMS_WEBHOOK_SECRET: string;
  MOCK_EMAIL_API_KEY: string;
  MOCK_EMAIL_WEBHOOK_SECRET: string;
  MOCKS_SIMULATOR_TOKEN: string;
}

export function newSecrets(): SharedSecrets {
  return {
    MOCK_SMS_API_KEY: secret(),
    MOCK_SMS_WEBHOOK_SECRET: secret(),
    MOCK_EMAIL_API_KEY: secret(),
    MOCK_EMAIL_WEBHOOK_SECRET: secret(),
    MOCKS_SIMULATOR_TOKEN: secret(),
  };
}

/** The mocks process's variables as the stack sets them; the harness adds MOCKS_DATA_DIR, MOCKS_ADMIN_TOKEN and the module tokens. */
export function mocksEnvFor(o: { appPort: number; secrets: SharedSecrets }): Record<string, string> {
  return {
    MOCKS_TIME_ZONE: 'America/Phoenix',
    MOCKS_APP_WEBHOOK_BASE: `http://127.0.0.1:${o.appPort}/webhooks`,
    ...o.secrets,
  };
}

/** The mocks' variables the harness makes itself (a temp folder, generated tokens, its default seed), which the stack hands on. */
export const HARNESS_VARIABLES = ['MOCKS_DATA_DIR', 'MOCKS_ADMIN_TOKEN', 'MOCKS_SEED', 'MOCK_DENTRIX_TOKEN'] as const;

/** The app's variables as the stack sets them, each one a line of the runbook's env block. */
export function appEnvFor(o: { appPort: number; dataDir: string; mocksUrl: string; dentrixToken: string; secrets: SharedSecrets; ownerPassword: string }): Record<string, string> {
  return {
    NODE_ENV: 'development',
    PORT: String(o.appPort),
    ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD: o.ownerPassword,
    // An invented number in the fictional range: Demo 1 links no WhatsApp.
    WA_BUSINESS_NUMBER: '+16025550190',
    SESSION_SECRET: secret(),
    SETTINGS_KEY: randomBytes(32).toString('base64'),
    PUBLIC_URL: `http://127.0.0.1:${o.appPort}`,
    DATA_DIR: o.dataDir,
    // The provider is never called: the scripted model replaces it. A person pastes the real key here.
    DEEPINFRA_API_KEY: 'scripted-model-no-provider',
    LLM_PROVIDER: 'deepinfra',
    LLM_MODEL: 'google/gemini-3.1-flash-lite',
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: o.mocksUrl,
    MOCK_DENTRIX_TOKEN: o.dentrixToken,
    MOCK_SMS_API_KEY: o.secrets.MOCK_SMS_API_KEY,
    MOCK_SMS_WEBHOOK_SECRET: o.secrets.MOCK_SMS_WEBHOOK_SECRET,
    MOCK_EMAIL_API_KEY: o.secrets.MOCK_EMAIL_API_KEY,
    MOCK_EMAIL_WEBHOOK_SECRET: o.secrets.MOCK_EMAIL_WEBHOOK_SECRET,
    INSTALL_PROFILE: 'atlantic',
  };
}

/** A free loopback port, from a listener that is closed again at once. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export interface CapturedLines {
  /** everything the app logged, raw */
  text(): string;
}

function captureStream(): { stream: Writable; lines: CapturedLines } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(String(chunk));
      cb();
    },
  });
  return { stream, lines: { text: () => chunks.join('') } };
}

export interface HttpAnswer<T> {
  status: number;
  body: T;
  cookie: string | null;
}

export interface Stack {
  /** the app's base URL */
  url: string;
  mocks: RunningMocks;
  deps: AppDeps;
  env: Env;
  log: CapturedLines;
  /** the variables the stack set, by process */
  vars: { app: Record<string, string>; mocks: Record<string, string> };
  /** one request to the app; `cookie` is a session cookie */
  api<T>(method: string, path: string, o?: { cookie?: string; body?: unknown }): Promise<HttpAnswer<T>>;
  /** one request to the simulator's JSON API, with its token */
  sim<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** the owner's session (ADMIN_USERNAME and ADMIN_PASSWORD) */
  ownerCookie(): Promise<string>;
  /** a staff member's session: the owner issues a temporary password, the member signs in and replaces it (FD-90) */
  staffCookie(staffId: number): Promise<string>;
  today(cookie: string): Promise<TodayResponse>;
  book(date?: string): Promise<BookDay>;
  /** the simulator's SMS thread with a number, oldest first */
  thread(phone: string): Promise<MockMessage[]>;
  outbox(): OutboxEntry[];
  /** PATIENT_GAP_MS of demo time later, the patient texts the practice from the simulator; settles once the app has answered */
  text(from: string, body: string): Promise<void>;
  /** waits until nothing is in flight: no webhook pending, no inbound handler and no assistant turn */
  settle(): Promise<void>;
  /** moves demo time `ms` on, as the demo-time control does */
  later(ms: number): Promise<void>;
  stop(): Promise<void>;
}

const cookieOf = (res: Response): string | null => {
  const raw = res.headers.getSetCookie().find((c) => c.trim() !== '');
  return raw ? (raw.split(';')[0] as string) : null;
};

/**
 * Starts the mocks and the app for one case, with `model` as the language model. `at` is the frozen start (default
 * DEMO_START). Whatever fails while starting stops what had started.
 */
export async function startStack(o: { model: ChatModel; at?: string }): Promise<Stack> {
  const undo: (() => Promise<void> | void)[] = [];
  const unwind = async (): Promise<void> => {
    for (const u of undo.splice(0).reverse()) {
      try {
        await u();
      } catch {
        // Teardown goes on: each later step still frees its own port, folder or clock.
      }
    }
  };
  try {
    const at = Date.parse(o.at ?? DEMO_START);
    setClockForTests(() => at);
    undo.push(() => setClockForTests(null));

    const appPort = await freePort();
    const secrets = newSecrets();
    const mocksVars = mocksEnvFor({ appPort, secrets });
    const mocks = await startMocks({ modules: [dentrixModule, messagingModule, simModule], env: mocksVars });
    undo.push(() => mocks.close());

    const dataDir = mkdtempSync(join(tmpdir(), 'demo1-app-'));
    undo.push(() => rmSync(dataDir, { recursive: true, force: true }));
    const ownerPassword = secret();
    const appVars = appEnvFor({ appPort, dataDir, mocksUrl: mocks.url, dentrixToken: mocks.token('dentrix'), secrets, ownerPassword });
    const parsed = parseEnv(appVars);
    if (!parsed.ok) throw new Error(`app env: ${parsed.problems.join('; ')}`);

    // main.ts L13-14: the env, then the logger.
    const env = parsed.env;
    const captured = captureStream();
    const log = createLogger(env, captured.stream);
    // main.ts L15-18: the database, demo time, the settings and the install's seed.
    const db = openDb(join(env.DATA_DIR, 'lead-desk.sqlite'));
    undo.push(() => {
      db.close();
    });
    loadDemoOffset(db);
    initSettings(db, { llm_provider: env.LLM_PROVIDER, llm_model: env.LLM_MODEL });
    const seeded = seedInstallProfile(db, env.INSTALL_PROFILE);
    if (seeded.skipped.length > 0) log.warn({ skipped: seeded.skipped }, 'seed_skipped');
    // main.ts L22-26: the connectors and channels the mocks need.
    const connectors = seedConnectorsFromEnv(db, env, parseSettingsKey(env.SETTINGS_KEY));
    if (connectors.created.length > 0) log.info({ roles: connectors.created }, 'connectors_seeded');
    const channels = seedChannelsFromEnv(db, env, parseSettingsKey(env.SETTINGS_KEY));
    if (channels.created.length > 0) log.info({ channels: channels.created }, 'channels_seeded');

    // main.ts L29-30: stubs first, then the real services; the scripted model is kept (difference 1).
    const deps: AppDeps = { env, db, log, ...createStubServices() };
    deps.chatModel = o.model;
    wireServices(deps, { keep: ['chatModel'] });
    undo.push(() => deps.connectors.close().catch(() => {}));
    // Difference 2: the trigger answers at once.
    deps.assistantTrigger.stop();
    deps.assistantTrigger = createAssistantTrigger(deps, { debounceMs: 0 });
    // main.ts L31: the background jobs, stopped first on shutdown (L41).
    const jobs = startBackgroundJobs(deps);

    // main.ts L33-34: the app, on loopback and the port taken above (difference 3).
    const app = await buildApp(deps);
    undo.push(async () => {
      await stopForShutdown(deps);
    });
    undo.push(() => app.close());
    undo.push(() => jobs.stop());
    await app.listen({ host: '127.0.0.1', port: env.PORT });
    // main.ts L36.
    await deps.waSessions.restoreAll().catch((err: unknown) => log.error({ err }, 'whatsapp restore failed'));

    // FD-18's full sync, once, before the first message.
    const synced = await runFullSync(deps);
    if (!synced.ok) throw new Error(`full sync: ${synced.error_class ?? 'failed'}`);

    const harnessVars: Record<(typeof HARNESS_VARIABLES)[number], string> = {
      MOCKS_DATA_DIR: mocks.env.MOCKS_DATA_DIR,
      MOCKS_ADMIN_TOKEN: mocks.adminToken,
      MOCKS_SEED: String(mocks.env.MOCKS_SEED),
      MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    };
    const url = `http://127.0.0.1:${env.PORT}`;
    const simToken = secrets.MOCKS_SIMULATOR_TOKEN;

    async function api<T>(method: string, path: string, r: { cookie?: string; body?: unknown } = {}): Promise<HttpAnswer<T>> {
      const headers: Record<string, string> = {};
      if (r.cookie) headers.cookie = r.cookie;
      if (r.body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(`${url}${path}`, { method, headers, ...(r.body !== undefined ? { body: JSON.stringify(r.body) } : {}) });
      const text = await res.text();
      return { status: res.status, body: (text ? JSON.parse(text) : null) as T, cookie: cookieOf(res) };
    }

    async function sim<T>(method: string, path: string, body?: unknown): Promise<T> {
      const headers: Record<string, string> = { authorization: `Bearer ${simToken}` };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(`${mocks.url}/sim/api${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      if (!res.ok) throw new Error(`simulator ${method} ${path.split('?')[0]} answered ${res.status}`);
      return (await res.json()) as T;
    }

    const must = <T>(what: string, a: HttpAnswer<T>): T => {
      if (a.status !== 200) throw new Error(`${what} answered ${a.status}`);
      return a.body;
    };

    let owner: string | null = null;
    async function ownerCookie(): Promise<string> {
      if (owner) return owner;
      const res = await api<MeResponse>('POST', '/api/auth/admin/login', { body: { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD } });
      must('owner sign-in', res);
      if (!res.cookie) throw new Error('owner sign-in set no cookie');
      owner = res.cookie;
      return owner;
    }

    async function staffCookie(staffId: number): Promise<string> {
      const by = await ownerCookie();
      const staff = must('staff list', await api<StaffMember[]>('GET', '/api/staff', { cookie: by }));
      const member = staff.find((m) => m.id === staffId);
      if (!member?.email) throw new Error(`no staff member ${staffId} with an email`);
      const temp = must('temporary password', await api<TemporaryPasswordResponse>('POST', `/api/staff/${staffId}/temporary-password`, { cookie: by })).password;
      const login = await api<MeResponse>('POST', '/api/auth/staff/login', { body: { email: member.email, password: temp } });
      must('staff sign-in', login);
      if (!login.cookie) throw new Error('staff sign-in set no cookie');
      must('password change', await api('POST', '/api/auth/password', { cookie: login.cookie, body: { current_password: temp, new_password: secret() } }));
      return login.cookie;
    }

    async function waitFor(what: string, ok: () => boolean): Promise<void> {
      const deadline = performance.now() + WAIT_LIMIT_MS;
      while (!ok()) {
        if (performance.now() > deadline) throw new Error(`gave up waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    }

    let offset = 0;
    async function later(ms: number): Promise<void> {
      offset += ms;
      const res = await fetch(`${mocks.url}/admin/clock`, {
        method: 'POST',
        headers: { authorization: `Bearer ${mocks.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ offset_ms: offset }),
      });
      if (!res.ok) throw new Error(`demo time answered ${res.status}`);
    }

    const outbox = (): OutboxEntry[] => listOutbox(mocks.ctx);
    const pending = (): boolean => outbox().some((e) => e.state === 'pending');

    async function settle(): Promise<void> {
      for (;;) {
        // FD-13's delivery: every webhook the mocks queued has reached the app (or been given up, which the cases check).
        await waitFor('the mock outbox to deliver', () => !pending());
        await inboundIdle();
        await deps.assistantTrigger.idle();
        // An answer queues its own status webhooks: settled once a round queues nothing new.
        if (!pending()) return;
      }
    }

    return {
      url,
      mocks,
      deps,
      env,
      log: captured.lines,
      vars: { app: appVars, mocks: { ...mocksVars, ...harnessVars } },
      api,
      sim,
      ownerCookie,
      staffCookie,
      async today(cookie) {
        return must('today', await api<TodayResponse>('GET', '/api/today', { cookie }));
      },
      async book(date) {
        return sim<BookDay>('GET', `/book${date ? `?date=${date}` : ''}`);
      },
      async thread(phone) {
        return (await sim<{ messages: MockMessage[] }>('GET', `/thread?channel=sms&party=${encodeURIComponent(phone)}`)).messages;
      },
      outbox,
      async text(from, body) {
        await later(PATIENT_GAP_MS);
        await sim('POST', '/sms', { from, body });
        await settle();
      },
      settle,
      later,
      stop: unwind,
    };
  } catch (err) {
    await unwind();
    throw err;
  }
}
