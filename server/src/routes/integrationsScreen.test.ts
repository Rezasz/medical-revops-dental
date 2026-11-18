import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckResult, IntegrationCatalog, IntegrationView, ModelsView, ToolsView } from '../contracts.js';
import { CONNECTOR_ROLES } from '../connectors/roles.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { openDb } from '../db/index.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { PROVIDERS } from '../integrations/providers.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { INTEGRATION_TESTERS, type IntegrationTester } from '../integrations/testing.js';
import { createChatModel } from '../llm/index.js';
import { saveModelChoices } from '../llm/models.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { READ_TOOLS } from '../mocks/dentrix/read.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { authCookie, buildTestApp, fakeChatModel, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';

let t: TestApp | undefined;
let mocks: RunningMocks | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
  restore?.();
  restore = undefined;
  await t?.cleanup();
  t = undefined;
  await mocks?.close();
  mocks = undefined;
});

interface Users {
  t: TestApp;
  owner: string;
  admin: string;
  member: string;
  adminId: number;
}

/** The app with the pms connector seeded from env against the in-process mock Dentrix, and three users. */
async function setup(overrides: Parameters<typeof buildTestApp>[0] = {}): Promise<Users & { pmsId: number }> {
  mocks = await startMocks({ modules: [dentrixModule] });
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  t = await buildTestApp({ env, ...overrides });
  expect(seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY)).created).toEqual(['pms']);
  const pmsId = t.db.prepare("SELECT id FROM integrations WHERE role = 'pms'").pluck().get() as number;
  const admin = seedAgent(t.db, { first_name: 'Ondine', last_name: 'Vasko', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Tamsin', last_name: 'Orrell', role: 'staff' });
  return {
    t,
    pmsId,
    adminId: admin.id,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    member: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

function call(app: TestApp, method: string, url: string, cookie?: string, payload?: unknown) {
  return app.app.inject({
    method: method as 'GET',
    url,
    headers: cookie ? { cookie } : {},
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

type AuditRow = { action: string; actor_kind: string; actor_id: number | null; target_kind: string | null; target_id: string | null; detail: string };
const audits = (app: TestApp, prefix = 'integration.') =>
  (app.db.prepare('SELECT action, actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action LIKE ? ORDER BY id').all(`${prefix}%`) as AuditRow[])
    .filter((r) => r.actor_kind !== 'system')
    .map((r) => ({ ...r, detail: JSON.parse(r.detail) as Record<string, unknown> }));

const createLlm = async (app: TestApp, cookie: string, provider: 'openai' | 'deepinfra', name: string) => {
  const res = await call(app, 'POST', '/api/integrations', cookie, { kind: 'llm', provider, name });
  expect(res.statusCode).toBe(200);
  return res.json<IntegrationView>().id;
};

describe('integrations screen routes', () => {
  it("every route is admin only and the owner's writes are audited break_glass", async () => {
    const { t, pmsId, owner, admin, member, adminId } = await setup();
    const routes = [
      ['GET', '/api/integrations/catalog', undefined],
      ['GET', '/api/integrations/models', undefined],
      ['PUT', '/api/integrations/models', { drafting: { provider: 'openai', model: 'invented-model-1' } }],
      ['POST', '/api/integrations/models/check', { task: 'drafting' }],
      ['GET', `/api/integrations/${pmsId}/tools`, undefined],
      ['POST', `/api/integrations/${pmsId}/tools/sync`, undefined],
      ['PUT', `/api/integrations/${pmsId}/tools/get_practice`, { allowed: false }],
    ] as const;
    const settingsBefore = t.db.prepare('SELECT * FROM settings ORDER BY key').all();
    for (const [method, url, body] of routes) {
      expect((await call(t, method, url, undefined, body)).statusCode, `signed out ${method} ${url}`).toBe(401);
      const refused = await call(t, method, url, member, body);
      expect(refused.statusCode, `staff ${method} ${url}`).toBe(403);
      expect(refused.json()).toEqual({ error: 'forbidden' });
    }
    expect(t.db.prepare('SELECT * FROM settings ORDER BY key').all()).toEqual(settingsBefore);
    expect(t.db.prepare('SELECT COUNT(*) FROM integration_tools').pluck().get()).toBe(0);
    expect(audits(t)).toEqual([]);

    // The owner: every route answers, and every write is audited as break_glass.
    for (const [method, url, body] of routes) expect((await call(t, method, url, owner, body)).statusCode, `owner ${method} ${url}`).toBe(200);
    const owners = audits(t);
    expect(owners.map((a) => a.action)).toEqual(['integration.models', 'integration.models_check', 'integration.tools_sync', 'integration.tool_block']);
    for (const a of owners) expect(a, a.action).toMatchObject({ actor_kind: 'break_glass', actor_id: null });

    // A staff admin too, audited as themselves.
    const writes = [
      ['PUT', '/api/integrations/models', { drafting: { provider: 'deepinfra', model: 'invented-model-2' } }],
      ['POST', '/api/integrations/models/check', { task: 'drafting' }],
      ['POST', `/api/integrations/${pmsId}/tools/sync`, undefined],
      ['PUT', `/api/integrations/${pmsId}/tools/get_practice`, { allowed: true }],
    ] as const;
    for (const [method, url, body] of routes.filter(([m]) => m === 'GET')) expect((await call(t, method, url, admin, body)).statusCode, `admin ${url}`).toBe(200);
    for (const [method, url, body] of writes) expect((await call(t, method, url, admin, body)).statusCode, `admin ${method} ${url}`).toBe(200);
    const admins = audits(t).slice(owners.length);
    expect(admins.map((a) => a.action)).toEqual(['integration.models', 'integration.models_check', 'integration.tools_sync', 'integration.tool_allow']);
    for (const a of admins) expect(a, a.action).toMatchObject({ actor_kind: 'staff', actor_id: adminId });
  });

  it('catalog places every role and provider in a category', async () => {
    const { t, owner } = await setup();
    const llm = await createLlm(t, owner, 'openai', 'Invented OpenAI');
    const sms = (
      await call(t, 'POST', '/api/integrations', owner, {
        kind: 'channel',
        provider: 'mock_sms',
        role: 'sms',
        name: 'Invented SMS',
        config: { base_url: 'http://127.0.0.1:9/sms', from_number: '+16025550101' },
      })
    ).json<IntegrationView>().id;
    const reviews = (
      await call(t, 'POST', '/api/integrations', owner, { kind: 'connector', provider: 'mcp', role: 'reviews', name: 'Invented reviews', config: { url: 'http://127.0.0.1:9/mcp' } })
    ).json<IntegrationView>().id;
    const pms = t.db.prepare("SELECT id FROM integrations WHERE role = 'pms'").pluck().get() as number;

    const res = await call(t, 'GET', '/api/integrations/catalog', owner);
    expect(res.statusCode).toBe(200);
    const catalog = res.json<IntegrationCatalog>();
    expect(catalog.categories.map((c) => [c.key, c.label])).toEqual([
      ['ai', 'AI models'],
      ['channels', 'Channels'],
      ['practice', 'Practice systems'],
      ['growth', 'Growth platforms'],
    ]);
    const byKey = Object.fromEntries(catalog.categories.map((c) => [c.key, c]));
    // Every provider is offered somewhere; the mcp provider in both connector categories, with that category's roles.
    const offered = new Set(catalog.categories.flatMap((c) => c.providers.map((p) => p.provider)));
    expect([...offered].sort()).toEqual(Object.keys(PROVIDERS).sort());
    expect(byKey.ai!.providers.map((p) => p.provider)).toEqual(['openai', 'deepinfra']);
    expect(byKey.channels!.providers.map((p) => p.provider).sort()).toEqual(['infobip_sms', 'mock_email', 'mock_sms', 'mock_voice', 'social_inbox', 'twilio_sms', 'webchat', 'whatsapp_business']);
    expect(byKey.practice!.providers.find((p) => p.provider === 'mcp')?.roles).toEqual(['pms', 'eligibility', 'payer_portal', 'referral_network']);
    expect(byKey.growth!.providers.find((p) => p.provider === 'mcp')?.roles.sort()).toEqual(['ads', 'reviews', 'social', 'visibility']);
    // Every role is placed, with its status.
    expect(catalog.roles.map((r) => r.role).sort()).toEqual(Object.keys(CONNECTOR_ROLES).sort());
    expect(catalog.roles.find((r) => r.role === 'pms')).toMatchObject({ category: 'practice', integration_id: pms, state: 'untested' });
    expect(catalog.roles.find((r) => r.role === 'reviews')).toMatchObject({ category: 'growth', integration_id: reviews, state: 'disabled' });
    expect(catalog.roles.find((r) => r.role === 'ads')).toMatchObject({ category: 'growth', state: 'missing' });
    // Rows by category.
    expect(byKey.ai!.rows).toEqual([llm]);
    expect(byKey.channels!.rows).toEqual([sms]);
    expect(byKey.practice!.rows).toEqual([pms]);
    expect(byKey.growth!.rows).toEqual([reviews]);
    // Labels and fields.
    const mcp = byKey.practice!.providers.find((p) => p.provider === 'mcp')!;
    expect(mcp.secret_labels).toEqual({ auth_header: 'Auth header', webhook_secret: 'Webhook signing secret' });
    expect(mcp.config).toEqual([{ name: 'url', label: 'Server URL', type: 'url' }]);
    const smsEntry = byKey.channels!.providers.find((p) => p.provider === 'mock_sms')!;
    expect(smsEntry.config.map((f) => f.type)).toEqual(['url', 'text']);
    expect(byKey.ai!.providers[0]).toMatchObject({ secrets: ['api_key'], secret_labels: { api_key: 'API key' }, config: [], built_in: false });
    expect(byKey.channels!.providers.find((p) => p.provider === 'webchat')).toMatchObject({ built_in: true, secrets: [] });
    expect(catalog.data_mode).toBe('fictional');
  });

  it('a second enabled key for one provider is 409', async () => {
    const { t, owner } = await setup();
    const first = await createLlm(t, owner, 'openai', 'Invented OpenAI one');
    const second = await createLlm(t, owner, 'openai', 'Invented OpenAI two');
    const other = await createLlm(t, owner, 'deepinfra', 'Invented DeepInfra');
    expect((await call(t, 'POST', `/api/integrations/${first}/enable`, owner)).statusCode).toBe(200);
    const refused = await call(t, 'POST', `/api/integrations/${second}/enable`, owner);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'provider_taken' });
    expect(t.db.prepare('SELECT enabled FROM integrations WHERE id = ?').pluck().get(second)).toBe(0);
    // Another provider is its own.
    expect((await call(t, 'POST', `/api/integrations/${other}/enable`, owner)).statusCode).toBe(200);
    // Once the first is off, the second may hold the key.
    expect((await call(t, 'POST', `/api/integrations/${first}/disable`, owner)).statusCode).toBe(200);
    expect((await call(t, 'POST', `/api/integrations/${second}/enable`, owner)).statusCode).toBe(200);
    expect(audits(t).filter((a) => a.action === 'integration.enable').map((a) => a.target_id)).toEqual([String(first), String(other), String(second)]);

    // The store holds the rule across connections: a second connection to the same file is refused too.
    const elsewhere = openDb(t.db.name);
    try {
      expect(() => setEnabled(elsewhere, first, true)).toThrow(expect.objectContaining({ name: 'ProviderTakenError' }));
    } finally {
      elsewhere.close();
    }
    expect(t.db.prepare("SELECT COUNT(*) FROM integrations WHERE kind = 'llm' AND provider = 'openai' AND enabled = 1").pluck().get()).toBe(1);
  });

  it('models check is rate limited', async () => {
    const model = fakeChatModel();
    let checks = 0;
    model.check = async () => (checks++, { ok: true, latency_ms: 3 });
    const { t, owner, admin } = await setup({ chatModel: model });
    for (let i = 1; i <= 10; i++) {
      const res = await call(t, 'POST', '/api/integrations/models/check', owner, { task: 'patient_chat' });
      expect(res.statusCode, `check ${i}`).toBe(200);
      expect(res.json<CheckResult>()).toEqual({ ok: true, latency_ms: 3 });
    }
    const limited = await call(t, 'POST', '/api/integrations/models/check', owner, { task: 'patient_chat' });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'rate_limited' });
    expect(checks).toBe(10);
    // Per user: another admin still checks.
    expect((await call(t, 'POST', '/api/integrations/models/check', admin, { task: 'patient_chat' })).statusCode).toBe(200);
    expect(checks).toBe(11);
  });

  it('each action audits id-only details', async () => {
    const { t, owner, pmsId } = await setup();
    const llm = await createLlm(t, owner, 'openai', 'Invented OpenAI');
    expect((await call(t, 'POST', `/api/integrations/${llm}/enable`, owner)).statusCode).toBe(200);
    const before = audits(t).length;

    // Every task moves to an invented OpenAI model: the detail lists task keys, in comma lists that each fit an audit
    // detail (64 characters), and never a model's name.
    const all = ['patient_chat', 'voice_chat', 'classify', 'drafting', 'copilot', 'transcription', 'review_reply', 'content_generate', 'content_series'];
    const patch = Object.fromEntries(all.map((task) => [task, { provider: 'openai', model: 'invented-model-7' }]));
    const saved = await call(t, 'PUT', '/api/integrations/models', owner, patch);
    expect(saved.statusCode).toBe(200);
    expect(saved.json<ModelsView>().choices.drafting).toEqual({ provider: 'openai', model: 'invented-model-7' });
    // Unchanged: nothing written, nothing audited.
    expect((await call(t, 'PUT', '/api/integrations/models', owner, { drafting: { provider: 'openai', model: 'invented-model-7' } })).statusCode).toBe(200);
    expect((await call(t, 'POST', '/api/integrations/models/check', owner, { task: 'drafting' })).statusCode).toBe(200);
    expect((await call(t, 'POST', `/api/integrations/${pmsId}/tools/sync`, owner)).json<ToolsView>().rows).toHaveLength(32);
    expect((await call(t, 'PUT', `/api/integrations/${pmsId}/tools/get_practice`, owner, { allowed: false })).statusCode).toBe(200);
    // Blocking it again changes nothing, so it is not audited again.
    expect((await call(t, 'PUT', `/api/integrations/${pmsId}/tools/get_practice`, owner, { allowed: false })).statusCode).toBe(200);
    expect((await call(t, 'PUT', `/api/integrations/${pmsId}/tools/get_practice`, owner, { allowed: true })).statusCode).toBe(200);
    // A failed sync: the connector's server goes away.
    await mocks!.close();
    mocks = undefined;
    const failed = await call(t, 'POST', `/api/integrations/${pmsId}/tools/sync`, owner);
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({ error: 'unavailable' });

    const pms = { target_kind: 'integration', target_id: String(pmsId) };
    const models = { target_kind: 'settings', target_id: 'integration.models' };
    expect(audits(t).slice(before).map(({ action, target_kind, target_id, detail }) => ({ action, target_kind, target_id, detail }))).toEqual([
      { action: 'integration.models', ...models, detail: { tasks: 'patient_chat,voice_chat,classify,drafting,copilot,transcription' } },
      { action: 'integration.models', ...models, detail: { tasks: 'review_reply,content_generate,content_series' } },
      { action: 'integration.models_check', target_kind: 'integration', target_id: String(llm), detail: { task: 'drafting', status: 'ok' } },
      { action: 'integration.tools_sync', ...pms, detail: { count: 32, status: 'ok' } },
      { action: 'integration.tool_block', ...pms, detail: { tool: 'get_practice' } },
      { action: 'integration.tool_allow', ...pms, detail: { tool: 'get_practice' } },
      { action: 'integration.tools_sync', ...pms, detail: { count: 0, status: 'error' } },
    ]);
    const raw = t.db.prepare("SELECT detail FROM audit_log WHERE action LIKE 'integration.%'").pluck().all() as string[];
    expect(raw.join(' ')).not.toContain('invented-model');
  });

  it("the models check's failure body is a class only", async () => {
    // The real chat model behind the route, over the app's own store, with a provider that refuses and quotes back the
    // key and the model it was sent, in an invented message.
    const KEY = 'invented-check-key-4481';
    const MODEL = 'invented/model-4482';
    const sent: string[] = [];
    const refuses = (async (_input: string | URL, init?: RequestInit) => {
      sent.push(String(init?.body ?? ''));
      const message = `Invented provider text 4483: key ${KEY} may not use ${MODEL}`;
      return new Response(JSON.stringify({ error: { message, type: 'invented_error', code: null } }), { status: 401, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const model = fakeChatModel();
    let real: ReturnType<typeof createChatModel> | undefined;
    model.check = (provider, name) => real!.check(provider, name);
    const { t, owner } = await setup({ chatModel: model });
    real = createChatModel(t.deps, { fetch: refuses });
    const row = createIntegration(t.db, { kind: 'llm', provider: 'deepinfra', name: 'Invented DeepInfra', config: {} });
    setSecret(t.db, parseSettingsKey(t.deps.env.SETTINGS_KEY), row.id, 'api_key', KEY);
    setEnabled(t.db, row.id, true);
    saveModelChoices(t.db, { patient_chat: { provider: 'deepinfra', model: MODEL } });

    const res = await call(t, 'POST', '/api/integrations/models/check', owner, { task: 'patient_chat' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: false, error: 'unauthorized' });
    for (const leak of [KEY, MODEL, 'Invented provider text', 'deepinfra']) expect(res.body, leak).not.toContain(leak);
    // The provider was asked, with the stored key's model: the class came from its answer.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(MODEL);
  });

  it('WhatsApp carries no_baa', async () => {
    const { t, owner } = await setup();
    const catalog = (await call(t, 'GET', '/api/integrations/catalog', owner)).json<IntegrationCatalog>();
    const providers = catalog.categories.flatMap((c) => c.providers);
    expect(providers.find((p) => p.provider === 'whatsapp_business')).toMatchObject({ label: 'WhatsApp Business', badge: 'no_baa', roles: ['whatsapp'] });
    for (const p of providers.filter((x) => x.provider !== 'whatsapp_business')) expect(p.badge, p.provider).toBeNull();
  });

  it('no screen route answers a stored key, only whether it is set', async () => {
    const { t, owner, pmsId } = await setup();
    // An invented stand-in, shaped like no provider's key.
    const KEY = 'invented-screen-key-8391';
    const llm = await createLlm(t, owner, 'openai', 'Invented OpenAI');
    expect((await call(t, 'PUT', `/api/integrations/${llm}/secrets/api_key`, owner, { value: KEY })).statusCode).toBeLessThan(300);
    expect((await call(t, 'POST', `/api/integrations/${llm}/enable`, owner)).statusCode).toBe(200);

    const models = await call(t, 'GET', '/api/integrations/models', owner);
    expect(models.statusCode).toBe(200);
    expect(models.json<ModelsView>().providers.find((p) => p.provider === 'openai')).toEqual({ provider: 'openai', label: 'OpenAI', key_set: true, enabled: true });
    const bodies = [models.body];
    for (const url of ['/api/integrations/catalog', `/api/integrations/${pmsId}/tools`]) {
      const res = await call(t, 'GET', url, owner);
      expect(res.statusCode, url).toBe(200);
      bodies.push(res.body);
    }
    const saved = await call(t, 'PUT', '/api/integrations/models', owner, { drafting: { provider: 'openai', model: 'invented-model-9' } });
    expect(saved.statusCode).toBe(200);
    bodies.push(saved.body);
    for (const body of bodies) expect(body).not.toContain(KEY);
  });

  it('a tool blocked on the screen is refused by the live client at once, and stays refused after a Sync', async () => {
    const { t, owner, pmsId } = await setup();
    // The mock's own handler for the tool: each call it serves is one request the mock recorded.
    const practice = READ_TOOLS.find((x) => x.name === 'get_practice');
    expect(practice, 'the mock serves get_practice').toBeDefined();
    const served = vi.spyOn(practice!, 'handler');
    restore = () => served.mockRestore();
    // As the app reaches it: its own registry, asked again at each use.
    const live = () => {
      const client = t.deps.connectors.forRole('pms');
      expect(client, 'a pms client').not.toBeNull();
      return client!;
    };
    const sync = async (label: string) => expect((await call(t, 'POST', `/api/integrations/${pmsId}/tools/sync`, owner)).statusCode, label).toBe(200);
    const toggle = async (allowed: boolean) => {
      const res = await call(t, 'PUT', `/api/integrations/${pmsId}/tools/get_practice`, owner, { allowed });
      expect(res.statusCode, `toggle ${allowed}`).toBe(200);
      expect(res.json<ToolsView>().rows.find((r) => r.tool === 'get_practice')).toMatchObject({ allowed });
    };

    await sync('first sync');
    // The client is built and in use before the block, as in a running app.
    expect((await live().call('get_practice', {})).ok).toBe(true);
    expect(served).toHaveBeenCalledTimes(1);

    await toggle(false);
    expect(await live().call('get_practice', {})).toEqual({ ok: false, code: 'not_allowed' });
    expect(served, 'no request after the block').toHaveBeenCalledTimes(1);

    await sync('second sync');
    expect(await live().call('get_practice', {})).toEqual({ ok: false, code: 'not_allowed' });
    expect(served, 'no request after the Sync').toHaveBeenCalledTimes(1);

    await toggle(true);
    expect((await live().call('get_practice', {})).ok).toBe(true);
    expect(served, 'one request once allowed again').toHaveBeenCalledTimes(2);
  });
});

describe('Test and Sync limits', () => {
  it('a Test and a Sync of one connector never run at once, and each is ten a minute per user', async () => {
    const { t, owner, admin, pmsId } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const real = INTEGRATION_TESTERS.mcp;
    restore = () => {
      INTEGRATION_TESTERS.mcp = real;
    };
    const held: IntegrationTester = async () => {
      started();
      await gate;
      return { ok: true, summary: 'held test' };
    };
    INTEGRATION_TESTERS.mcp = held;
    const pending = call(t, 'POST', `/api/integrations/${pmsId}/test`, owner);
    await running;
    const sync = await call(t, 'POST', `/api/integrations/${pmsId}/tools/sync`, owner);
    expect(sync.statusCode).toBe(409);
    expect(sync.json()).toMatchObject({ error: 'busy' });
    const second = await call(t, 'POST', `/api/integrations/${pmsId}/test`, admin);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: 'busy' });
    release();
    expect((await pending).statusCode).toBe(200);

    INTEGRATION_TESTERS.mcp = async () => ({ ok: true, summary: 'quick test' });
    // The owner has used one Test and one Sync of their ten each; the refused ones count too.
    for (let i = 2; i <= 10; i++) expect((await call(t, 'POST', `/api/integrations/${pmsId}/test`, owner)).statusCode, `test ${i}`).toBe(200);
    const limited = await call(t, 'POST', `/api/integrations/${pmsId}/test`, owner);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: 'rate_limited' });
    for (let i = 2; i <= 10; i++) expect((await call(t, 'POST', `/api/integrations/${pmsId}/tools/sync`, owner)).statusCode, `sync ${i}`).toBe(200);
    expect((await call(t, 'POST', `/api/integrations/${pmsId}/tools/sync`, owner)).statusCode).toBe(429);
    // Another admin still has theirs.
    expect((await call(t, 'POST', `/api/integrations/${pmsId}/tools/sync`, admin)).statusCode).toBe(200);
  });
});
