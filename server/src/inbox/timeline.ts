// One thread's timeline (spec §6.4, G1): messages, private notes, drafts, call turns and events in one list, oldest
// first within a page, pages going back with `before`. An event reads through EVENT_TEXT: plain words, with the names
// of the staff member, team or label it concerns and nothing else (never message text, a patient's name or number).

import { TREATMENT_REASONS, type AuthorKind, type EventRow, type MediaRef, type MessageRow, type TimelineEntry } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { actionWords, checkWord, outcomeWords, reasonLabel } from '../exceptions/labels.js';
import { whenLabel } from '../actions/slots.js';

export interface NameLookup {
  staff(id: number): string | null;
  team(key: string): string | null;
  label(key: string): string | null;
}

/** Names from the rows, read once: a practice has a handful of staff, teams and labels. */
export function nameLookup(db: Db): NameLookup {
  const staff = new Map<number, string>();
  for (const a of db.prepare('SELECT id, first_name, last_name FROM agents').all() as { id: number; first_name: string; last_name: string }[]) {
    staff.set(a.id, `${a.first_name} ${a.last_name}`.trim());
  }
  const teams = new Map((db.prepare('SELECT key, name FROM teams').all() as { key: string; name: string }[]).map((t) => [t.key, t.name]));
  const labels = new Map((db.prepare('SELECT key, name FROM labels').all() as { key: string; name: string }[]).map((l) => [l.key, l.name]));
  return { staff: (id) => staff.get(id) ?? null, team: (key) => teams.get(key) ?? null, label: (key) => labels.get(key) ?? null };
}

// ───────────── event text ─────────────

const str = (e: EventRow, key: string): string | null => {
  const v = e.detail[key];
  return typeof v === 'string' ? v : null;
};

const PROMISE_WORDS: Record<string, string> = {
  first_reply: 'first reply',
  next_reply: 'next reply',
  resolution: 'resolution',
  approval: 'approval',
  callback: 'callback',
  due: 'due date',
};
const promiseWords = (kind: string | null): string => (kind !== null && Object.hasOwn(PROMISE_WORDS, kind) ? (PROMISE_WORDS[kind] as string) : 'reply');

// FD-30's assistant_turn outcomes.
const TURN_WORDS: Record<string, string> = {
  replied: 'Assistant replied',
  drafted: 'Assistant drafted a reply',
  handed_off: 'Assistant handed off',
  blocked: 'Assistant reply held back',
  skipped: 'Assistant did not reply',
  failed: 'Assistant could not answer',
  opted_out: 'Assistant recorded an opt-out',
};

/**
 * The words an event reads as, by its type: one entry per line, because later tasks add their own. A type with no
 * entry reads "Updated" (eventText). No entry carries message text, a patient's name or a number: the only specifics
 * are the names of the staff member, team or label an event is about.
 */
export const EVENT_TEXT: Record<string, (e: EventRow, names: NameLookup) => string> = {
  created: () => 'Conversation started',
  reopened: () => 'Conversation reopened',
  status: (e) => {
    const to = str(e, 'to');
    return to === 'resolved' ? 'Marked resolved' : to === 'snoozed' ? 'Snoozed' : to === 'open' ? 'Reopened' : 'Status changed';
  },
  priority: (e) => (str(e, 'to') ? `Priority set to ${str(e, 'to')}` : 'Priority changed'),
  team: (e, names) => {
    const key = str(e, 'to');
    return key === null ? 'Removed from its team' : `Moved to ${names.team(key) ?? 'another team'}`;
  },
  assignee: (e, names) => {
    const id = e.detail.to;
    return typeof id === 'number' ? `Assigned to ${names.staff(id) ?? 'a former staff member'}` : 'Unassigned';
  },
  assistant: (e) => {
    const to = str(e, 'to');
    return to === 'on' ? 'Assistant turned on' : to === 'off' ? 'Assistant turned off' : to === 'paused' ? 'Assistant paused' : 'Assistant changed';
  },
  identified: (e) => {
    if (str(e, 'patient_id') === null) return 'Patient unlinked';
    return str(e, 'identity') === 'verified' ? 'Patient linked and verified' : 'Patient linked';
  },
  label_added: (e, names) => `Label added: ${names.label(str(e, 'label') ?? '') ?? 'a label'}`,
  label_removed: (e, names) => `Label removed: ${names.label(str(e, 'label') ?? '') ?? 'a label'}`,
  note: () => 'Note added',
  macro: () => 'Applied a macro',
  draft: () => 'Draft created',
  draft_settled: (e) => (str(e, 'state') === 'sent' ? 'Draft sent' : 'Draft discarded'),
  promise: (e) => (str(e, 'kind') === null ? 'Promise cleared' : `Promise set: ${promiseWords(str(e, 'kind'))}`),
  promise_set: (e) => (str(e, 'kind') === null ? 'Promise cleared by staff' : `Promise set by staff: ${promiseWords(str(e, 'kind'))}`),
  promise_breached: (e) => `Promise missed: ${promiseWords(str(e, 'kind'))}`,
  identity_check: (e) => (str(e, 'result') === 'match' ? 'Identity check passed' : 'Identity check failed'),
  visit_booked: (e) => (e.detail.rescheduled === true ? 'Visit moved' : 'Visit booked'),
  // FD-54: "Eligibility · Marked verified by Ana"; the reason is a code, never a name.
  exception: (e, names) => {
    const action = str(e, 'action');
    const outcome = str(e, 'outcome');
    const reason = str(e, 'reason');
    const staff = e.actor_kind === 'staff' && typeof e.actor_id === 'number' ? names.staff(e.actor_id) : null;
    const what = action ? actionWords(action) : outcome === 'raised' && reason ? `Failed: ${reasonLabel(reason)}` : outcome ? outcomeWords(outcome) : 'Updated';
    return `${checkWord(str(e, 'check') ?? 'exception')} · ${what}${action && staff ? ` by ${staff}` : ''}`;
  },
  // FD-49: the label of the reason a patient gave for not scheduling; a code this build does not know reads without it.
  treatment_reason: (e) => {
    const label = TREATMENT_REASONS.find((r) => r.key === str(e, 'reason'))?.label;
    return label ? `Treatment reason: ${label}` : 'Treatment reason';
  },
  // FD-57 writes the event (actions/pms.ts); FD-49 owns this file.
  records_request: () => 'Records request created in Dentrix',
  assistant_turn: (e) => {
    const outcome = str(e, 'outcome');
    return outcome !== null && Object.hasOwn(TURN_WORDS, outcome) ? (TURN_WORDS[outcome] as string) : 'Assistant turn';
  },
  // FD-64 (F4): a call on the voice thread; its id and outcome are the Calls page's.
  call_started: () => 'Call started',
  call_ended: () => 'Call ended',
  // FD-67: the page's key, never the visitor's words.
  chat_started: (e) => {
    const page = str(e, 'page');
    return page === null ? 'Chat started' : `Chat started on ${page}`;
  },
  // FD-69: the hold's day and time, never the person's details.
  booking_hold: (e) => {
    const date = str(e, 'date');
    const start = str(e, 'start');
    return date === null || start === null ? 'Online booking held' : `Online booking held · ${whenLabel({ date, start })}`;
  },
  // FD-69: a lead from a website form or an ad, by the form's or the campaign's key; the values live in the note.
  lead_received: (e) => {
    const from = str(e, 'form') ?? str(e, 'campaign');
    return from === null ? 'New lead' : `New lead · ${from}`;
  },
};

export function eventText(e: EventRow, names: NameLookup): string {
  const text = Object.hasOwn(EVENT_TEXT, e.type) ? EVENT_TEXT[e.type] : undefined;
  return text ? text(e, names) : 'Updated';
}

// ───────────── entries ─────────────

const AUTHOR_NAMES: Partial<Record<AuthorKind, string>> = {
  assistant: 'Assistant',
  business_phone: 'WhatsApp phone',
  break_glass: 'Owner',
  system: 'System',
  workflow: 'Automation',
};

function authorOf(kind: AuthorKind, id: number | null, names: NameLookup): NonNullable<TimelineEntry['author']> {
  if (kind === 'staff' && id !== null) {
    const name = names.staff(id);
    return name === null ? { kind, id } : { kind, id, name };
  }
  const name = AUTHOR_NAMES[kind];
  return name === undefined ? { kind } : { kind, name };
}

export function messageEntry(m: MessageRow, names: NameLookup): TimelineEntry {
  return {
    id: `m:${m.id}`,
    at: m.created_at,
    type: m.kind,
    direction: m.direction,
    author: authorOf(m.author_kind, m.author_id, names),
    body: m.body,
    ...(m.subject !== null ? { subject: m.subject } : {}),
    ...(m.media.length > 0 ? { media: m.media } : {}),
    ...(m.delivery !== null ? { delivery: m.delivery } : {}),
    ...(m.draft_state !== null ? { draft_state: m.draft_state } : {}),
  };
}

function eventEntry(e: EventRow, names: NameLookup): TimelineEntry {
  return { id: `e:${e.id}`, at: e.at, type: 'event', author: authorOf(e.actor_kind, e.actor_id, names), text: eventText(e, names) };
}

// ───────────── paging ─────────────

/** `before` named no entry of this thread. The message never carries the value. */
export class InvalidBeforeError extends Error {
  override name = 'InvalidBeforeError';
}

export const TIMELINE_LIMIT = { min: 1, max: 100, default: 50 } as const;

// The order of entries written in the same instant: the thread's opening or reopening first, then messages, then the
// other events (a message and the promise it moved are written together, the message first).
const MESSAGE_RANK = 1;
const EVENT_RANK = "(CASE WHEN type IN ('created', 'reopened') THEN 0 ELSE 2 END)";
// Their messages are shown as messages, so their events are not. A hand-off (FD-29) reads through the team and
// assistant events it writes, so it is not shown twice.
const HIDDEN_EVENTS = "('note', 'draft', 'handoff')";

interface Position {
  at: string;
  rank: number;
  id: number;
}

type Raw = { at: string; rank: number; id: number } & ({ m: MessageRow } | { e: EventRow });

function anchorOf(db: Db, conversationId: number, before: string): Position {
  const m = /^([me]):([1-9]\d{0,15})$/.exec(before);
  if (!m) throw new InvalidBeforeError();
  const id = Number(m[2]);
  if (m[1] === 'm') {
    const row = db.prepare('SELECT created_at FROM conversation_messages WHERE id = ? AND conversation_id = ?').get(id, conversationId) as { created_at: string } | undefined;
    if (!row) throw new InvalidBeforeError();
    return { at: row.created_at, rank: MESSAGE_RANK, id };
  }
  const row = db.prepare(`SELECT at, ${EVENT_RANK} AS rank FROM conversation_events WHERE id = ? AND conversation_id = ?`).get(id, conversationId) as { at: string; rank: number } | undefined;
  if (!row) throw new InvalidBeforeError();
  return { at: row.at, rank: row.rank, id };
}

/**
 * The newest `limit` entries (before the entry `before` names, when given), oldest first, and the id to pass as `before`
 * for the next older page (null when this page reaches the thread's start). `names` defaults to the rows' names.
 */
export function listTimeline(
  db: Db,
  conversationId: number,
  opts: { before?: string; limit?: number } = {},
  names: NameLookup = nameLookup(db),
): { timeline: TimelineEntry[]; next_before: string | null } {
  const asked = Number.isFinite(opts.limit) ? Math.floor(opts.limit as number) : TIMELINE_LIMIT.default;
  const limit = Math.min(Math.max(asked, TIMELINE_LIMIT.min), TIMELINE_LIMIT.max);
  const a = opts.before === undefined ? null : anchorOf(db, conversationId, opts.before);

  const messages = db
    .prepare(
      `SELECT * FROM conversation_messages WHERE conversation_id = ?
         AND (? IS NULL OR created_at < ? OR (created_at = ? AND (? > ? OR (? = ? AND id < ?))))
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(conversationId, a?.at ?? null, a?.at ?? null, a?.at ?? null, a?.rank ?? 0, MESSAGE_RANK, a?.rank ?? 0, MESSAGE_RANK, a?.id ?? 0, limit + 1) as (Omit<MessageRow, 'media'> & { media: string })[];
  const events = db
    .prepare(
      `SELECT * FROM conversation_events WHERE conversation_id = ? AND type NOT IN ${HIDDEN_EVENTS}
         AND (? IS NULL OR at < ? OR (at = ? AND (${EVENT_RANK} < ? OR (${EVENT_RANK} = ? AND id < ?))))
       ORDER BY at DESC, ${EVENT_RANK} DESC, id DESC LIMIT ?`,
    )
    .all(conversationId, a?.at ?? null, a?.at ?? null, a?.at ?? null, a?.rank ?? 0, a?.rank ?? 0, a?.id ?? 0, limit + 1) as (Omit<EventRow, 'detail'> & { detail: string })[];

  const merged: Raw[] = [
    ...messages.map((r): Raw => ({ at: r.created_at, rank: MESSAGE_RANK, id: r.id, m: { ...r, media: parseJson<MediaRef[]>(r.media, []) } })),
    ...events.map((r): Raw => ({ at: r.at, rank: r.type === 'created' || r.type === 'reopened' ? 0 : 2, id: r.id, e: { ...r, detail: parseJson<EventRow['detail']>(r.detail, {}) } })),
  ];
  merged.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : y.rank - x.rank || y.id - x.id)); // newest first
  const page = merged.slice(0, limit).reverse();
  const timeline = page.map((r) => ('m' in r ? messageEntry(r.m, names) : eventEntry(r.e, names)));
  return { timeline, next_before: merged.length > limit ? (timeline[0]?.id ?? null) : null };
}
