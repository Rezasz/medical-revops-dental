import { randomBytes } from 'node:crypto';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import type { ChannelError } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { INTEGRATIONS_ROUTES, type IntegrationsResponse, type IntegrationView } from '../contracts.js';
import { PMS_TOOLS } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { MockModule } from '../mocks/app.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { READ_TOOLS } from '../mocks/dentrix/read.js';
import { WRITE_TOOLS } from '../mocks/dentrix/write.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { messagingModule } from '../mocks/messaging/module.js';
import { mountMcpServer } from '../mocks/mcp.js';
import { readSecret } from '../integrations/store.js';
import { INTEGRATION_TESTERS } from '../integrations/testing.js';
import { setDemoOffsetMs } from '../lib/clock.js';

// A stand-in value, not a credential.
const PLAIN = 'sk-test-PLAINTEXT-123456789';

let t: TestApp | undefined;
let mocks: RunningMocks | undefined;
// FD-83 registers the real key tester for both LLM providers, which would call the provider: these tests set their own
// tester where they need one, and otherwise expect none.
beforeEach(() => {
  delete INTEGRATION_TESTERS.openai;
  delete INTEGRATION_TESTERS.deepinfra;
});
afterEach(async () => {
  delete INTEGRATION_TESTERS.openai;
  vi.useRealTimers();
  setDemoOffsetMs(0);
  await t?.cleanup();
  t = undefined;
  await mocks?.close();
  mocks = undefined;
});

/** The app with the pms connector seeded from env against the in-process mocks running `modules`. */
async function seededConnector(modules: readonly MockModule[]): Promise<{ t: TestApp; admin: string; id: number }> {
  mocks = await startMocks({ modules });
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  t = await buildTestApp({ env });
  expect(seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY)).created).toEqual(['pms']);
  const id = (t.db.prepare("SELECT id FROM integrations WHERE role = 'pms'").pluck().get() as number | undefined) ?? 0;
  return { t, admin: authCookie(t.app, t.db, { role: 'admin' }), id };
}

async function setup(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  t = await buildTestApp(overrides);
  const admin = authCookie(t.app, t.db, { role: 'admin' });
  const agent = seedAgent(t.db);
  const staff = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
  return { t, admin, staff };
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
function call(app: TestApp, method: Method, url: string, cookie: string | null, payload?: unknown): Promise<LightMyRequestResponse> {
  const opts: InjectOptions = { method, url, headers: cookie ? { cookie } : {} };
  if (payload !== undefined) opts.payload = payload as InjectOptions['payload'];
  return app.app.inject(opts);
}

async function createLlm(app: TestApp, admin: string, name = 'Main model'): Promise<IntegrationView> {
  const res = await call(app, 'POST', '/api/integrations', admin, { kind: 'llm', provider: 'openai', name, config: {} });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<IntegrationView>();
}

/** Every 8-character piece of the secret, so a partial echo is caught too. */
const PIECES = Array.from({ length: PLAIN.length - 7 }, (_, i) => PLAIN.slice(i, i + 8));
function leaks(text: string, sealed: string[] = []): string[] {
  return [...PIECES.filter((p) => text.includes(p)), ...sealed.filter((s) => text.includes(s))];
}
const sealedValues = (app: TestApp) => app.db.prepare('SELECT sealed FROM integration_secrets').pluck().all() as string[];

type AuditRow = { action: string; actor_kind: string; target_kind: string | null; target_id: string | null; detail: string };
const auditRows = (app: TestApp) =>
  app.db.prepare("SELECT action, actor_kind, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'integration.%' ORDER BY id").all() as AuditRow[];

describe('integrations routes', () => {
  it('no response ever carries a secret', async () => {
    const { t, admin } = await setup();
    const view = await createLlm(t, admin);
    const base = `/api/integrations/${view.id}`;
    const responses: LightMyRequestResponse[] = [];
    const put = await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: PLAIN });
    expect(put.statusCode).toBe(204);
    responses.push(put);
    const sealed = sealedValues(t);
    expect(sealed).toHaveLength(1);

    const list = await call(t, 'GET', '/api/integrations', admin);
    expect(list.statusCode).toBe(200);
    expect(list.json<IntegrationsResponse>().integrations[0]?.secrets).toEqual([
      { name: 'api_key', set: true, updated_at: expect.any(String) },
    ]);
    responses.push(list);
    // Every write route, after the secret is set, and the refusals that carry the value back in.
    responses.push(await call(t, 'PATCH', base, admin, { name: 'Renamed model' }));
    responses.push(await call(t, 'POST', `${base}/enable`, admin));
    responses.push(await call(t, 'POST', `${base}/disable`, admin));
    responses.push(await call(t, 'POST', `${base}/test`, admin));
    INTEGRATION_TESTERS.openai = async (_v, secret) => ({ ok: true, summary: `key ${secret('api_key')}` });
    responses.push(await call(t, 'POST', `${base}/test`, admin));
    responses.push(await call(t, 'POST', '/api/integrations', admin, { kind: 'llm', provider: 'deepinfra', name: 'Backup', config: {} }));
    responses.push(await call(t, 'PUT', `${base}/secrets/password`, admin, { value: PLAIN }));
    responses.push(await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: PLAIN.repeat(200) }));
    responses.push(await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: PLAIN, extra: PLAIN }));
    responses.push(await call(t, 'PATCH', base, admin, { config: { api_key: PLAIN } }));
    responses.push(await call(t, 'POST', '/api/integrations', admin, { kind: 'llm', provider: 'openai', name: 'X', config: { api_key: PLAIN } }));
    responses.push(await call(t, 'PUT', `/api/integrations/999/secrets/api_key`, admin, { value: PLAIN }));
    // Malformed JSON: the parser's own message quotes the start of the body, so it must not reach the client.
    for (const raw of [`{"value": ${PLAIN}}`, PLAIN, `{"value": "${PLAIN}`]) {
      responses.push(
        await t.app.inject({ method: 'PUT', url: `${base}/secrets/api_key`, headers: { cookie: admin, 'content-type': 'application/json' }, payload: raw }),
      );
    }
    responses.push(await call(t, 'GET', '/api/integrations', admin));
    responses.push(await call(t, 'DELETE', `${base}/secrets/api_key`, admin));

    expect(responses.map((r) => r.statusCode)).toEqual([
      204, 200, 200, 200, 200, 409, 200, 200, 400, 400, 400, 400, 400, 404, 400, 400, 400, 200, 204,
    ]);
    for (const res of responses) {
      expect(leaks(res.body, sealed), `${res.statusCode} ${res.body.slice(0, 120)}`).toEqual([]);
      expect(leaks(JSON.stringify(res.headers), sealed)).toEqual([]);
    }
    // The tester's summary held the key, so it was dropped rather than stored.
    expect(t.db.prepare('SELECT last_test_summary FROM integrations WHERE id = ?').pluck().get(view.id)).toBeNull();
  });

  it('staff get 403 on every integrations route and the signed-out get 401', async () => {
    const { t, admin, staff } = await setup();
    const view = await createLlm(t, admin);
    const auditBefore = auditRows(t).length;
    const bodies: Partial<Record<string, unknown>> = {
      'POST /api/integrations': { kind: 'llm', provider: 'deepinfra', name: 'Other', config: {} },
      'PATCH /api/integrations/:id': { name: 'Changed' },
      'PUT /api/integrations/:id/secrets/:name': { value: PLAIN },
    };
    // FD-11's eight, and the Integrations screen's seven (FD-83).
    expect(INTEGRATIONS_ROUTES.length).toBe(15);
    for (const route of INTEGRATIONS_ROUTES) {
      const [method, path] = route.split(' ') as [Method, string];
      const url = path.replace(':id', String(view.id)).replace(':name', 'api_key').replace(':tool', 'get_practice');
      const body = bodies[route];
      expect((await call(t, method, url, null, body)).statusCode, `${route} signed out`).toBe(401);
      const asStaff = await call(t, method, url, staff, body);
      expect(asStaff.statusCode, `${route} staff`).toBe(403);
      expect(leaks(asStaff.body)).toEqual([]);
    }
    // Nothing changed, and nothing was audited.
    expect(sealedValues(t)).toEqual([]);
    expect(auditRows(t)).toHaveLength(auditBefore);
    const rows = await call(t, 'GET', '/api/integrations', admin);
    expect(rows.json<IntegrationsResponse>().integrations.map((i) => [i.name, i.enabled])).toEqual([['Main model', false]]);
    // The same walk as the admin reaches every handler (no 401, 403 or 404 from routing). A connector's tool routes
    // answer 404 for this LLM row; integrationsScreen.test.ts walks them on a connector.
    for (const route of INTEGRATIONS_ROUTES.filter((r) => !r.includes('/tools'))) {
      const [method, path] = route.split(' ') as [Method, string];
      const url = path.replace(':id', String(view.id)).replace(':name', 'api_key').replace(':tool', 'get_practice');
      const res = await call(t, method, url, admin, bodies[route]);
      expect([401, 403, 404], `${route} admin`).not.toContain(res.statusCode);
    }
  });

  it('secret changes are audited by name only', async () => {
    const { t, admin } = await setup();
    const view = await createLlm(t, admin);
    const base = `/api/integrations/${view.id}`;
    expect((await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: PLAIN })).statusCode).toBe(204);
    expect((await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: `${PLAIN}-rotated` })).statusCode).toBe(204);
    expect((await call(t, 'DELETE', `${base}/secrets/api_key`, admin)).statusCode).toBe(204);
    // A refused write leaves no entry.
    expect((await call(t, 'PUT', `${base}/secrets/password`, admin, { value: PLAIN })).statusCode).toBe(400);
    expect((await call(t, 'PATCH', base, admin, { name: 'Renamed', config: {} })).statusCode).toBe(200);
    expect((await call(t, 'POST', `${base}/enable`, admin)).statusCode).toBe(200);
    expect((await call(t, 'POST', `${base}/disable`, admin)).statusCode).toBe(200);
    INTEGRATION_TESTERS.openai = async () => ({ ok: true });
    expect((await call(t, 'POST', `${base}/test`, admin)).statusCode).toBe(200);

    const target = { actor_kind: 'break_glass', target_kind: 'integration', target_id: String(view.id) };
    expect(auditRows(t).map((r) => ({ ...r, detail: JSON.parse(r.detail) as unknown }))).toEqual([
      { ...target, action: 'integration.create', detail: { kind: 'llm', provider: 'openai' } },
      { ...target, action: 'integration.secret_set', detail: { secret: 'api_key' } },
      { ...target, action: 'integration.secret_set', detail: { secret: 'api_key' } },
      { ...target, action: 'integration.secret_clear', detail: { secret: 'api_key' } },
      { ...target, action: 'integration.update', detail: { fields: 'name,config' } },
      { ...target, action: 'integration.enable', detail: {} },
      { ...target, action: 'integration.disable', detail: {} },
      { ...target, action: 'integration.test', detail: { status: 'ok' } },
    ]);
    const everything = JSON.stringify(t.db.prepare('SELECT * FROM audit_log').all());
    expect(leaks(everything)).toEqual([]);
  });

  it('nothing logged carries the secret', async () => {
    const cap = captureLogger();
    const { t, admin } = await setup({ log: cap.log });
    expect(cap.log.isLevelEnabled('debug')).toBe(true);
    const view = await createLlm(t, admin);
    const base = `/api/integrations/${view.id}`;
    expect((await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: PLAIN })).statusCode).toBe(204);
    await call(t, 'PUT', `${base}/secrets/password`, admin, { value: PLAIN });
    await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: PLAIN.repeat(200) });
    await call(t, 'PUT', `${base}/secrets/api_key`, admin, '{"value": "' + PLAIN);
    await call(t, 'PATCH', base, admin, { config: { api_key: PLAIN } });
    // A tester that fails with the key in its message: only the class name is kept.
    INTEGRATION_TESTERS.openai = async (_v, secret) => {
      throw new TypeError(`refused ${secret('api_key') ?? ''}`);
    };
    const tested = await call(t, 'POST', `${base}/test`, admin);
    expect(tested.json<IntegrationView>()).toMatchObject({ status: 'error', last_error_class: 'TypeError' });
    const text = cap.text();
    expect(text).toContain(`/api/integrations/${view.id}/secrets/api_key`);
    expect(leaks(text, sealedValues(t))).toEqual([]);
  });

  it("test records ok, error class, or no_tester, and the tester's summary", async () => {
    const { t, admin } = await setup();
    const view = await createLlm(t, admin);
    const url = `/api/integrations/${view.id}/test`;
    await call(t, 'PUT', `/api/integrations/${view.id}/secrets/api_key`, admin, { value: PLAIN });

    // No tester for the provider.
    const none = await call(t, 'POST', url, admin);
    expect(none.statusCode).toBe(409);
    expect(none.json()).toMatchObject({ error: 'no_tester' });
    expect(auditRows(t).filter((r) => r.action === 'integration.test')).toEqual([]);

    // ok, with the tester reading the secret it needs.
    let seen: { id: number; aborted: boolean } | null = null;
    INTEGRATION_TESTERS.openai = async (v, secret, signal) => {
      seen = { id: v.id, aborted: signal.aborted };
      return secret('api_key') === PLAIN ? { ok: true, summary: '3 of 3 models available' } : { ok: false, errorClass: 'AuthError' };
    };
    const ok = await call(t, 'POST', url, admin);
    expect(ok.statusCode).toBe(200);
    expect(ok.json<IntegrationView>()).toMatchObject({
      status: 'ok',
      last_error_class: null,
      last_test_summary: '3 of 3 models available',
      last_tested_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect(seen).toEqual({ id: view.id, aborted: false });

    // A reported failure keeps its class and summary.
    INTEGRATION_TESTERS.openai = async () => ({ ok: false, errorClass: 'AuthError', summary: '0 of 3 models available' });
    expect((await call(t, 'POST', url, admin)).json<IntegrationView>()).toMatchObject({
      status: 'error',
      last_error_class: 'AuthError',
      last_test_summary: '0 of 3 models available',
    });

    // A tester that throws: its class name, no summary.
    INTEGRATION_TESTERS.openai = async () => {
      throw new RangeError('out of range');
    };
    expect((await call(t, 'POST', url, admin)).json<IntegrationView>()).toMatchObject({
      status: 'error',
      last_error_class: 'RangeError',
      last_test_summary: null,
    });

    // A summary is cut to 200 characters; an error class that is not a plain name is recorded as Error.
    INTEGRATION_TESTERS.openai = async () => ({ ok: false, errorClass: 'not a class name!', summary: 'x'.repeat(500) });
    const long = (await call(t, 'POST', url, admin)).json<IntegrationView>();
    expect(long.last_error_class).toBe('Error');
    expect(long.last_test_summary).toBe('x'.repeat(200));

    // A tester that passes 15 s is stopped: its signal aborts and the result is a TimeoutError.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let abortedBy: boolean | null = null;
    INTEGRATION_TESTERS.openai = (_v, _s, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          abortedBy = true;
          resolve({ ok: true, summary: 'too late' });
        });
      });
    const pending = call(t, 'POST', url, admin);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(abortedBy).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    // Checked before awaiting, so a missing limit fails here instead of hanging the test.
    expect(abortedBy).toBe(true);
    const slow = await pending;
    vi.useRealTimers();
    expect(slow.json<IntegrationView>()).toMatchObject({ status: 'error', last_error_class: 'TimeoutError', last_test_summary: null });

    expect(auditRows(t).filter((r) => r.action === 'integration.test').map((r) => JSON.parse(r.detail) as unknown)).toEqual([
      { status: 'ok' },
      { status: 'error' },
      { status: 'error' },
      { status: 'error' },
      { status: 'error' },
    ]);
    // A missing integration is 404, not no_tester.
    expect((await call(t, 'POST', '/api/integrations/999/test', admin)).statusCode).toBe(404);
  });

  it('last_error_class never carries a secret the tester read', async () => {
    // Alphanumeric, so it would pass the stored error-class pattern; built at run time, not a credential.
    const value = ['Vt8', 'Standin', 'Qp31', 'Hz6'].join('');
    const pieces = Array.from({ length: value.length - 7 }, (_, i) => value.slice(i, i + 8).toLowerCase());
    const carries = (text: string) => pieces.some((p) => text.toLowerCase().includes(p));
    const { t, admin } = await setup();
    const view = await createLlm(t, admin);
    expect((await call(t, 'PUT', `/api/integrations/${view.id}/secrets/api_key`, admin, { value })).statusCode).toBe(204);
    const testers: Record<string, NonNullable<typeof INTEGRATION_TESTERS.openai>> = {
      thrown: async (_v, secret) => {
        const err = new Error('refused');
        err.name = secret('api_key') ?? '';
        throw err;
      },
      returned: async (_v, secret) => ({ ok: false, errorClass: secret('api_key') ?? '' }),
    };
    for (const [how, tester] of Object.entries(testers)) {
      INTEGRATION_TESTERS.openai = tester;
      const tested = await call(t, 'POST', `/api/integrations/${view.id}/test`, admin);
      expect(tested.statusCode, how).toBe(200);
      expect(tested.json<IntegrationView>().last_error_class, how).toBe('Error');
      const list = await call(t, 'GET', '/api/integrations', admin);
      expect(list.json<IntegrationsResponse>().integrations[0]?.last_error_class, how).toBe('Error');
      expect(carries(tested.body), how).toBe(false);
      expect(carries(list.body), how).toBe(false);
    }
  });

  it('a staff body is refused before parsing, stamps are real time, and only real changes are audited', async () => {
    const { t, admin, staff } = await setup();
    // Decision 6: a demo-time jump moves no stamp.
    setDemoOffsetMs(3 * 86_400_000);
    const before = Date.now();
    const view = await createLlm(t, admin);
    const base = `/api/integrations/${view.id}`;

    // Decision 4: the guard runs before the body parser, so a malformed body from staff is 403, not 400.
    for (const route of INTEGRATIONS_ROUTES) {
      const [method, path] = route.split(' ') as [Method, string];
      const url = path.replace(':id', String(view.id)).replace(':name', 'api_key').replace(':tool', 'get_practice');
      const res = await t.app.inject({
        method,
        url,
        headers: { cookie: staff, 'content-type': 'application/json' },
        payload: `{"value": "${PLAIN}`,
      });
      expect(res.statusCode, `${route} staff malformed`).toBe(403);
    }

    // Decision 11: only a real change is audited.
    expect((await call(t, 'POST', `${base}/disable`, admin)).statusCode).toBe(200);
    expect((await call(t, 'DELETE', `${base}/secrets/api_key`, admin)).statusCode).toBe(204);
    expect((await call(t, 'POST', `${base}/enable`, admin)).statusCode).toBe(200);
    expect((await call(t, 'POST', `${base}/enable`, admin)).statusCode).toBe(200);
    expect((await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: PLAIN })).statusCode).toBe(204);
    INTEGRATION_TESTERS.openai = async () => ({ ok: true });
    expect((await call(t, 'POST', `${base}/test`, admin)).statusCode).toBe(200);
    const after = Date.now();
    expect(auditRows(t).map((r) => r.action)).toEqual(['integration.create', 'integration.enable', 'integration.secret_set', 'integration.test']);

    const row = t.db.prepare('SELECT created_at, updated_at, last_tested_at FROM integrations WHERE id = ?').get(view.id) as Record<string, string>;
    const secretStamps = t.db.prepare('SELECT updated_at FROM integration_secrets').pluck().all() as string[];
    const auditStamps = t.db.prepare("SELECT at FROM audit_log WHERE action LIKE 'integration.%'").pluck().all() as string[];
    const stamps = { ...row, ...Object.fromEntries(secretStamps.map((s, i) => [`secret ${i}`, s])), ...Object.fromEntries(auditStamps.map((s, i) => [`audit ${i}`, s])) };
    expect(Object.keys(stamps)).toHaveLength(3 + 1 + 4);
    for (const [what, stamp] of Object.entries(stamps)) {
      const ms = Date.parse(stamp);
      expect(ms >= before && ms <= after, `${what} ${stamp} outside real time`).toBe(true);
    }
  });

  it('names with control or bidi-control characters are refused on create and rename', async () => {
    const { t, admin } = await setup();
    const view = await createLlm(t, admin);
    const refused = [
      'Main\u0000model',
      'Main\nmodel',
      'Main\tmodel',
      'Main model\r',
      'Main\u001fmodel',
      'Main\u007fmodel',
      '‮ledom niaM',
      'Main‎model',
      'Main‏model',
      'Main‪model',
      'Main‬model',
      'Main⁦model',
      'Main⁩model',
    ];
    for (const name of refused) {
      const label = JSON.stringify(name);
      const created = await call(t, 'POST', '/api/integrations', admin, { kind: 'llm', provider: 'deepinfra', name, config: {} });
      expect(created.statusCode, `create ${label}`).toBe(400);
      expect(created.json(), `create ${label}`).toEqual({ error: 'invalid_request', message: 'invalid: name' });
      const renamed = await call(t, 'PATCH', `/api/integrations/${view.id}`, admin, { name });
      expect(renamed.statusCode, `rename ${label}`).toBe(400);
      expect(renamed.json(), `rename ${label}`).toEqual({ error: 'invalid_request', message: 'invalid: name' });
    }
    const list = await call(t, 'GET', '/api/integrations', admin);
    expect(list.json<IntegrationsResponse>().integrations.map((i) => i.name)).toEqual(['Main model']);
    // Ordinary names, accents and inner spaces included, still work.
    expect((await call(t, 'PATCH', `/api/integrations/${view.id}`, admin, { name: 'Modèle principal 2' })).statusCode).toBe(200);
    expect((await call(t, 'POST', '/api/integrations', admin, { kind: 'llm', provider: 'deepinfra', name: 'Backup model', config: {} })).statusCode).toBe(200);
  });

  it('secret values must be well-formed text with no control characters or edge whitespace', async () => {
    const { t, admin } = await setup();
    const view = await createLlm(t, admin);
    const url = `/api/integrations/${view.id}/secrets/api_key`;
    const refused: Record<string, string> = {
      'lone high surrogate': `${PLAIN}\ud800`,
      'lone low surrogate': `\udc00${PLAIN}`,
      nul: `${PLAIN}\u0000x`,
      'inner tab': `Bearer\t${PLAIN}`,
      'trailing newline': `${PLAIN}\n`,
      'unit separator': `${PLAIN}\u001f`,
      delete: `${PLAIN}\u007f`,
      'leading space': ` ${PLAIN}`,
      'trailing space': `${PLAIN} `,
      'leading no-break space': ` ${PLAIN}`,
      'whitespace only': '   ',
      empty: '',
      'over 4096': 'a'.repeat(4097),
    };
    for (const [what, value] of Object.entries(refused)) {
      const res = await call(t, 'PUT', url, admin, { value });
      expect(res.statusCode, what).toBe(400);
      expect(res.json(), what).toEqual({ error: 'invalid_request', message: 'invalid: value' });
    }
    expect(sealedValues(t)).toEqual([]);

    const key = parseSettingsKey(t.deps.env.SETTINGS_KEY);
    for (const value of [`Bearer ${PLAIN}`, 'a'.repeat(4096), `${PLAIN}\u{1f9b7}`]) {
      expect((await call(t, 'PUT', url, admin, { value })).statusCode, value.slice(0, 12)).toBe(204);
      expect(readSecret(t.db, key, view.id, 'api_key') === value, value.slice(0, 12)).toBe(true);
    }
  });

  it('a test running while the secret changes leaves the status untested', async () => {
    const { t, admin } = await setup();
    const view = await createLlm(t, admin);
    const base = `/api/integrations/${view.id}`;
    expect((await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: PLAIN })).statusCode).toBe(204);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => {};
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    INTEGRATION_TESTERS.openai = async (_v, secret) => {
      const used = secret('api_key');
      started();
      await gate;
      return used === PLAIN ? { ok: true, summary: 'old key worked' } : { ok: false, errorClass: 'AuthError' };
    };
    const pending = call(t, 'POST', `${base}/test`, admin);
    await reading;
    expect((await call(t, 'PUT', `${base}/secrets/api_key`, admin, { value: `${PLAIN}-new` })).statusCode).toBe(204);
    release();
    const tested = await pending;
    expect(tested.statusCode).toBe(200);
    expect(tested.json<IntegrationView>()).toMatchObject({ status: 'untested', last_test_summary: null, last_error_class: null });
    const list = await call(t, 'GET', '/api/integrations', admin);
    expect(list.json<IntegrationsResponse>().integrations[0]).toMatchObject({ status: 'untested', last_test_summary: null });

    // A test with nothing changing underneath it is recorded.
    INTEGRATION_TESTERS.openai = async () => ({ ok: true, summary: 'new key worked' });
    expect((await call(t, 'POST', `${base}/test`, admin)).json<IntegrationView>()).toMatchObject({ status: 'ok', last_test_summary: 'new key worked' });
  });

  it('names refuse C1 and every bidi control; secret values refuse any control character', async () => {
    const { t, admin } = await setup();
    const view = await createLlm(t, admin);
    for (const name of ['Main\u0085model', 'Main\u009bmodel', 'Main\u061Cmodel', 'Main\ud800model', 'Main\u2067model']) {
      const label = JSON.stringify(name);
      const created = await call(t, 'POST', '/api/integrations', admin, { kind: 'llm', provider: 'deepinfra', name, config: {} });
      expect(created.statusCode, `create ${label}`).toBe(400);
      const renamed = await call(t, 'PATCH', `/api/integrations/${view.id}`, admin, { name });
      expect(renamed.statusCode, `rename ${label}`).toBe(400);
    }
    const url = `/api/integrations/${view.id}/secrets/api_key`;
    for (const value of [`${PLAIN}\u0085x`, `${PLAIN}\u009bx`, `Bearer\u0080${PLAIN}`]) {
      const res = await call(t, 'PUT', url, admin, { value });
      expect(res.statusCode, JSON.stringify(value.slice(-3))).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request', message: 'invalid: value' });
    }
    expect(sealedValues(t)).toEqual([]);
    expect((await call(t, 'GET', '/api/integrations', admin)).json<IntegrationsResponse>().integrations.map((i) => i.name)).toEqual(['Main model']);
  });
});

describe('the connector test (contract check)', () => {
  const N = Object.keys(PMS_TOOLS).length;

  it('Test on the seeded pms connector reports every action available', async () => {
    const { t, admin, id } = await seededConnector([dentrixModule]);
    const res = await call(t, 'POST', `/api/integrations/${id}/test`, admin);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<IntegrationView>()).toMatchObject({
      status: 'ok',
      last_error_class: null,
      last_test_summary: `${N} of ${N} actions available`,
    });
    expect(t.deps.connectors.status().filter((s) => s.role === 'pms')).toEqual([expect.objectContaining({ role: 'pms', integration_id: id, state: 'ok' })]);
    expect(res.body).not.toContain(mocks!.token('dentrix'));
  });

  it('Test on a server missing a tool names it', async () => {
    const without: MockModule = {
      name: 'dentrix',
      register(app, ctx) {
        const tools = [...READ_TOOLS, ...WRITE_TOOLS].filter((tool) => tool.name !== 'list_waitlist');
        mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools });
      },
    };
    const { t, admin, id } = await seededConnector([without]);
    const res = await call(t, 'POST', `/api/integrations/${id}/test`, admin);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<IntegrationView>()).toMatchObject({
      status: 'error',
      last_error_class: 'contract_incomplete',
      last_test_summary: `${N - 1} of ${N} actions available; missing: list_waitlist`,
    });
  });
});

describe('the channel test (API key check)', () => {
  it('Test on the seeded SMS channel reports the API key accepted', async () => {
    mocks = await startMocks({ modules: [messagingModule] });
    const m = mocks;
    const env = testEnv({
      SEED_CONNECTORS: 'mocks',
      MOCKS_URL: m.url,
      MOCK_DENTRIX_TOKEN: m.token('dentrix'),
      MOCK_SMS_API_KEY: m.ctx.secret('MOCK_SMS_API_KEY'),
      MOCK_SMS_WEBHOOK_SECRET: m.ctx.secret('MOCK_SMS_WEBHOOK_SECRET'),
      MOCK_EMAIL_API_KEY: m.ctx.secret('MOCK_EMAIL_API_KEY'),
      MOCK_EMAIL_WEBHOOK_SECRET: m.ctx.secret('MOCK_EMAIL_WEBHOOK_SECRET'),
    });
    t = await buildTestApp({ env });
    const app = t;
    seedChannelsFromEnv(app.db, env, parseSettingsKey(env.SETTINGS_KEY));
    const idOf = (role: string) => (app.db.prepare("SELECT id FROM integrations WHERE kind = 'channel' AND role = ?").pluck().get(role) as number | undefined) ?? 0;
    const admin = authCookie(app.app, app.db, { role: 'admin' });

    const res = await call(app, 'POST', `/api/integrations/${idOf('sms')}/test`, admin);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<IntegrationView>()).toMatchObject({ status: 'ok', last_error_class: null, last_test_summary: 'API key accepted' });
    expect(res.body).not.toContain(m.ctx.secret('MOCK_SMS_API_KEY'));
    const email = await call(app, 'POST', `/api/integrations/${idOf('email')}/test`, admin);
    expect(email.json<IntegrationView>()).toMatchObject({ status: 'ok', last_test_summary: 'API key accepted' });

    // A wrong key set through the route: Test says unauthorized, and the live channel uses the new key at once.
    expect(app.deps.channels.forChannel('sms')).not.toBeNull();
    const wrong = randomBytes(24).toString('hex');
    expect((await call(app, 'PUT', `/api/integrations/${idOf('sms')}/secrets/api_key`, admin, { value: wrong })).statusCode).toBe(204);
    const refused = await call(app, 'POST', `/api/integrations/${idOf('sms')}/test`, admin);
    expect(refused.json<IntegrationView>()).toMatchObject({ status: 'error', last_error_class: 'unauthorized' });
    // Settled first, so a send that wrongly succeeds fails on this assertion (the plant runner counts AssertionErrors).
    const live = app.deps.channels.forChannel('sms');
    expect(live).not.toBeNull();
    expect(await live!.send('+16025550142', { body: 'Hello.' }).then(() => 'sent', (e: ChannelError) => e.code)).toBe('unauthorized');
    // Disabled through the route: gone from the registry without a restart.
    expect((await call(app, 'POST', `/api/integrations/${idOf('sms')}/disable`, admin)).statusCode).toBe(200);
    expect(app.deps.channels.forChannel('sms')).toBeNull();
  });
});
