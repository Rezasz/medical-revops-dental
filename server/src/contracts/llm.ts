// Chat-model types: tool definitions, requests and responses, and the model itself.

export type LlmProvider = 'openai' | 'deepinfra';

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
  messages: ChatMessage[];
  tools?: ToolDef[];
  signal?: AbortSignal;
  /** overrides for Check; normally read from settings on every call */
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

export type CheckResult = { ok: true; latency_ms: number } | { ok: false; error: string };

export interface ChatModel {
  /** Throws on provider errors. */
  complete(req: ChatRequest): Promise<ChatResponse>;
  /** Sends one small tool-call request with the given provider/model. */
  check(provider: LlmProvider, model: string): Promise<CheckResult>;
  /** Speech to text with the provider in use (LD-20). Throws on provider errors or no transcriber. */
  transcribe(audio: Buffer, mime: string, signal?: AbortSignal): Promise<string>;
}
