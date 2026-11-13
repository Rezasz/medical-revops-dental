// The send gate (spec §6.3 "One send gate", §6.12): what a send asks for and what the gate decided, and the admin
// routes of its controls (the "Pause all outreach" kill switch, the batch caps and the demo WhatsApp allowlist).

import type { SendContent } from '../channels/types.js';
import type { ChannelErrorCode } from './channels.js';
import type { IsoTime } from './common.js';
import type { Channel, ConversationActor, MessageRow } from './conversations.js';

/** Highest first: spec §6.3's five, plus FD-44's three. A waitlist offer may take a lower priority's day. */
export const OUTREACH_PRIORITIES = ['waitlist_offer', 'speed_to_lead', 'treatment', 'recall', 'no_show', 'balance', 'reactivation', 'review'] as const;
export type OutreachPriority = (typeof OUTREACH_PRIORITIES)[number];

/** Why the gate refused a send, in the order its rules are checked. */
export const BLOCK_REASONS = [
  'invalid_address',
  'no_channel',
  'call_state',
  'not_allowlisted',
  'opted_out',
  'paused',
  'outside_window',
  'reply_cap',
  'daily_cap',
  'weekly_cap',
  'batch_cap',
] as const;
export type BlockReason = (typeof BLOCK_REASONS)[number];

export interface GateRequest {
  conversationId: number;
  content: SendContent;
  author: ConversationActor;
  kind: 'reply' | 'proactive';
  /** required when author.kind is 'workflow', whose kind is always 'proactive' (a workflow never replies) */
  workflow?: { key: string; priority: OutreachPriority };
  /** idempotency: a repeat returns the first decision and sends nothing */
  client_ref?: string;
}

export type GateDecision =
  | { outcome: 'sent'; message: MessageRow }
  | { outcome: 'failed'; message: MessageRow; error: ChannelErrorCode }
  | { outcome: 'blocked'; reason: BlockReason; message: MessageRow | null; next_window_at: IsoTime | null };

export interface DemoAllowlistEntry {
  /** E.164 */
  phone: string;
  label: string;
  added_at: IsoTime;
}

export interface GateSettingsView {
  outreach_paused: boolean;
  /** workflow key → daily cap; a workflow not listed has the default of 50 */
  batch_caps: Record<string, number>;
  allowlist: DemoAllowlistEntry[];
}

/** Why an inbound message was dropped before anything was stored (FD-22). */
export type DropReason = 'not_allowlisted';

/** One practice day's count of dropped inbound messages for a channel and reason: no number, name or content. */
export interface InboundDropDay {
  /** YYYY-MM-DD, practice time */
  day: string;
  channel: Channel;
  reason: DropReason;
  count: number;
}

export interface GateApi {
  'GET /api/gate': { res: GateSettingsView };
  'POST /api/gate/outreach/pause': { res: GateSettingsView };
  'POST /api/gate/outreach/resume': { res: GateSettingsView };
  'POST /api/gate/demo-allowlist': { body: { phone: string; label: string }; res: GateSettingsView };
  'DELETE /api/gate/demo-allowlist/:phone': { params: { phone: string }; res: GateSettingsView };
  'GET /api/gate/drops': { res: { days: InboundDropDay[] } };
}

export const GATE_ROUTES = [
  'GET /api/gate',
  'POST /api/gate/outreach/pause',
  'POST /api/gate/outreach/resume',
  'POST /api/gate/demo-allowlist',
  'DELETE /api/gate/demo-allowlist/:phone',
  'GET /api/gate/drops',
] as const satisfies readonly (keyof GateApi)[];
