// The one inbox's data (spec §6.3, §6.4): enums and row shapes of conversations, their messages, events, teams and
// labels. FD-14 writes them; later tasks add the routes that return them.

import type { IsoTime } from './common.js';

export const CHANNELS = ['whatsapp', 'sms', 'email', 'webchat', 'voice', 'social', 'form'] as const;
export type Channel = (typeof CHANNELS)[number];

export const CONVERSATION_KINDS = ['patient', 'operations'] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];

export const CONVERSATION_STATUSES = ['open', 'snoozed', 'resolved'] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export const PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const IDENTITIES = ['unknown', 'unverified', 'verified'] as const;
export type Identity = (typeof IDENTITIES)[number];

export const ASSISTANT_STATES = ['on', 'paused', 'off'] as const;
export type AssistantState = (typeof ASSISTANT_STATES)[number];

export const PROMISE_KINDS = ['first_reply', 'next_reply', 'resolution', 'approval', 'callback', 'due'] as const;
export type PromiseKind = (typeof PROMISE_KINDS)[number];

export const MESSAGE_KINDS = ['message', 'note', 'draft', 'call_turn'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const MESSAGE_DIRECTIONS = ['in', 'out', 'internal'] as const;
export type ConversationMessageDirection = (typeof MESSAGE_DIRECTIONS)[number];

/** Who wrote a message, note or draft, or caused an event. `business_phone` is a message typed on the linked WhatsApp business phone. */
export const AUTHOR_KINDS = ['patient', 'staff', 'break_glass', 'assistant', 'workflow', 'system', 'business_phone'] as const;
export type AuthorKind = (typeof AUTHOR_KINDS)[number];

/**
 * Who does something to a conversation: the actor every conversation write and every send takes. A staff actor carries
 * the staff member's id; the owner is `break_glass`. `business_phone` is a message typed on the linked WhatsApp
 * business phone (FD-22) and appears only on outbound messages. Its `kind` is an AuthorKind.
 */
export type ConversationActor =
  | { kind: 'staff'; id: number }
  | { kind: 'break_glass' }
  | { kind: 'assistant' }
  | { kind: 'workflow'; key: string }
  | { kind: 'system' }
  | { kind: 'patient' }
  | { kind: 'business_phone' };

export const DELIVERY_STATES = ['pending', 'sent', 'delivered', 'read', 'failed', 'blocked'] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const DRAFT_STATES = ['pending', 'sent', 'discarded'] as const;
export type DraftState = (typeof DRAFT_STATES)[number];

/** The event types this module writes; later tasks add their own through addEvent. */
export const CONVERSATION_EVENT_TYPES = [
  'created',
  'reopened',
  'status',
  'priority',
  'team',
  'assignee',
  'assistant',
  'identified',
  'label_added',
  'label_removed',
  'note',
  'draft',
  'draft_settled',
] as const;
export type ConversationEventType = (typeof CONVERSATION_EVENT_TYPES)[number];

/** An attachment as the inbox shows it (a chip with kind and name): a reference, never the bytes. */
export interface MediaRef {
  kind: 'image' | 'audio' | 'video' | 'document';
  name?: string | null;
  mime?: string | null;
  /** the channel provider's or the media store's id for the file */
  ref?: string | null;
}

export interface ConversationRow {
  id: number;
  kind: ConversationKind;
  channel: Channel | null;
  address: string | null;
  patient_id: string | null;
  identity: Identity;
  ops_type: string | null;
  ops_ref: string | null;
  title: string | null;
  payload: Record<string, unknown>;
  status: ConversationStatus;
  snoozed_until: IsoTime | null;
  priority: Priority;
  team_id: number | null;
  assignee_id: number | null;
  assistant: AssistantState;
  assistant_paused_until: IsoTime | null;
  promise_kind: PromiseKind | null;
  promise_due_at: IsoTime | null;
  promise_breached_at: IsoTime | null;
  last_inbound_at: IsoTime | null;
  last_outbound_at: IsoTime | null;
  last_activity_at: IsoTime;
  created_at: IsoTime;
  updated_at: IsoTime;
}

export interface MessageRow {
  id: number;
  conversation_id: number;
  kind: MessageKind;
  direction: ConversationMessageDirection;
  author_kind: AuthorKind;
  author_id: number | null;
  body: string;
  subject: string | null;
  media: MediaRef[];
  provider_message_id: string | null;
  delivery: DeliveryState | null;
  draft_state: DraftState | null;
  created_at: IsoTime;
  updated_at: IsoTime;
}

/** Ids, keys and enum values only: never message text, names, phone numbers or emails. */
export type EventDetail = Record<string, string | number | boolean | null>;

export interface EventRow {
  id: number;
  conversation_id: number;
  at: IsoTime;
  actor_kind: AuthorKind;
  /** the staff member's id for a staff actor; null otherwise */
  actor_id: number | null;
  type: string;
  detail: EventDetail;
}

export interface TeamRow {
  id: number;
  key: string;
  name: string;
  created_at: IsoTime;
}

export interface LabelRow {
  id: number;
  key: string;
  name: string;
  color: string;
  created_at: IsoTime;
}
