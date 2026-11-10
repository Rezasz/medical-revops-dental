// The AI engine, the handover to an agent and the playbook test chat.

import type { Actor } from './common.js';
import type { Category, PlaybookInput } from './playbooks.js';

export interface TestChatTurn {
  role: 'lead' | 'ai';
  text: string;
}

export interface TestChatToolCall {
  name: string;
  arguments: unknown;
  result: string;
}

export interface TestChatRequest {
  /** unsaved playbook edits; omitted → the saved playbook */
  playbook?: PlaybookInput;
  /** conversation so far, ending with the lead's newest message */
  transcript: TestChatTurn[];
  /** fields collected so far in this test session */
  collected?: Record<string, string>;
}

export interface TestChatResponse {
  transcript: TestChatTurn[];
  tool_calls: TestChatToolCall[];
  collected: Record<string, string>;
  qualified: boolean;
  error: string | null;
}

export interface AiEngine {
  /** Called once per debounced burst of lead messages. Decides itself whether it may reply. */
  onLeadMessages(leadId: number): Promise<void>;
  /** Real model + MCP tools, no WhatsApp or database writes. */
  testChat(category: Category, req: TestChatRequest): Promise<TestChatResponse>;
}

export type HandoverResult =
  | { outcome: 'assigned'; agent_id: number }
  | { outcome: 'needs_agent' }
  | { outcome: 'error'; error: string };

export type AssignResult = { ok: true } | { ok: false; error: string };

export interface Handover {
  /** Called after the AI set status qualified. Assigns (portal match / round-robin) or sets needs_agent. */
  onQualified(leadId: number): Promise<HandoverResult>;
  /** Sends both handover messages, sets handed_over + agent, last_assigned_at, pauses the AI. */
  assign(leadId: number, agentId: number, actor: Actor): Promise<AssignResult>;
}
