// Agents (the people leads are handed to): the record, input and PIN issuing.

import type { IsoTime } from './common.js';
import type { Category } from './playbooks.js';

export interface Agent {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  /** E.164, unique */
  whatsapp: string;
  categories: Category[];
  active: boolean;
  last_assigned_at: IsoTime | null;
  created_at: IsoTime;
  /** true when 3 lockouts in 24 h voided the PIN (admin must send a new one) or no PIN was ever issued */
  pin_void: boolean;
  /** set while the agent is locked out after 5 wrong PINs */
  pin_locked_until: IsoTime | null;
  /** a made-up agent for showing Reports (LD-28): read-only, never sent to or picked for a lead */
  demo: boolean;
}

export type PinIssueResult =
  | { ok: true }
  | { ok: false; error: 'whatsapp_not_linked' | 'send_failed' | 'agent_not_found' | 'agent_demo' };

export interface AgentPins {
  /** New random PIN, bcrypt-hashed, sent from the business number. Never returned. */
  issuePin(agentId: number): Promise<PinIssueResult>;
}

export interface AgentInput {
  first_name: string;
  last_name: string;
  email: string | null;
  whatsapp: string;
  categories: Category[];
  active: boolean;
}

export interface CreateAgentResponse {
  agent: Agent;
  pin: PinIssueResult;
}

export interface AgentsApi {
  'GET /api/agents': { res: Agent[] };
  'POST /api/agents': { body: AgentInput; res: CreateAgentResponse };
  'PATCH /api/agents/:id': { params: { id: string }; body: Partial<AgentInput>; res: Agent };
  'POST /api/agents/:id/pin': { params: { id: string }; res: PinIssueResult };
}

export const AGENTS_ROUTES = [
  'GET /api/agents',
  'POST /api/agents',
  'PATCH /api/agents/:id',
  'POST /api/agents/:id/pin',
] as const satisfies readonly (keyof AgentsApi)[];
