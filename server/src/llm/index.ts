import OpenAI from 'openai';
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

export const DEEPINFRA_BASE_URL = 'https://api.deepinfra.com/v1/openai';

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
    return { content: message.content ?? null, tool_calls };
  }

  return {
    async complete(req) {
      try {
        return await run(req);
      } catch (err) {
        throw new Error(scrub(err));
      }
    },

    async check(provider, model): Promise<CheckResult> {
      const started = Date.now();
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
        return { ok: true, latency_ms: Date.now() - started };
      } catch (err) {
        return { ok: false, error: scrub(err) };
      }
    },
  };
}
