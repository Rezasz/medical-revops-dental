import { afterEach, describe, expect, it } from 'vitest';
import type { PlaygroundCallResponse, PlaygroundToolsResponse, PropertyTools } from '../contracts.js';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, fakeTools, seedAgent, type TestApp } from '../../test/helpers.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function admin(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  t = await buildTestApp(overrides);
  const cookie = authCookie(t.app, t.db, { role: 'admin' });
  return { t, cookie };
}

const search = {
  def: { description: 'Search listings', parameters: { type: 'object', properties: { area: { type: 'string' } }, required: ['area'] } },
  run: (args: unknown) => JSON.stringify({ found: 2, args }),
};

const ROUTES = [
  { method: 'GET', url: '/api/playground/tools' },
  { method: 'POST', url: '/api/playground/tools/call', payload: { name: 'inventory__search', arguments: {} } },
] as const;

describe('playground routes are admin only', () => {
  for (const r of ROUTES) {
    it(`${r.method} ${r.url}: signed out 401, agent 403, and no tool runs`, async () => {
      const tools = fakeTools({ inventory__search: search });
      const { t } = await admin({ tools });
      const agent = seedAgent(t.db);
      const agentCookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
      const base = { method: r.method, url: r.url, ...('payload' in r ? { payload: r.payload } : {}) };
      expect((await t.app.inject(base)).statusCode).toBe(401);
      expect((await t.app.inject({ ...base, headers: { cookie: agentCookie } })).statusCode).toBe(403);
      expect(tools.calls).toEqual([]);
    });
  }
});

describe('GET /api/playground/tools', () => {
  it('returns the live model, server status and the tools the AI is offered', async () => {
    const { t, cookie } = await admin({ tools: fakeTools({ inventory__search: search }) });
    const res = await t.app.inject({ method: 'GET', url: '/api/playground/tools', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json<PlaygroundToolsResponse>()).toEqual({
      llm_provider: 'openai',
      llm_model: 'gpt-test',
      servers: [{ name: 'fake', connected: true, tool_count: 1, error: null }],
      tools: [{ name: 'inventory__search', description: 'Search listings', parameters: search.def.parameters }],
    });
  });
});

describe('POST /api/playground/tools/call', () => {
  it('runs the tool with the given arguments and returns its raw result', async () => {
    const tools = fakeTools({ inventory__search: search });
    const { t, cookie } = await admin({ tools });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/playground/tools/call',
      headers: { cookie },
      payload: { name: 'inventory__search', arguments: { area: 'Marina' } },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<PlaygroundCallResponse>();
    expect(body).toMatchObject({ ok: true, result: JSON.stringify({ found: 2, args: { area: 'Marina' } }) });
    expect(body.ms).toBeGreaterThanOrEqual(0);
    expect(tools.calls).toEqual([{ name: 'inventory__search', args: { area: 'Marina' } }]);
  });

  it('refuses a tool the AI is not offered, without calling it', async () => {
    // call() would succeed: the route itself must check the offered list (the MCP_TOOLS allowlist).
    const inner = fakeTools({ inventory__start_crawl: { run: () => 'crawl started' } });
    const tools: PropertyTools = { ...inner, list: () => [] };
    const { t, cookie } = await admin({ tools });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/playground/tools/call',
      headers: { cookie },
      payload: { name: 'inventory__start_crawl', arguments: {} },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found', message: 'unknown tool' });
    expect(inner.calls).toEqual([]);
  });

  it('reports a failing tool as ok:false with its error', async () => {
    const { t, cookie } = await admin({
      tools: fakeTools({
        inventory__search: {
          run: () => {
            throw new Error('area is required');
          },
        },
      }),
    });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/playground/tools/call',
      headers: { cookie },
      payload: { name: 'inventory__search', arguments: {} },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<PlaygroundCallResponse>()).toMatchObject({ ok: false, error: 'area is required' });
  });

  it('passes an abort signal so a hung tool cannot hold the request forever', async () => {
    let signal: unknown;
    const inner = fakeTools({ inventory__search: search });
    const tools: PropertyTools = {
      ...inner,
      call: async (name, args, s) => {
        signal = s;
        return inner.call(name, args);
      },
    };
    const { t, cookie } = await admin({ tools });
    await t.app.inject({ method: 'POST', url: '/api/playground/tools/call', headers: { cookie }, payload: { name: 'inventory__search', arguments: {} } });
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it('rejects arguments that are not a JSON object', async () => {
    const tools = fakeTools({ inventory__search: search });
    const { t, cookie } = await admin({ tools });
    for (const payload of [{ name: 'inventory__search', arguments: [1] }, { name: 'inventory__search' }, { name: '', arguments: {} }]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/playground/tools/call', headers: { cookie }, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(tools.calls).toEqual([]);
  });

  it('logs the tool name and outcome, never the arguments or the result', async () => {
    const cap = captureLogger();
    const { t, cookie } = await admin({ log: cap.log, tools: fakeTools({ inventory__search: { run: () => 'RESULT-CANARY' } }) });
    await t.app.inject({
      method: 'POST',
      url: '/api/playground/tools/call',
      headers: { cookie },
      payload: { name: 'inventory__search', arguments: { area: 'ARGS-CANARY' } },
    });
    const text = cap.text();
    expect(text).toContain('inventory__search');
    expect(text).not.toContain('ARGS-CANARY');
    expect(text).not.toContain('RESULT-CANARY');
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
