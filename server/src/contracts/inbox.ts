// The inbox API (spec G1, §6.4, §6.13): the conversation list with its views, filters, counts and promises; one
// thread's timeline; and every staff action on a conversation. FD-24 serves it, FD-25 and FD-26 draw it.

import type { IsoTime } from './common.js';
import type { AuthorKind, Channel, ConversationStatus, Identity, MediaRef, MessageRow, Priority, PromiseKind } from './conversations.js';
import type { GateDecision } from './gate.js';
import type { LabelColor } from './teams.js';

export type InboxView = 'mine' | 'unassigned' | 'all';

export interface InboxItem {
  id: number;
  kind: 'patient' | 'operations';
  channel: Channel | null;
  /** the patient's name, else the address formatted for display, else an operations item's title */
  title: string;
  /** the latest message's text, at most 140 characters; an operations item shows its title */
  preview: string;
  team: { key: string; name: string } | null;
  assignee: { id: number; name: string } | null;
  priority: Priority;
  status: ConversationStatus;
  labels: { key: string; name: string; color: LabelColor }[];
  /** `paused` only while the pause runs; a pause that has ended reads `on` */
  assistant: 'on' | 'paused' | 'off';
  promise: {
    kind: PromiseKind;
    due_at: IsoTime;
    state: 'on_track' | 'at_risk' | 'breached';
    business_minutes_left: number | null;
  } | null;
  last_activity_at: IsoTime;
}

export interface TimelineEntry {
  /** 'm:<message id>' or 'e:<event id>' */
  id: string;
  at: IsoTime;
  type: 'message' | 'note' | 'draft' | 'call_turn' | 'event';
  direction?: 'in' | 'out' | 'internal';
  author?: { kind: AuthorKind; id?: number; name?: string };
  body?: string;
  subject?: string | null;
  media?: MediaRef[];
  delivery?: MessageRow['delivery'];
  draft_state?: 'pending' | 'sent' | 'discarded';
  /** events only */
  text?: string;
}

export interface InboxApi {
  'GET /api/inbox': {
    query: {
      view?: InboxView;
      status?: ConversationStatus;
      kind?: 'patient' | 'operations';
      team?: string;
      label?: string;
      q?: string;
      cursor?: string;
      limit?: number;
    };
    res: { items: InboxItem[]; next_cursor: string | null; counts: Record<InboxView, number> };
  };
  'GET /api/inbox/:id': {
    params: { id: string };
    query: { before?: string; limit?: number };
    res: {
      conversation: InboxItem & { patient_id: string | null; ops_type: string | null; identity: Identity; address: string | null; payload: unknown };
      timeline: TimelineEntry[];
      next_before: string | null;
    };
  };
  'POST /api/inbox/:id/reply': {
    params: { id: string };
    body: { body: string; subject?: string | null; client_ref: string };
    res: { decision: GateDecision; entry: TimelineEntry | null };
  };
  'POST /api/inbox/:id/notes': { params: { id: string }; body: { body: string }; res: { entry: TimelineEntry } };
  'POST /api/inbox/:id/drafts/:messageId/approve': {
    params: { id: string; messageId: string };
    body: { body?: string; client_ref: string };
    res: { decision: GateDecision; entry: TimelineEntry | null };
  };
  'POST /api/inbox/:id/drafts/:messageId/discard': { params: { id: string; messageId: string }; res: { ok: true } };
  'POST /api/inbox/:id/assign': { params: { id: string }; body: { staff_id: number | null }; res: { item: InboxItem } };
  'POST /api/inbox/:id/team': { params: { id: string }; body: { team_key: string | null }; res: { item: InboxItem } };
  'POST /api/inbox/:id/labels': { params: { id: string }; body: { add?: string[]; remove?: string[] }; res: { item: InboxItem } };
  'POST /api/inbox/:id/priority': { params: { id: string }; body: { priority: Priority }; res: { item: InboxItem } };
  'POST /api/inbox/:id/status': {
    params: { id: string };
    body: { status: ConversationStatus; snoozed_until?: IsoTime };
    res: { item: InboxItem };
  };
  'POST /api/inbox/:id/assistant': {
    params: { id: string };
    body: { mode: 'on' | 'paused' | 'off'; minutes?: number };
    res: { item: InboxItem };
  };
  'POST /api/inbox/:id/patient': { params: { id: string }; body: { patient_id: string | null }; res: { item: InboxItem } };
  /** the active staff, for "Assign to…": any signed-in user */
  'GET /api/inbox/assignees': { res: { staff: { id: number; name: string; title: string | null }[] } };
  /** opens (or finds) the patient's thread on the channel and links them; a staff member only */
  'POST /api/inbox/start': {
    body: { patient_id: string; channel: 'sms' | 'whatsapp' | 'email' };
    res: { conversation_id: number; created: boolean };
  };
}

export const INBOX_ROUTES = [
  'GET /api/inbox',
  'GET /api/inbox/:id',
  'POST /api/inbox/:id/reply',
  'POST /api/inbox/:id/notes',
  'POST /api/inbox/:id/drafts/:messageId/approve',
  'POST /api/inbox/:id/drafts/:messageId/discard',
  'POST /api/inbox/:id/assign',
  'POST /api/inbox/:id/team',
  'POST /api/inbox/:id/labels',
  'POST /api/inbox/:id/priority',
  'POST /api/inbox/:id/status',
  'POST /api/inbox/:id/assistant',
  'POST /api/inbox/:id/patient',
  'GET /api/inbox/assignees',
  'POST /api/inbox/start',
] as const satisfies readonly (keyof InboxApi)[];
