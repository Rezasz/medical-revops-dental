// The admin playground: the connectors' read tools, calling one, transcribing audio.

import type { ConnectorStatus } from './connectors.js';
import type { LlmProvider, ToolDef } from './llm.js';

/** Admin playground: connector status by role, and the read tools of each role with an enabled connector. */
export interface PlaygroundToolsResponse {
  llm_provider: LlmProvider;
  llm_model: string;
  connectors: ConnectorStatus[];
  /** named <role>__<tool>, with the tool's input JSON schema as parameters; write tools are never listed */
  tools: ToolDef[];
}

export interface PlaygroundCallRequest {
  /** <role>__<tool>, one of PlaygroundToolsResponse.tools */
  name: string;
  arguments: Record<string, unknown>;
}

/** `result` is the tool's output as JSON, parsed by the role contract; `error` is a connector error code. */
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
