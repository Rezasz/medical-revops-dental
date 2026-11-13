import OpenAI, { toFile } from 'openai';
import type {
  ChatMessage,
  ChatModel,
  ChatRequest,
  ChatResponse,
  CheckResult,
  LlmProvider,
  ToolDef,
} from '../contracts.js';
import { getSettings } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { realNowMs } from '../lib/clock.js';

/** "An LLM key is set": the configured provider's key. FD-83 replaces this (the keys move into the store), as FD-48's and FD-55's. */
export const llmKeySet = (deps: AppDeps): boolean => Boolean(getSettings(deps.db).llm_provider === 'openai' ? deps.env.OPENAI_API_KEY : deps.env.DEEPINFRA_API_KEY);

export const DEEPINFRA_BASE_URL = 'https://api.deepinfra.com/v1/openai';

/** Speech-to-text model per provider: the transcriber follows the chat provider in use. */
export const TRANSCRIBE_MODELS: Record<LlmProvider, string> = {
  openai: 'whisper-1',
  deepinfra: 'openai/whisper-large-v3-turbo',
};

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
  const clients = new Map<LlmProvider, OpenAI>();

  function keyFor(provider: LlmProvider): string | undefined {
    return provider === 'openai' ? deps.env.OPENAI_API_KEY : deps.env.DEEPINFRA_API_KEY;
  }

  function clientFor(provider: LlmProvider): OpenAI {
    const key = keyFor(provider);
    if (!key) throw new Error(`No API key configured for ${provider}`);
    let client = clients.get(provider);
    if (!client) {
      client = new OpenAI({
        apiKey: key,
        ...(provider === 'deepinfra' ? { baseURL: DEEPINFRA_BASE_URL } : {}),
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        timeout: 60_000,
      });
      clients.set(provider, client);
    }
    return client;
  }

  // SDK errors can quote the key back ("Incorrect API key provided: sk-...").
  function scrub(err: unknown): string {
    let out = err instanceof Error ? err.message : String(err);
    for (const key of [deps.env.OPENAI_API_KEY, deps.env.DEEPINFRA_API_KEY]) {
      if (key) out = out.split(key).join('[redacted]');
    }
    return out.slice(0, 300);
  }

  async function run(req: ChatRequest, maxRetries?: number): Promise<ChatResponse> {
    // Settings are read on every call so a provider switch applies to the next message.
    const settings = getSettings(deps.db);
    const provider = req.provider ?? settings.llm_provider;
    const model = req.model ?? settings.llm_model;
    const client = clientFor(provider);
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
      try {
        return await run(req);
      } catch (err) {
        throw new Error(scrub(err));
      }
    },

    async transcribe(audio, mime, signal) {
      const provider = getSettings(deps.db).llm_provider;
      try {
        const res = await clientFor(provider).audio.transcriptions.create(
          { file: await toFile(audio, audioFileName(mime), { type: mime }), model: TRANSCRIBE_MODELS[provider] },
          signal ? { signal } : {},
        );
        return res.text.trim();
      } catch (err) {
        throw new Error(scrub(err));
      }
    },

    async check(provider, model): Promise<CheckResult> {
      const started = realNowMs();
      try {
        await run(
          {
            provider,
            model,
            messages: [{ role: 'user', content: 'Health check: call the ping tool with ok=true.' }],
            tools: [PING_TOOL],
            max_tokens: 64,
          },
          0,
        );
        return { ok: true, latency_ms: realNowMs() - started };
      } catch (err) {
        return { ok: false, error: scrub(err) };
      }
    },
  };
}
