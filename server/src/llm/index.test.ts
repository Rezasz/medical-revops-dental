import { afterEach, describe, expect, it } from 'vitest';
import { setSetting } from '../db/index.js';
import { makeDeps, testEnv, type TmpDb } from '../../test/helpers.js';
import { createChatModel } from './index.js';

// No captured provider traffic exists yet: the fake transport answers with the minimal
// chat.completions body shape the OpenAI SDK parses, so these tests pin our request building
// and response mapping, not the providers' behaviour.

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

function setup(respond: Parameters<typeof fakeFetch>[0], env = {}) {
  const f = fakeFetch(respond);
  const made = makeDeps({ env: testEnv(env) });
  tmp = made.tmp;
  const model = createChatModel(made.deps, { fetch: f.impl });
  return { ...f, model, deps: made.deps };
}

describe('createChatModel', () => {
  it('reads provider and model from settings on every call', async () => {
    const t = setup(() => ({ body: completion({ content: 'hi' }) }));
    await t.model.complete({ messages: [{ role: 'user', content: 'a' }] });
    setSetting(t.deps.db, 'llm_provider', 'deepinfra');
    setSetting(t.deps.db, 'llm_model', 'meta/llama');
    await t.model.complete({ messages: [{ role: 'user', content: 'b' }] });

    expect(t.seen).toHaveLength(2);
    expect(t.seen[0]?.url).toContain('api.openai.com');
    expect(t.seen[0]?.body.model).toBe('gpt-test');
    expect(t.seen[0]?.auth).toBe('Bearer sk-test');
    expect(t.seen[1]?.url).toBe('https://api.deepinfra.com/v1/openai/chat/completions');
    expect(t.seen[1]?.body.model).toBe('meta/llama');
    expect(t.seen[1]?.auth).toBe('Bearer di-test');
  });

  it('maps tools, tool calls and tool results both ways', async () => {
    const t = setup(() => ({
      body: completion({
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'srv__find', arguments: '{"q":"marina"}' } }],
      }),
    }));
    const res = await t.model.complete({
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
    const t = setup(() => ({ status: 401, body: { error: { message: 'Incorrect API key provided: sk-test', type: 'invalid_request_error' } } }));
    const res = await t.model.check('openai', 'gpt-x');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('Incorrect API key');
      expect(res.error).not.toContain('sk-test');
    }
    expect(t.seen).toHaveLength(1);
  });

  it('check fails cleanly when the provider has no API key', async () => {
    const t = setup(() => ({ body: completion({ content: 'x' }) }), { DEEPINFRA_API_KEY: undefined });
    const res = await t.model.check('deepinfra', 'm');
    expect(res).toEqual({ ok: false, error: 'No API key configured for deepinfra' });
    expect(t.seen).toHaveLength(0);
  });

  // FD-30: the turn sums usage into its trace. The body's usage field is the SDK's CompletionUsage shape (typed by
  // the SDK, not captured traffic: see the note at the top).
  it('maps the usage a provider reports, and leaves it out when none is reported', async () => {
    const t = setup(() => ({ body: { ...completion({ content: 'hi' }), usage: { prompt_tokens: 812, completion_tokens: 64, total_tokens: 876 } } }));
    expect(await t.model.complete({ messages: [{ role: 'user', content: 'a' }] })).toEqual({ content: 'hi', tool_calls: [], usage: { input_tokens: 812, output_tokens: 64 } });
    const none = setup(() => ({ body: completion({ content: 'hi' }) }));
    expect(await none.model.complete({ messages: [{ role: 'user', content: 'a' }] })).toEqual({ content: 'hi', tool_calls: [] });
  });

  it('complete throws on provider errors', async () => {
    const t = setup(() => ({ status: 400, body: { error: { message: 'bad model' } } }));
    await expect(t.model.complete({ messages: [{ role: 'user', content: 'a' }] })).rejects.toThrow(/bad model/);
  });

  it('uses max_completion_tokens for openai and max_tokens for deepinfra', async () => {
    const t = setup(() => ({ body: completion({ content: 'x' }) }));
    await t.model.complete({ messages: [{ role: 'user', content: 'a' }], max_tokens: 50 });
    await t.model.complete({ messages: [{ role: 'user', content: 'a' }], max_tokens: 50, provider: 'deepinfra', model: 'm' });
    expect(t.seen[0]?.body.max_completion_tokens).toBe(50);
    expect(t.seen[0]?.body.max_tokens).toBeUndefined();
    expect(t.seen[1]?.body.max_tokens).toBe(50);
  });
});

describe('transcribe (LD-20)', () => {
  // Pins only the request we build; the { text } answer is the SDK's minimal transcription shape,
  // not captured provider traffic. The live check is the Playground's voice-note card.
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
    const made = makeDeps({ env: testEnv({ DEEPINFRA_API_KEY: 'di-test-key' }) });
    tmp = made.tmp;
    return { seen, model: createChatModel(made.deps, { fetch: impl }), deps: made.deps };
  }

  it('sends the audio to the provider in use with its Whisper model, and returns the trimmed text', async () => {
    const t = transcribing();
    setSetting(t.deps.db, 'llm_provider', 'deepinfra');
    const text = await t.model.transcribe(Buffer.from('OggS-bytes'), 'audio/ogg; codecs=opus');
    expect(text).toBe('Hello, a villa please.');
    expect(t.seen).toEqual([
      {
        url: 'https://api.deepinfra.com/v1/openai/audio/transcriptions',
        auth: 'Bearer di-test-key',
        model: 'openai/whisper-large-v3-turbo',
        file: { name: 'voice.ogg', type: 'audio/ogg; codecs=opus', size: 10 },
      },
    ]);
  });

  it('on OpenAI uses whisper-1, and names an m4a upload so the format is recognised', async () => {
    const t = transcribing();
    await t.model.transcribe(Buffer.from('m4a'), 'audio/mp4');
    expect(t.seen[0]).toMatchObject({ url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1', file: { name: 'voice.m4a' } });
  });
});
