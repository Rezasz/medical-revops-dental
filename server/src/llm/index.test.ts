import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { LlmProvider } from '../contracts.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { clearSecret, createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { createChatModel, NoModelKeyError } from './index.js';
import { saveModelChoices } from './models.js';

// No captured provider traffic exists yet (FD-30 captured none, and tests never call a real provider): the fake
// transport answers with the minimal chat.completions body shape the OpenAI SDK parses, so these tests pin our request
// building and response mapping, not the providers' behaviour.

// Invented stand-ins, not credentials, and shaped like no provider's keys.
const OPENAI_STORED = 'stored-openai-key-7101';
const DEEPINFRA_STORED = 'stored-deepinfra-key-7102';
const ENV_ONLY = 'env-only-key-7103';

interface Seen {
  url: string;
  auth: string | null;
  body: Record<string, unknown>;
}

function fakeFetch(respond: (seen: Seen) => { status?: number; body: unknown }) {
  const seen: Seen[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const s: Seen = {
      url: String(input),
      auth: new Headers(init?.headers).get('authorization'),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    };
    seen.push(s);
    const r = respond(s);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { seen, impl };
}

const completion = (message: Record<string, unknown>) => ({
  id: 'c1',
  object: 'chat.completion',
  created: 1,
  model: 'm',
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', ...message } }],
});

let tmp: TmpDb | undefined;
afterEach(() => tmp?.cleanup());

/** An enabled `llm` row of the provider with `value` sealed as its api_key, as the admin or the boot seed makes one. */
function storeKey(deps: TestDeps, provider: LlmProvider, value: string): number {
  const row = createIntegration(deps.db, { kind: 'llm', provider, name: `${provider} row`, config: {} });
  setSecret(deps.db, parseSettingsKey(deps.env.SETTINGS_KEY), row.id, 'api_key', value);
  setEnabled(deps.db, row.id, true);
  return row.id;
}

/** Both providers' keys in the store, the env's DeepInfra key a different value, and every text task on OpenAI's gpt-test. */
function setup(respond: Parameters<typeof fakeFetch>[0], o: { keys?: boolean } = {}) {
  const f = fakeFetch(respond);
  const made = makeDeps({ env: testEnv({ DEEPINFRA_API_KEY: ENV_ONLY }) });
  tmp = made.tmp;
  const ids = o.keys === false ? null : { openai: storeKey(made.deps, 'openai', OPENAI_STORED), deepinfra: storeKey(made.deps, 'deepinfra', DEEPINFRA_STORED) };
  saveModelChoices(made.deps.db, { patient_chat: { provider: 'openai', model: 'gpt-test' }, drafting: { provider: 'openai', model: 'gpt-test' } });
  const model = createChatModel(made.deps, { fetch: f.impl });
  return { ...f, model, deps: made.deps, ids };
}

const ask = (task: 'patient_chat' | 'classify' | 'drafting' = 'patient_chat') => ({ task, messages: [{ role: 'user' as const, content: 'a' }] });

describe('createChatModel', () => {
  it("reads the task's model and the stored key at every call", async () => {
    const t = setup(() => ({ body: completion({ content: 'hi' }) }));
    saveModelChoices(t.deps.db, { classify: { provider: 'deepinfra', model: 'meta/invented-8b' } });
    await t.model.complete(ask('patient_chat'));
    await t.model.complete(ask('classify'));
    // The choice is read on every call: a change applies to the next one.
    saveModelChoices(t.deps.db, { patient_chat: { provider: 'deepinfra', model: 'google/invented-lite' } });
    await t.model.complete(ask('patient_chat'));

    expect(t.seen.map((s) => [s.url, s.body.model, s.auth])).toEqual([
      ['https://api.openai.com/v1/chat/completions', 'gpt-test', `Bearer ${OPENAI_STORED}`],
      ['https://api.deepinfra.com/v1/openai/chat/completions', 'meta/invented-8b', `Bearer ${DEEPINFRA_STORED}`],
      ['https://api.deepinfra.com/v1/openai/chat/completions', 'google/invented-lite', `Bearer ${DEEPINFRA_STORED}`],
    ]);
  });

  it('a replaced key is used on the next call', async () => {
    const t = setup(() => ({ body: completion({ content: 'hi' }) }));
    await t.model.complete(ask());
    setSecret(t.deps.db, parseSettingsKey(t.deps.env.SETTINGS_KEY), t.ids!.openai, 'api_key', 'rotated-openai-key-7104');
    await t.model.complete(ask());
    await t.model.complete(ask());
    expect(t.seen.map((s) => s.auth)).toEqual([`Bearer ${OPENAI_STORED}`, 'Bearer rotated-openai-key-7104', 'Bearer rotated-openai-key-7104']);
  });

  it('a provider error never carries the stored key', async () => {
    // The provider quotes back whatever key it was sent, and the env's too.
    const t = setup((s) => ({ status: 401, body: { error: { message: `Incorrect API key provided: ${s.auth?.slice(7)} (env ${ENV_ONLY})`, type: 'invalid_request_error' } } }));
    const failed = await t.model.complete(ask()).then(
      () => null,
      (err: unknown) => err,
    );
    expect(failed).toBeInstanceOf(Error);
    const message = (failed as Error).message;
    expect(message).toContain('Incorrect API key');
    expect(message).not.toContain(OPENAI_STORED);
    expect(message).not.toContain(ENV_ONLY);

    // check answers a class only, so neither key can reach it.
    expect(await t.model.check('deepinfra', 'meta/invented-8b')).toEqual({ ok: false, error: 'unauthorized' });
    expect(t.seen.map((s) => s.auth)).toEqual([`Bearer ${OPENAI_STORED}`, `Bearer ${DEEPINFRA_STORED}`]);
  });

  it('no key throws NoModelKeyError', async () => {
    const t = setup(() => ({ body: completion({ content: 'x' }) }), { keys: false });
    // An env key is no key: only the store counts.
    const none = await t.model.complete(ask()).then(
      () => null,
      (err: unknown) => err,
    );
    expect(none).toBeInstanceOf(NoModelKeyError);
    expect((none as Error).message).toBe('NoModelKeyError');
    // A row turned off, or one whose key was cleared, is no key either.
    const off = storeKey(t.deps, 'openai', OPENAI_STORED);
    setEnabled(t.deps.db, off, false);
    await expect(t.model.complete(ask())).rejects.toBeInstanceOf(NoModelKeyError);
    setEnabled(t.deps.db, off, true);
    clearSecret(t.deps.db, off, 'api_key');
    await expect(t.model.complete(ask())).rejects.toBeInstanceOf(NoModelKeyError);
    await expect(t.model.transcribe(Buffer.from('ogg'), 'audio/ogg')).rejects.toBeInstanceOf(NoModelKeyError);
    expect(await t.model.check('deepinfra', 'm')).toEqual({ ok: false, error: 'NoModelKeyError' });
    expect(t.seen).toHaveLength(0);
  });

  it('explicit provider and model win', async () => {
    const t = setup(() => ({ body: completion({ content: 'x' }) }));
    await t.model.complete({ ...ask(), provider: 'deepinfra', model: 'meta/forced-70b' });
    // One without the other is no override: the task's choice stands.
    await t.model.complete({ ...ask(), provider: 'deepinfra' });
    await t.model.complete({ ...ask(), model: 'meta/forced-70b' });
    expect(t.seen.map((s) => [s.url, s.body.model, s.auth])).toEqual([
      ['https://api.deepinfra.com/v1/openai/chat/completions', 'meta/forced-70b', `Bearer ${DEEPINFRA_STORED}`],
      ['https://api.openai.com/v1/chat/completions', 'gpt-test', `Bearer ${OPENAI_STORED}`],
      ['https://api.openai.com/v1/chat/completions', 'gpt-test', `Bearer ${OPENAI_STORED}`],
    ]);
  });

  it("ready is the task's provider with an enabled row and its key set, read from the store", () => {
    const t = setup(() => ({ body: completion({ content: 'x' }) }), { keys: false });
    saveModelChoices(t.deps.db, { classify: { provider: 'deepinfra', model: 'meta/invented-8b' } });
    expect(t.model.ready('patient_chat')).toBe(false);
    const id = storeKey(t.deps, 'openai', OPENAI_STORED);
    expect(t.model.ready('patient_chat')).toBe(true);
    // The other provider's task is not ready on this key.
    expect(t.model.ready('classify')).toBe(false);
    setEnabled(t.deps.db, id, false);
    expect(t.model.ready('patient_chat')).toBe(false);
    setEnabled(t.deps.db, id, true);
    clearSecret(t.deps.db, id, 'api_key');
    expect(t.model.ready('patient_chat')).toBe(false);
    expect(t.seen).toHaveLength(0);
  });

  it('maps tools, tool calls and tool results both ways', async () => {
    const t = setup(() => ({
      body: completion({
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'srv__find', arguments: '{"q":"marina"}' } }],
      }),
    }));
    const res = await t.model.complete({
      task: 'patient_chat',
      messages: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'u' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'x', name: 'srv__find', arguments: '{}' }] },
        { role: 'tool', tool_call_id: 'x', content: 'result' },
      ],
      tools: [{ name: 'srv__find', description: 'finds', parameters: { type: 'object', properties: {} } }],
    });
    expect(res).toEqual({ content: null, tool_calls: [{ id: 'call_1', name: 'srv__find', arguments: '{"q":"marina"}' }] });
    const body = t.seen[0]!.body as { tools: unknown; messages: { role: string; tool_calls?: unknown }[] };
    expect(body.tools).toEqual([
      { type: 'function', function: { name: 'srv__find', description: 'finds', parameters: { type: 'object', properties: {} } } },
    ]);
    expect(body.messages[2]?.tool_calls).toEqual([{ id: 'x', type: 'function', function: { name: 'srv__find', arguments: '{}' } }]);
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'x', content: 'result' });
  });

  it('check sends one small tool-call request with the given provider and model', async () => {
    const t = setup(() => ({ body: completion({ content: null, tool_calls: [{ id: 'k', type: 'function', function: { name: 'ping', arguments: '{"ok":true}' } }] }) }));
    const res = await t.model.check('deepinfra', 'some/model');
    expect(res.ok).toBe(true);
    expect(t.seen).toHaveLength(1);
    expect(t.seen[0]?.url).toContain('deepinfra.com');
    expect(t.seen[0]?.body.model).toBe('some/model');
    expect(t.seen[0]?.body.max_tokens).toBe(64);
    expect((t.seen[0]?.body.tools as unknown[]).length).toBe(1);
  });

  it('check reports a provider failure without retrying and never echoes the key', async () => {
    const t = setup(() => ({ status: 401, body: { error: { message: `Incorrect API key provided: ${OPENAI_STORED}`, type: 'invalid_request_error' } } }));
    const res = await t.model.check('openai', 'gpt-x');
    expect(res).toEqual({ ok: false, error: 'unauthorized' });
    expect(t.seen).toHaveLength(1);
  });

  it("check answers an error class only, never the provider's message", async () => {
    // Each status's body is the SDK's error JSON with an invented message that quotes the model and the key back, as a
    // provider may. The status alone decides the class.
    const said = (s: Seen) => `Invented provider text 4471 about ${String(s.body.model)} for ${s.auth?.slice(7) ?? ''}`;
    const cases: [number | 'abort', string][] = [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [404, 'model_not_found'],
      [400, 'bad_request'],
      [422, 'bad_request'],
      [429, 'rate_limited'],
      [500, 'unavailable'],
      ['abort', 'timeout'],
    ];
    for (const [answer, expected] of cases) {
      tmp?.cleanup();
      const t = setup((s) => {
        // The transport gives up as fetch does when its signal aborts.
        if (answer === 'abort') throw new DOMException('invented abort 4472', 'AbortError');
        return { status: answer, body: { error: { message: said(s), type: 'invented_error', code: null } } };
      });
      const res = await t.model.check('deepinfra', 'invented/model-4473');
      expect(res, String(answer)).toEqual({ ok: false, error: expected });
      const text = JSON.stringify(res);
      for (const leak of ['Invented provider text', 'invented abort', 'invented/model-4473', DEEPINFRA_STORED]) expect(text, `${answer}: ${leak}`).not.toContain(leak);
      expect(t.seen, String(answer)).toHaveLength(1);
    }
    // No key: the class names it, and nothing is sent.
    tmp?.cleanup();
    const none = setup(() => ({ body: completion({ content: 'x' }) }), { keys: false });
    expect(await none.model.check('deepinfra', 'invented/model-4473')).toEqual({ ok: false, error: 'NoModelKeyError' });
    expect(none.seen).toHaveLength(0);
  });

  it('check fails cleanly when the provider has no API key', async () => {
    const t = setup(() => ({ body: completion({ content: 'x' }) }), { keys: false });
    const res = await t.model.check('deepinfra', 'm');
    expect(res).toEqual({ ok: false, error: 'NoModelKeyError' });
    expect(t.seen).toHaveLength(0);
  });

  // FD-30: the turn sums usage into its trace. The body's usage field is the SDK's CompletionUsage shape (typed by
  // the SDK, not captured traffic: see the note at the top).
  it('maps the usage a provider reports, and leaves it out when none is reported', async () => {
    const t = setup(() => ({ body: { ...completion({ content: 'hi' }), usage: { prompt_tokens: 812, completion_tokens: 64, total_tokens: 876 } } }));
    expect(await t.model.complete(ask())).toEqual({ content: 'hi', tool_calls: [], usage: { input_tokens: 812, output_tokens: 64 } });
    tmp?.cleanup();
    const none = setup(() => ({ body: completion({ content: 'hi' }) }));
    expect(await none.model.complete(ask())).toEqual({ content: 'hi', tool_calls: [] });
  });

  it('complete throws on provider errors', async () => {
    const t = setup(() => ({ status: 400, body: { error: { message: 'bad model' } } }));
    await expect(t.model.complete(ask())).rejects.toThrow(/bad model/);
  });

  it('uses max_completion_tokens for openai and max_tokens for deepinfra', async () => {
    const t = setup(() => ({ body: completion({ content: 'x' }) }));
    await t.model.complete({ ...ask(), max_tokens: 50 });
    await t.model.complete({ ...ask(), max_tokens: 50, provider: 'deepinfra', model: 'm' });
    expect(t.seen[0]?.body.max_completion_tokens).toBe(50);
    expect(t.seen[0]?.body.max_tokens).toBeUndefined();
    expect(t.seen[1]?.body.max_tokens).toBe(50);
  });
});

describe('transcribe (LD-20)', () => {
  // Pins only the request we build; the { text } answer is the SDK's minimal transcription shape,
  // not captured provider traffic. It uses the `transcription` task's provider and model.
  function transcribing() {
    const seen: { url: string; auth: string | null; model: unknown; file: { name: string; type: string; size: number } | null }[] = [];
    const impl = (async (input: string | URL, init?: RequestInit) => {
      // The SDK probes FormData support with a fetch of 'data:,' before the real request.
      if (String(input).startsWith('data:')) return new Response('');
      const form = init?.body instanceof FormData ? init.body : null;
      const file = form?.get('file');
      seen.push({
        url: String(input),
        auth: new Headers(init?.headers).get('authorization'),
        model: form?.get('model') ?? null,
        file: file instanceof File ? { name: file.name, type: file.type, size: file.size } : null,
      });
      return new Response(JSON.stringify({ text: ' Hello, a villa please. ' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const made = makeDeps({ env: testEnv({ DEEPINFRA_API_KEY: ENV_ONLY }) });
    tmp = made.tmp;
    storeKey(made.deps, 'openai', OPENAI_STORED);
    storeKey(made.deps, 'deepinfra', DEEPINFRA_STORED);
    return { seen, model: createChatModel(made.deps, { fetch: impl }), deps: made.deps };
  }

  it('sends the audio to the provider in use with its Whisper model, and returns the trimmed text', async () => {
    const t = transcribing();
    // The default choice: DeepInfra's Whisper.
    const text = await t.model.transcribe(Buffer.from('OggS-bytes'), 'audio/ogg; codecs=opus');
    expect(text).toBe('Hello, a villa please.');
    expect(t.seen).toEqual([
      {
        url: 'https://api.deepinfra.com/v1/openai/audio/transcriptions',
        auth: `Bearer ${DEEPINFRA_STORED}`,
        model: 'openai/whisper-large-v3-turbo',
        file: { name: 'voice.ogg', type: 'audio/ogg; codecs=opus', size: 10 },
      },
    ]);
  });

  it('on OpenAI uses whisper-1, and names an m4a upload so the format is recognised', async () => {
    const t = transcribing();
    saveModelChoices(t.deps.db, { transcription: { provider: 'openai', model: 'whisper-1' } });
    await t.model.transcribe(Buffer.from('m4a'), 'audio/mp4');
    expect(t.seen[0]).toMatchObject({ url: 'https://api.openai.com/v1/audio/transcriptions', auth: `Bearer ${OPENAI_STORED}`, model: 'whisper-1', file: { name: 'voice.m4a' } });
  });
});
