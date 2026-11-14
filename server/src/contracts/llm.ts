// Chat-model types: tool definitions, requests and responses, and the model itself.

export type LlmProvider = 'openai' | 'deepinfra';

/** What a model call is for (FD-83): each task has its own provider and model, chosen on the Integrations screen. */
export const MODEL_TASKS = ['patient_chat', 'voice_chat', 'classify', 'drafting', 'copilot', 'transcription', 'review_reply', 'content_generate', 'content_series'] as const;
export type ModelTask = (typeof MODEL_TASKS)[number];

/** A task's model: model is 1–120 characters of ^[A-Za-z0-9._:/-]+$. */
export interface ModelChoice {
  provider: LlmProvider;
  model: string;
}
/** A choice with the name the screens show (FD-105's comparison picks from these). */
export type ModelOption = ModelChoice & { label: string };
export type ModelChoices = Record<ModelTask, ModelChoice>;

export interface ToolDef {
  /** MCP tools are named {server}__{tool} */
  name: string;
  description: string;
  /** JSON Schema object for the arguments */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** raw JSON string as produced by the model */
  arguments: string;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ChatRequest {
  /** picks the provider and model, read from the store on every call */
  task: ModelTask;
  messages: ChatMessage[];
  tools?: ToolDef[];
  signal?: AbortSignal;
  /** both together win over the task's choice: only check() and a forced model comparison pass them */
  provider?: LlmProvider;
  model?: string;
  max_tokens?: number;
}

export interface ChatResponse {
  content: string | null;
  tool_calls: ToolCall[];
  /** the call's tokens, when the provider's API reports them */
  usage?: { input_tokens: number; output_tokens: number };
}

/** A model call's failure as a class the screen names in words (FD-83): never the provider's message. */
export type LlmErrorClass = 'unauthorized' | 'model_not_found' | 'bad_request' | 'rate_limited' | 'timeout' | 'unavailable' | 'NoModelKeyError';

export type CheckResult = { ok: true; latency_ms: number } | { ok: false; error: LlmErrorClass };

export interface ChatModel {
  /** Throws on provider errors. */
  complete(req: ChatRequest): Promise<ChatResponse>;
  /** Sends one small tool-call request with the given provider/model. */
  check(provider: LlmProvider, model: string): Promise<CheckResult>;
  /** Speech to text with the `transcription` task's provider and model (LD-20). Throws on provider errors or no key. */
  transcribe(audio: Buffer, mime: string, signal?: AbortSignal): Promise<string>;
  /** The task's provider has an enabled LLM row with its api_key set. Reads the store only, never the network. */
  ready(task: ModelTask): boolean;
}
