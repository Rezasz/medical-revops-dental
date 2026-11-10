// Leads: the record, its messages and events, and the inbox API.

import type { Agent } from './agents.js';
import type { Actor, IsoTime } from './common.js';
import type { Category, PlaybookField } from './playbooks.js';

export const SOURCES = ['bayut', 'propertyfinder', 'whatsapp'] as const;
export type LeadSource = (typeof SOURCES)[number];
export type PortalSource = Exclude<LeadSource, 'whatsapp'>;

export const LEAD_STATUSES = [
  'new',
  'chatting',
  'qualified',
  'needs_agent',
  'handed_over',
  'contacted',
  'viewing',
  'won',
  'lost',
  'personal',
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Statuses an agent may set on their own lead (spec §5). */
export const AGENT_SETTABLE_STATUSES = ['contacted', 'viewing', 'won', 'lost'] as const;
export type AgentSettableStatus = (typeof AGENT_SETTABLE_STATUSES)[number];

/** A lead with one of these statuses is never joined by a new inbound message (spec §6). */
export const CLOSED_STATUSES = ['won', 'lost', 'personal'] as const;

/** Statuses in which a lead counts as "currently assigned" to its agent (agent observer, My leads). */
export const ASSIGNED_STATUSES = ['handed_over', 'contacted', 'viewing'] as const;

export type MessageAuthor = 'lead' | 'ai' | 'admin' | 'agent' | 'system';
export type MessageDirection = 'in' | 'out';
export type LeadEventType = 'created' | 'status' | 'assigned' | 'ai_paused' | 'ai_resumed';

/**
 * attention_reason is free text that always starts with one of these kinds, e.g.
 * "ai_error: timeout after 60s". Non-null means the lead shows "Needs you".
 */
export type AttentionKind = 'ai_error' | 'mcp_error' | 'handover_to_admin' | 'not_on_whatsapp';

/** ai_paused_until value used after a handover: the AI stays off until the admin resumes it. */
export const AI_PAUSE_FOREVER = '9999-12-31T00:00:00.000Z';

export interface Lead {
  id: number;
  source: LeadSource;
  /** portal lead id; for whatsapp leads the E.164 phone plus creation time */
  external_id: string;
  name: string | null;
  phone: string;
  email: string | null;
  category: Category | null;
  status: LeadStatus;
  attention_reason: string | null;
  collected: Record<string, string>;
  summary: string | null;
  listing_ref: string | null;
  portal_agent_ref: string | null;
  agent_id: number | null;
  opening_sent_at: IsoTime | null;
  ai_paused_until: IsoTime | null;
  /** made up to show the app (LD-26): never sent to WhatsApp or push, left out of reports */
  demo: boolean;
  created_at: IsoTime;
  updated_at: IsoTime;
  // raw_payload is stored but never leaves the server.
}

export interface Message {
  id: number;
  lead_id: number;
  direction: MessageDirection;
  author: MessageAuthor;
  /** set when the message came through an agent's own WhatsApp (agent observer) */
  agent_id: number | null;
  text: string;
  wa_message_id: string | null;
  created_at: IsoTime;
}

export interface LeadEvent {
  id: number;
  lead_id: number;
  type: LeadEventType;
  from_status: LeadStatus | null;
  to_status: LeadStatus | null;
  agent_id: number | null;
  actor: Actor;
  created_at: IsoTime;
}

export interface LeadListQuery {
  category?: Category;
  status?: LeadStatus;
  source?: LeadSource;
  /** "1" → only needs_agent */
  needs_agent?: '1';
  /** "1" → only leads with attention_reason */
  attention?: '1';
  /** name or phone substring */
  q?: string;
}

export interface LeadListItem extends Lead {
  agent_name: string | null;
  last_message_text: string | null;
  last_message_at: IsoTime | null;
  ai_paused: boolean;
}

export interface LeadDetail {
  lead: Lead;
  /** oldest first; includes agent-chat messages (agent_id set) */
  messages: Message[];
  /** the playbook fields of the lead's category, for showing collected/missing */
  fields: PlaybookField[];
  agent: Pick<Agent, 'id' | 'first_name' | 'last_name' | 'whatsapp'> | null;
  ai_paused: boolean;
}

export interface AssignRequest {
  agent_id: number;
}

export interface SendAsAdminRequest {
  text: string;
}

export interface SetStatusRequest {
  status: AgentSettableStatus;
}

export interface LeadsApi {
  'GET /api/leads': { query: LeadListQuery; res: LeadListItem[] };
  'GET /api/leads/:id': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/pause-ai': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/resume-ai': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/assign': { params: { id: string }; body: AssignRequest; res: LeadDetail };
  'POST /api/leads/:id/messages': { params: { id: string }; body: SendAsAdminRequest; res: LeadDetail };
  'POST /api/leads/:id/personal': { params: { id: string }; res: LeadDetail };
  'POST /api/leads/:id/status': { params: { id: string }; body: SetStatusRequest; res: LeadDetail };
}

export const LEADS_ROUTES = [
  'GET /api/leads',
  'GET /api/leads/:id',
  'POST /api/leads/:id/pause-ai',
  'POST /api/leads/:id/resume-ai',
  'POST /api/leads/:id/assign',
  'POST /api/leads/:id/messages',
  'POST /api/leads/:id/personal',
  'POST /api/leads/:id/status',
] as const satisfies readonly (keyof LeadsApi)[];
