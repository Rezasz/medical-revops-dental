// MCP property tools and their status.

import type { ToolDef } from './llm.js';

export interface McpServerStatus {
  name: string;
  connected: boolean;
  tool_count: number;
  error: string | null;
}

/** MCP property tools (spec §8). */
export interface PropertyTools {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Tools of every connected server, named {server}__{tool}. */
  list(): ToolDef[];
  /** Calls a tool; result text truncated to 8000 chars. Throws on MCP errors. */
  call(name: string, args: unknown, signal?: AbortSignal): Promise<string>;
  /**
   * Calls a tool for its data (LD-23): the structuredContent, a list unwrapped from {result}, else the text
   * parsed as JSON. Not truncated: for screens, never for the AI. Throws on MCP errors and on text that is not JSON.
   */
  callJson(name: string, args: unknown, signal?: AbortSignal): Promise<unknown>;
  status(): McpServerStatus[];
}
