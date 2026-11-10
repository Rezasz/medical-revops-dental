// The admin playground: the tools the AI is offered, calling one, transcribing audio.

import type { McpServerStatus } from './tools.js';
import type { LlmProvider, ToolDef } from './llm.js';

/** Admin playground (LD-16): the tools the AI is offered, after the MCP_TOOLS allowlist. */
export interface PlaygroundToolsResponse {
  llm_provider: LlmProvider;
  llm_model: string;
  servers: McpServerStatus[];
  tools: ToolDef[];
}

export interface PlaygroundCallRequest {
  /** {server}__{tool}, one of PlaygroundToolsResponse.tools */
  name: string;
  arguments: Record<string, unknown>;
}

export type PlaygroundCallResponse = { ok: true; result: string; ms: number } | { ok: false; error: string; ms: number };

export interface PlaygroundTranscribeRequest {
  /** base64 of the audio file */
  audio_base64: string;
  mime: string;
}

export type PlaygroundTranscribeResponse = { ok: true; text: string; ms: number } | { ok: false; error: string; ms: number };

export interface PlaygroundApi {
  'GET /api/playground/tools': { res: PlaygroundToolsResponse };
  'POST /api/playground/tools/call': { body: PlaygroundCallRequest; res: PlaygroundCallResponse };
  'POST /api/playground/transcribe': { body: PlaygroundTranscribeRequest; res: PlaygroundTranscribeResponse };
}

export const PLAYGROUND_ROUTES = [
  'GET /api/playground/tools',
  'POST /api/playground/tools/call',
  'POST /api/playground/transcribe',
] as const satisfies readonly (keyof PlaygroundApi)[];
