import OpenAI, { toFile } from 'openai';
import type {
  ChatMessage,
  ChatModel,
  ChatRequest,
  ChatResponse,
  CheckResult,
  LlmErrorClass,
  LlmProvider,
  ToolDef,
} from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { realNowMs } from '../lib/clock.js';
import { envLlmKeys, llmKeyFor } from './keys.js';
import { getModelChoices, providerReady } from './models.js';

export { TRANSCRIBE_MODELS } from './models.js';

export const DEEPINFRA_BASE_URL = 'https://api.deepinfra.com/v1/openai';

/** The call's provider has no enabled key in the store. The message is the class name only. */
export class NoModelKeyError extends Error {
  override name = 'NoModelKeyError';
  constructor() {
    super('NoModelKeyError');
  }
}

/**
 * A model call's failure as its class: the provider's status, the SDK's timeout and abort, or no key. The provider's
 * message may quote the key or the model back, so anything that reaches the screen carries this, never the message.
 */
export function llmErrorClass(err: unknown): LlmErrorClass {
  if (err instanceof NoModelKeyError) return 'NoModelKeyError';
  if (err instanceof OpenAI.APIConnectionTimeoutError || err instanceof OpenAI.APIUserAbortError) return 'timeout';
  if (err instanceof OpenAI.APIError) {
    if (err.status === 401 || err.status === 403) return 'unauthorized';
    if (err.status === 404) return 'model_not_found';
    if (err.status === 400 || err.status === 422) return 'bad_request';
    if (err.status === 429) return 'rate_limited';
  }
  return 'unavailable';
}

// The SDK sends a file name; providers read the format from its extension.
function audioFileName(mime: string): string {
  const type = mime.split(';')[0]!.trim().toLowerCase();
  const ext: Record<string, string> = {
    'audio/ogg': 'ogg',
    'audio/opus': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'm4a',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/webm': 'webm',
  };
  return `voice.${ext[type] ?? 'ogg'}`;
}

export interface ChatModelOptions {
  /** transport seam for tests; passed straight to the OpenAI SDK */
  fetch?: typeof globalThis.fetch;
}

type SdkMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type SdkTool = OpenAI.Chat.Completions.ChatCompletionTool;

function toSdkMessages(messages: ChatMessage[]): SdkMessage[] {
  return messages.map((m): SdkMessage => {
    if (m.role === 'assistant') {
      return {
        role: 'assistant',
        content: m.content,
        ...(m.tool_calls?.length
          ? { tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments } })) }
          : {}),
      };
    }
    return m;
  });
}

function toSdkTools(tools: ToolDef[]): SdkTool[] {
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

const PING_TOOL: ToolDef = {
  name: 'ping',
  description: 'Reply to the health check.',
  parameters: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
};

export function createChatModel(deps: AppDeps, opts: ChatModelOptions = {}): ChatModel {
  const settingsKey = parseSettingsKey(deps.env.SETTINGS_KEY);
  // One client per provider, for the key revision it was built with: a replaced key builds a new one, and a call in
  // flight keeps the client (and the key) it started with.
  const clients = new Map<LlmProvider, { revision: string; client: OpenAI }>();

  /** The provider's stored key, read on every call, and its client. NoModelKeyError when none is enabled. */
  function clientFor(provider: LlmProvider): { client: OpenAI; key: string } {
    const stored = llmKeyFor(deps.db, settingsKey, provider);
    if (stored === null) throw new NoModelKeyError();
    const cached = clients.get(provider);
    if (cached?.revision === stored.revision) return { client: cached.client, key: stored.value };
    const client = new OpenAI({
      apiKey: stored.value,
      ...(provider === 'deepinfra' ? { baseURL: DEEPINFRA_BASE_URL } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      timeout: 60_000,
    });
    clients.set(provider, { revision: stored.revision, client });
    return { client, key: stored.value };
  }

  // SDK errors can quote the key back ("Incorrect API key provided: sk-..."): the stored key the call used, and the env
  // keys the store was seeded from.
  function scrub(err: unknown, used: string | null): string {
    let out = err instanceof Error ? err.message : String(err);
    for (const key of [used, ...envLlmKeys(deps.env)]) {
      if (key) out = out.split(key).join('[redacted]');
    }
    return out.slice(0, 300);
  }

  /** The call's provider and model: both given win (check, a forced comparison); else the task's, read now. */
  function choiceFor(req: ChatRequest): { provider: LlmProvider; model: string } {
    if (req.provider && req.model) return { provider: req.provider, model: req.model };
    return getModelChoices(deps.db)[req.task];
  }

  /** `used` is set as soon as the key is read, so the caller's scrub covers it. */
  async function run(req: ChatRequest, used: { key: string | null }, maxRetries?: number): Promise<ChatResponse> {
    const { provider, model } = choiceFor(req);
    const { client, key } = clientFor(provider);
    used.key = key;
    const params = {
      model,
      messages: toSdkMessages(req.messages),
      ...(req.tools?.length ? { tools: toSdkTools(req.tools) } : {}),
      // OpenAI's newer models reject max_tokens; DeepInfra still expects it.
      ...(req.max_tokens ? (provider === 'openai' ? { max_completion_tokens: req.max_tokens } : { max_tokens: req.max_tokens }) : {}),
    };
    const completion = await client.chat.completions.create(params, {
      ...(req.signal ? { signal: req.signal } : {}),
      ...(maxRetries !== undefined ? { maxRetries } : {}),
    });
    const message = completion.choices[0]?.message;
    if (!message) throw new Error('The model returned no choices');
    const tool_calls = (message.tool_calls ?? []).flatMap((c) =>
      c.type === 'function' ? [{ id: c.id, name: c.function.name, arguments: c.function.arguments }] : [],
    );
    const usage = completion.usage;
    return { content: message.content ?? null, tool_calls, ...(usage ? { usage: { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens } } : {}) };
  }

  return {
    async complete(req) {
      const used = { key: null as string | null };
      try {
        return await run(req, used);
      } catch (err) {
        if (err instanceof NoModelKeyError) throw err;
        throw new Error(scrub(err, used.key));
      }
    },

    async transcribe(audio, mime, signal) {
      const { provider, model } = getModelChoices(deps.db).transcription;
      let used: string | null = null;
      try {
        const { client, key } = clientFor(provider);
        used = key;
        const res = await client.audio.transcriptions.create(
          { file: await toFile(audio, audioFileName(mime), { type: mime }), model },
          signal ? { signal } : {},
        );
        return res.text.trim();
      } catch (err) {
        if (err instanceof NoModelKeyError) throw err;
        throw new Error(scrub(err, used));
      }
    },

    async check(provider, model): Promise<CheckResult> {
      const started = realNowMs();
      const used = { key: null as string | null };
      try {
        await run(
          {
            task: 'classify',
            provider,
            model,
            messages: [{ role: 'user', content: 'Health check: call the ping tool with ok=true.' }],
            tools: [PING_TOOL],
            max_tokens: 64,
          },
          used,
          0,
        );
        return { ok: true, latency_ms: realNowMs() - started };
      } catch (err) {
        return { ok: false, error: llmErrorClass(err) };
      }
    },

    ready(task) {
      return providerReady(deps.db, getModelChoices(deps.db)[task].provider);
    },
  };
}
