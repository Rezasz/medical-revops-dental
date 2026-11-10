import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlaygroundCallResponse, PlaygroundToolsResponse } from '../contracts.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PMS_TOOLS } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { MockModule } from '../mocks/app.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { READ_TOOLS } from '../mocks/dentrix/read.js';
import { WRITE_TOOLS } from '../mocks/dentrix/write.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { mountMcpServer } from '../mocks/mcp.js';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';

let t: TestApp | undefined;
let mocks: RunningMocks | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  await mocks?.close();
  mocks = undefined;
});

async function admin(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  t = await buildTestApp(overrides);
  const cookie = authCookie(t.app, t.db, { role: 'admin' });
  return { t, cookie };
}

/** The app with the pms connector seeded from env against the in-process mock Dentrix. */
async function withDentrix(log = captureLogger().log, modules: readonly MockModule[] = [dentrixModule]) {
  mocks = await startMocks({ modules });
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const made = await admin({ env, log });
  expect(seedConnectorsFromEnv(made.t.db, env, parseSettingsKey(env.SETTINGS_KEY)).created).toEqual(['pms']);
  return made;
}

const callTool = (app: TestApp, cookie: string, name: string, args: unknown = {}) =>
  app.app.inject({ method: 'POST', url: '/api/playground/tools/call', headers: { cookie }, payload: { name, arguments: args } });

/** Polls until the condition holds or `ms` pass; whether it held. */
async function until(condition: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (!condition()) {
    if (performance.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

type AuditRow = { action: string; actor_kind: string; detail: string };
const connectorAudit = (app: TestApp) =>
  app.db.prepare("SELECT action, actor_kind, detail FROM audit_log WHERE action = 'connector.call' ORDER BY id").all() as AuditRow[];

const ROUTES = [
  { method: 'GET', url: '/api/playground/tools' },
  { method: 'POST', url: '/api/playground/tools/call', payload: { name: 'pms__get_practice', arguments: {} } },
] as const;

describe('playground routes are admin only', () => {
  for (const r of ROUTES) {
    it(`${r.method} ${r.url}: signed out 401, agent 403, and no tool runs`, async () => {
      const { t } = await withDentrix();
      const agent = seedAgent(t.db);
      const agentCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
      const base = { method: r.method, url: r.url, ...('payload' in r ? { payload: r.payload } : {}) };
      expect((await t.app.inject(base)).statusCode).toBe(401);
      expect((await t.app.inject({ ...base, headers: { cookie: agentCookie } })).statusCode).toBe(403);
      expect(connectorAudit(t)).toEqual([]);
    });
  }
});

describe('playground connector tools', () => {
  it('the playground lists and calls only the read tools of enabled connectors, and audits each call', async () => {
    const { t, cookie } = await withDentrix();
    const listed = await t.app.inject({ method: 'GET', url: '/api/playground/tools', headers: { cookie } });
    expect(listed.statusCode).toBe(200);
    const body = listed.json<PlaygroundToolsResponse>();
    expect(body).toMatchObject({ llm_provider: 'openai', llm_model: 'gpt-test' });
    expect(body.connectors).toEqual([expect.objectContaining({ role: 'pms', name: 'Dentrix (mock)', state: 'untested' })]);
    const reads = Object.entries(PMS_TOOLS).filter(([, tool]) => tool.kind === 'read').map(([name]) => `pms__${name}`);
    expect(body.tools.map((tool) => tool.name).sort()).toEqual([...reads].sort());
    const getPatient = body.tools.find((tool) => tool.name === 'pms__get_patient');
    expect(getPatient?.parameters).toMatchObject({ type: 'object', properties: { patient_id: { type: 'string' } }, required: ['patient_id'] });

    // A read tool runs through the registry and comes back parsed by the contract.
    const practice = await callTool(t, cookie, 'pms__get_practice');
    expect(practice.statusCode).toBe(200);
    const answered = practice.json<PlaygroundCallResponse>();
    expect(answered.ok).toBe(true);
    if (answered.ok) expect((JSON.parse(answered.result) as { practice: { name: string } }).practice.name).toBe('Atlantic Dental');
    const search = await callTool(t, cookie, 'pms__find_patient', { last_name: 'Zyxwquorth' });
    expect(search.json<PlaygroundCallResponse>()).toMatchObject({ ok: true, result: JSON.stringify({ matches: [] }) });

    // A write tool, a name outside the contract, or a bare tool name is unknown here, and nothing is audited for it.
    for (const name of ['pms__book_appointment', 'pms__cancel_appointment', 'pms__nope', 'get_practice', 'pms__toString']) {
      const res = await callTool(t, cookie, name, { idempotency_key: 'k-12345678' });
      expect(res.statusCode, name).toBe(404);
      expect(res.json(), name).toEqual({ error: 'not_found', message: 'unknown tool' });
    }

    // Each call is audited with the role and tool, never an argument value.
    const audit = connectorAudit(t);
    expect(audit.map((a) => [a.actor_kind, JSON.parse(a.detail) as unknown])).toEqual([
      ['break_glass', { role: 'pms', tool: 'get_practice' }],
      ['break_glass', { role: 'pms', tool: 'find_patient' }],
    ]);
    expect(JSON.stringify(audit)).not.toContain('Zyxwquorth');

    // A disabled connector offers nothing.
    const id = body.connectors[0]!.integration_id!;
    expect((await t.app.inject({ method: 'POST', url: `/api/integrations/${id}/disable`, headers: { cookie } })).statusCode).toBe(200);
    const after = (await t.app.inject({ method: 'GET', url: '/api/playground/tools', headers: { cookie } })).json<PlaygroundToolsResponse>();
    expect(after.tools).toEqual([]);
    expect(after.connectors[0]).toMatchObject({ state: 'disabled' });
    expect((await callTool(t, cookie, 'pms__get_practice')).statusCode).toBe(404);
  });

  it('with no connector, there is nothing to call', async () => {
    const { t, cookie } = await admin();
    const listed = (await t.app.inject({ method: 'GET', url: '/api/playground/tools', headers: { cookie } })).json<PlaygroundToolsResponse>();
    expect(listed.tools).toEqual([]);
    expect(listed.connectors).toEqual([expect.objectContaining({ role: 'pms', state: 'missing', integration_id: null })]);
    expect((await callTool(t, cookie, 'pms__get_practice')).statusCode).toBe(404);
  });

  it('reports a failing tool as ok:false with its connector error code', async () => {
    const { t, cookie } = await withDentrix();
    const res = await callTool(t, cookie, 'pms__get_patient', { patient_id: 'pat_does_not_exist' });
    expect(res.statusCode).toBe(200);
    expect(res.json<PlaygroundCallResponse>()).toMatchObject({ ok: false, error: 'not_found' });
    expect((await callTool(t, cookie, 'pms__get_patient', { patient_id: 7 })).json<PlaygroundCallResponse>()).toMatchObject({
      ok: false,
      error: 'invalid_args',
    });
  });

  it('a caller that disconnects ends its call', async () => {
    // A Dentrix whose get_practice never answers.
    let held = 0;
    const hanging: MockModule = {
      name: 'dentrix',
      register(app, ctx) {
        const never = () => ((held += 1), new Promise<never>(() => {}));
        const tools = [...READ_TOOLS.map((tool) => (tool.name === 'get_practice' ? { ...tool, handler: never } : tool)), ...WRITE_TOOLS];
        mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools });
      },
    };
    const cap = captureLogger();
    const { t, cookie } = await withDentrix(cap.log, [hanging]);
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = t.app.server.address() as AddressInfo;
    const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/api/playground/tools/call', headers: { cookie, 'content-type': 'application/json' } });
    req.on('error', () => {}); // destroyed below
    req.end(JSON.stringify({ name: 'pms__get_practice', arguments: {} }));
    expect(await until(() => held === 1, 3_000), 'the mock holds the call').toBe(true);

    const gone = performance.now();
    req.destroy();
    // The call ends with its caller, and is audited and logged then, not at the call limit (25 s).
    expect(await until(() => connectorAudit(t).length === 1, 2_000), 'the call ended').toBe(true);
    expect(performance.now() - gone).toBeLessThan(2_000);
    expect(cap.text().split('\n').filter((line) => line.includes('playground tool call'))).toEqual([expect.stringContaining('"ok":false')]);
  }, 10_000);

  it('rejects arguments that are not a JSON object', async () => {
    const { t, cookie } = await withDentrix();
    for (const payload of [{ name: 'pms__get_practice', arguments: [1] }, { name: 'pms__get_practice' }, { name: '', arguments: {} }]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/playground/tools/call', headers: { cookie }, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(connectorAudit(t)).toEqual([]);
  });

  it('logs the tool name and outcome, never the arguments or the result', async () => {
    const cap = captureLogger();
    const { t, cookie } = await withDentrix(cap.log);
    await callTool(t, cookie, 'pms__find_patient', { last_name: 'Argscanaryson' });
    await callTool(t, cookie, 'pms__get_practice');
    const text = cap.text();
    expect(text).toContain('find_patient');
    expect(text).not.toContain('Argscanaryson');
    expect(text).not.toContain('Atlantic Dental');
    expect(text).not.toContain(mocks!.token('dentrix'));
  });
});

describe('POST /api/playground/transcribe (LD-20)', () => {
  const body = { audio_base64: Buffer.from('OggS-voice').toString('base64'), mime: 'audio/ogg; codecs=opus' };

  function withTranscriber(transcribe: (audio: Buffer, mime: string) => Promise<string>) {
    const heard: { audio: string; mime: string; signal: boolean }[] = [];
    const chatModel = fakeChatModel();
    chatModel.transcribe = async (audio, mime, signal) => {
      heard.push({ audio: audio.toString(), mime, signal: signal instanceof AbortSignal });
      return transcribe(audio, mime);
    };
    return { chatModel, heard };
  }

  it('signed out 401, agent 403, and nothing is transcribed', async () => {
    const { chatModel, heard } = withTranscriber(async () => 'x');
    const { t } = await admin({ chatModel });
    const agent = seedAgent(t.db);
    const agentCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
    expect((await t.app.inject({ method: 'POST', url: '/api/playground/transcribe', payload: body })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/playground/transcribe', headers: { cookie: agentCookie }, payload: body })).statusCode).toBe(403);
    expect(heard).toEqual([]);
  });

  it('returns the transcript with its time, and logs neither audio nor transcript', async () => {
    const cap = captureLogger();
    const { chatModel, heard } = withTranscriber(async () => 'TRANSCRIPT-CANARY villa');
    const { t, cookie } = await admin({ chatModel, log: cap.log });
    const res = await t.app.inject({ method: 'POST', url: '/api/playground/transcribe', headers: { cookie }, payload: body });
    expect(res.json()).toMatchObject({ ok: true, text: 'TRANSCRIPT-CANARY villa' });
    expect(heard).toEqual([{ audio: 'OggS-voice', mime: 'audio/ogg; codecs=opus', signal: true }]);
    expect(cap.text()).toContain('playground transcription');
    expect(cap.text()).not.toContain('TRANSCRIPT-CANARY');
    expect(cap.text()).not.toContain(body.audio_base64);
  });

  it('a provider error comes back as ok:false', async () => {
    const { chatModel } = withTranscriber(async () => {
      throw new Error('404 model not found');
    });
    const { t, cookie } = await admin({ chatModel });
    const res = await t.app.inject({ method: 'POST', url: '/api/playground/transcribe', headers: { cookie }, payload: body });
    expect(res.json()).toMatchObject({ ok: false, error: '404 model not found' });
  });

  it('refuses a non-audio type, broken base64 and audio over 5 MB', async () => {
    const { chatModel, heard } = withTranscriber(async () => 'x');
    const { t, cookie } = await admin({ chatModel });
    const big = Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64');
    for (const payload of [
      { ...body, mime: 'text/html' },
      { ...body, audio_base64: 'not base64 !!' },
      { ...body, audio_base64: big },
    ]) {
      expect((await t.app.inject({ method: 'POST', url: '/api/playground/transcribe', headers: { cookie }, payload })).statusCode).toBe(400);
    }
    expect(heard).toEqual([]);
  });
});
