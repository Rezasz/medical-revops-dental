// Episodes (FD-79, spec §6.11): one stretch of a patient conversation, from the patient's first message (a `created`
// event) or their return (`reopened`) to the status change that resolves it, or still open. Reports count episodes
// because a thread lives for years and a day's work is one stretch of it. Pure reads over the events and messages
// tables; the rules that decide who handled an episode are FD-35's, as `today/handled.ts` words them.

import type { Channel, EventDetail, IsoTime, PracticeProfile, PromiseKind } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { STAFF_AUTHORS } from '../today/handled.js';
import { businessMinutesBetween } from '../practice/hours.js';

/** A range holding more start events than this is refused. */
export const MAX_EPISODES = 20_000;

/** The code is the whole message. */
export class ReportsError extends Error {
  override name = 'ReportsError';
  readonly code: 'range_too_big';
  constructor(code: ReportsError['code']) {
    super(code);
    this.code = code;
  }
}

export interface Episode {
  conversation_id: number;
  channel: Channel | null;
  start: IsoTime;
  /** the status change that resolved it; null while it is open */
  end: IsoTime | null;
  /** 'assistant', a team key or 'unrouted' */
  handled_by: string;
  /** the episode's first hand-off, and its reason */
  handoff_at: IsoTime | null;
  handoff_via: string | null;
  /** wall seconds from the first inbound message to the first assistant reply */
  first_assistant_reply_s: number | null;
  /** business minutes from the hand-off (else the first inbound message) to the first reply by a person */
  first_person_reply_min: number | null;
  promises: { kind: PromiseKind; due_at: IsoTime; kept: boolean | null }[];
  /** the conversation is part of the demo history */
  demo: boolean;
}

// Every start event in [from, to) of a patient conversation. Read through conversation_events_type_at (054); the plan is
// checked in indexes.test.ts, which runs this very text.
export const EPISODE_STARTS_SQL = `SELECT e.conversation_id FROM conversation_events e JOIN conversations c ON c.id = e.conversation_id
   WHERE e.type IN ('created', 'reopened') AND e.at >= ? AND e.at < ? AND c.kind = 'patient' LIMIT ?`;

// The events an episode is made of, for a set of conversations given as a JSON array of ids. A conversation's whole
// history is read, not only the range: whether a `reopened` starts a new episode depends on what came before it.
const EVENTS_SQL = `SELECT id, conversation_id, at, type, detail FROM conversation_events
   WHERE conversation_id IN (SELECT value FROM json_each(?))
     AND type IN ('created', 'reopened', 'status', 'handoff', 'team', 'promise', 'promise_breached')
   ORDER BY conversation_id, id`;

// Patient messages and call turns since `from`, with who wrote them reduced to the one distinction the rules draw
// (a person is one of FD-35's three staff authors).
const MESSAGES_SQL = `SELECT conversation_id, id, created_at, direction,
     CASE WHEN direction = 'in' THEN 'patient' WHEN author_kind = 'assistant' THEN 'assistant'
          WHEN author_kind IN ${STAFF_AUTHORS} THEN 'person' ELSE 'other' END AS who,
     (delivery IS NOT NULL AND delivery IN ('blocked', 'failed')) AS undelivered
   FROM conversation_messages
   WHERE conversation_id IN (SELECT value FROM json_each(?)) AND created_at >= ? AND kind IN ('message', 'call_turn')
     AND direction IN ('in', 'out')
   ORDER BY conversation_id, created_at, id`;

const CONVERSATIONS_SQL = `SELECT c.id, c.channel, c.demo, t.key AS team_key FROM conversations c LEFT JOIN teams t ON t.id = c.team_id
   WHERE c.kind = 'patient' AND c.id IN (SELECT value FROM json_each(?))`;

interface EventRow {
  id: number;
  conversation_id: number;
  at: IsoTime;
  type: string;
  detail: string;
}
interface MessageRow {
  conversation_id: number;
  id: number;
  created_at: IsoTime;
  direction: 'in' | 'out';
  who: 'patient' | 'assistant' | 'person' | 'other';
  undelivered: number;
}
interface ConversationInfo {
  id: number;
  channel: Channel | null;
  demo: number;
  team_key: string | null;
}

/** An episode as the events lay it out, before the messages are read into it. */
interface Draft {
  startId: number;
  start: IsoTime;
  end: IsoTime | null;
  /** hand-offs and team changes, in order */
  routing: { kind: 'handoff' | 'team'; team: string | null; at: IsoTime; via: string | null }[];
  /** promise events and the breaches between them, in order */
  promiseLog: ({ type: 'promise'; kind: PromiseKind | null; due_at: IsoTime | null } | { type: 'breach' })[];
}

/** Walks one conversation's events: an episode opens on `created` or `reopened` unless one is open already (a snoozed thread the patient wrote to is the same stretch) and closes on a status change to resolved. */
function draftsOf(events: readonly EventRow[]): Draft[] {
  const out: Draft[] = [];
  let open: Draft | null = null;
  for (const e of events) {
    if (e.type === 'created' || e.type === 'reopened') {
      if (open === null) open = { startId: e.id, start: e.at, end: null, routing: [], promiseLog: [] };
      continue;
    }
    if (open === null) continue;
    const d = parseJson<EventDetail>(e.detail, {});
    if (e.type === 'status') {
      if (d.to === 'resolved') {
        open.end = e.at;
        out.push(open);
        open = null;
      }
    } else if (e.type === 'handoff') {
      open.routing.push({ kind: 'handoff', team: typeof d.team === 'string' ? d.team : null, at: e.at, via: typeof d.via === 'string' ? d.via : null });
    } else if (e.type === 'team') {
      open.routing.push({ kind: 'team', team: typeof d.to === 'string' ? d.to : null, at: e.at, via: null });
    } else if (e.type === 'promise') {
      open.promiseLog.push({ type: 'promise', kind: typeof d.kind === 'string' ? (d.kind as PromiseKind) : null, due_at: typeof d.due_at === 'string' ? d.due_at : null });
    } else if (e.type === 'promise_breached') {
      open.promiseLog.push({ type: 'breach' });
    }
  }
  if (open !== null) out.push(open);
  return out;
}

function toEpisode(c: ConversationInfo, d: Draft, messages: readonly MessageRow[], now: Date, p: PracticeProfile): Episode {
  // The episode's own messages: from its start to its end, both inclusive (a reply and the resolution can share a millisecond).
  const mine = messages.filter((m) => m.created_at >= d.start && (d.end === null || m.created_at <= d.end));
  const firstIn = mine.find((m) => m.direction === 'in');
  const delivered = (m: MessageRow): boolean => m.undelivered === 0;
  const assistantReply = mine.find((m) => m.direction === 'out' && m.who === 'assistant' && delivered(m));
  const people = mine.filter((m) => m.direction === 'out' && m.who === 'person');

  const handoff = d.routing.find((r) => r.kind === 'handoff') ?? null;
  const latest = d.routing.length === 0 ? null : d.routing[d.routing.length - 1]!;

  // FD-35's rule, inside the episode: an assistant reply that reached the patient, no hand-off, no person's reply.
  let handledBy: string;
  if (assistantReply !== undefined && handoff === null && people.length === 0) handledBy = 'assistant';
  else handledBy = latest?.team ?? c.team_key ?? 'unrouted';

  const anchor = handoff?.at ?? firstIn?.created_at ?? null;
  const person = anchor === null ? undefined : people.find((m) => m.created_at >= anchor);

  const promises: Episode['promises'] = [];
  d.promiseLog.forEach((entry, i) => {
    if (entry.type !== 'promise' || entry.kind === null || entry.due_at === null) return;
    // kept unless a breach comes before the next promise event; the episode's end closes the log
    let breached = false;
    let moved = false;
    for (let j = i + 1; j < d.promiseLog.length; j += 1) {
      const next = d.promiseLog[j]!;
      if (next.type === 'promise') {
        moved = true;
        break;
      }
      breached = true;
    }
    const pending = !breached && !moved && d.end === null && Date.parse(entry.due_at) > now.getTime();
    promises.push({ kind: entry.kind, due_at: entry.due_at, kept: breached ? false : pending ? null : true });
  });

  return {
    conversation_id: c.id,
    channel: c.channel,
    start: d.start,
    end: d.end,
    handled_by: handledBy,
    handoff_at: handoff?.at ?? null,
    handoff_via: handoff?.via ?? null,
    first_assistant_reply_s:
      firstIn !== undefined && assistantReply !== undefined ? Math.max(0, Math.round((Date.parse(assistantReply.created_at) - Date.parse(firstIn.created_at)) / 1000)) : null,
    first_person_reply_min: anchor !== null && person !== undefined ? businessMinutesBetween(new Date(anchor), new Date(person.created_at), p) : null,
    promises,
    demo: c.demo === 1,
  };
}

/** The episodes of the given conversations that `keep` accepts, oldest first. Messages are read from `messagesFrom` on. */
function episodesOf(db: Db, ids: readonly number[], messagesFrom: IsoTime, keep: (d: Draft) => boolean, now: Date, p: PracticeProfile): Episode[] {
  if (ids.length === 0) return [];
  const json = JSON.stringify(ids);
  const infos = new Map((db.prepare(CONVERSATIONS_SQL).all(json) as ConversationInfo[]).map((c) => [c.id, c]));
  const events = new Map<number, EventRow[]>();
  for (const e of db.prepare(EVENTS_SQL).all(json) as EventRow[]) {
    const list = events.get(e.conversation_id);
    if (list) list.push(e);
    else events.set(e.conversation_id, [e]);
  }
  const messages = new Map<number, MessageRow[]>();
  for (const m of db.prepare(MESSAGES_SQL).all(json, messagesFrom) as MessageRow[]) {
    const list = messages.get(m.conversation_id);
    if (list) list.push(m);
    else messages.set(m.conversation_id, [m]);
  }
  const out: Episode[] = [];
  for (const [id, evs] of events) {
    const info = infos.get(id);
    if (!info) continue;
    for (const d of draftsOf(evs)) if (keep(d)) out.push(toEpisode(info, d, messages.get(id) ?? [], now, p));
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.conversation_id - b.conversation_id));
}

/**
 * The episodes of patient conversations that began in [from, to). `now` decides whether a promise is still pending.
 * Throws ReportsError('range_too_big') when more than MAX_EPISODES began.
 */
export function episodesBetween(db: Db, from: Date, to: Date, now: Date, p: PracticeProfile): Episode[] {
  const a = from.toISOString();
  const b = to.toISOString();
  const starts = db.prepare(EPISODE_STARTS_SQL).pluck().all(a, b, MAX_EPISODES + 1) as number[];
  if (starts.length > MAX_EPISODES) throw new ReportsError('range_too_big');
  return episodesOf(db, [...new Set(starts)], a, (d) => d.start >= a && d.start < b, now, p);
}

/**
 * The episode of the conversation that ended with the status change at `resolvedAt` (FD-84: what a resolution closed),
 * or null when there is none, or the conversation is not a patient's.
 */
export function episodeEnding(db: Db, conversationId: number, resolvedAt: IsoTime, now: Date, p: PracticeProfile): Episode | null {
  return episodesOf(db, [conversationId], '', (d) => d.end === resolvedAt, now, p)[0] ?? null;
}
