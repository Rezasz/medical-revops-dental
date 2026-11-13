// The inbox list (spec G1, §6.4, §6.13): one queue of patient threads and operations items, in the order the front desk
// should work it, with its views, filters, counts and reply-time promises. Reads only; FD-14's core writes.

import type {
  Channel,
  ConversationRow,
  ConversationStatus,
  Identity,
  InboxItem,
  InboxView,
  LabelColor,
  Priority,
  PromiseTargets,
  PracticeProfile,
} from '../contracts.js';
import { assistantActive, getConversation } from '../conversations/core.js';
import { getPromiseTargets, promiseState } from '../conversations/promises.js';
import type { Db } from '../db/core.js';
import { now as clockNow } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { socialThreadLabel } from '../social/accounts.js';

/** Every field may be absent or undefined: a parsed query string leaves out what was not sent. */
export interface InboxQuery {
  view?: InboxView | undefined;
  status?: ConversationStatus | undefined;
  kind?: 'patient' | 'operations' | undefined;
  team?: string | undefined;
  label?: string | undefined;
  q?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

/** The cursor is not one this list issued. The message never carries the value. */
export class InvalidCursorError extends Error {
  override name = 'InvalidCursorError';
}

export const INBOX_LIMIT = { min: 1, max: 100, default: 50 } as const;
const PREVIEW_CHARS = 140;
const PHONE_CHANNELS: ReadonlySet<Channel> = new Set(['whatsapp', 'sms', 'voice']);
const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

// ───────────── display ─────────────

/** A US number reads (602) 555-0142; every other address as it is. */
export function displayAddress(channel: Channel | null, address: string): string {
  const us = channel !== null && PHONE_CHANNELS.has(channel) ? /^\+1(\d{3})(\d{3})(\d{4})$/.exec(address) : null;
  return us ? `(${us[1]}) ${us[2]}-${us[3]}` : address;
}

/** Accents and case folded, so "José" and "JOSE" are one word. */
const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

interface TitleParts {
  channel: Channel | null;
  address: string | null;
  title: string | null;
  first_name: string | null;
  last_name: string | null;
}

/** The patient's name from the mirror, else the address as it is shown, else an operations item's title. */
function titleOf(r: TitleParts): string {
  if (r.first_name !== null || r.last_name !== null) {
    const name = `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim();
    if (name !== '') return name;
  }
  if (r.address !== null) return displayAddress(r.channel, r.address);
  return r.title ?? 'Conversation';
}

function previewOf(db: Db, c: ConversationRow): string {
  if (c.kind === 'operations') return collapse(c.title ?? '');
  const body = db
    .prepare("SELECT body FROM conversation_messages WHERE conversation_id = ? AND kind IN ('message', 'call_turn') ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(c.id) as string | undefined;
  return collapse(body ?? '');
}

/** One line, at most 140 characters (counted as characters, so an emoji is never cut in two). */
export function collapse(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length <= PREVIEW_CHARS ? line : `${chars.slice(0, PREVIEW_CHARS - 1).join('')}…`;
}

// ───────────── rows ─────────────

interface Row extends TitleParts {
  id: number;
  kind: 'patient' | 'operations';
  assignee_id: number | null;
  priority: Priority;
  /** the sort inputs: as they are now, or as they stood at the time a paging cursor was issued */
  activity: string;
  due: string | null;
}

interface Filters {
  status: ConversationStatus;
  kind?: 'patient' | 'operations' | undefined;
  team?: string | undefined;
  label?: string | undefined;
}

/**
 * The candidate rows: those that pass the SQL filters, with the fields their titles and their order need. `asof` is the
 * time a paging cursor was issued: the order then is the one at that time (a message that arrives later does not move
 * an item past the cursor) and a thread opened since is not in the walk. Without it the order is the current one.
 */
function loadRows(db: Db, f: Filters, asof: string | null): Row[] {
  const where = ['c.status = @status'];
  const params: Record<string, string | null> = { status: f.status };
  if (f.kind) {
    where.push('c.kind = @kind');
    params.kind = f.kind;
  }
  if (f.team !== undefined) {
    where.push('c.team_id = (SELECT id FROM teams WHERE key = @team)');
    params.team = f.team;
  }
  if (f.label !== undefined) {
    where.push('EXISTS (SELECT 1 FROM conversation_labels cl JOIN labels l ON l.id = cl.label_id WHERE cl.conversation_id = c.id AND l.key = @label)');
    params.label = f.label;
  }
  let activity = 'c.last_activity_at';
  let due = 'c.promise_due_at';
  if (asof !== null) {
    params.asof = asof;
    where.push('c.created_at <= @asof');
    // Activity is a message's time: the newest one up to then. The due is the promise event's, the one in force then.
    activity = `CASE WHEN c.last_activity_at <= @asof THEN c.last_activity_at
      ELSE COALESCE((SELECT MAX(m.created_at) FROM conversation_messages m WHERE m.conversation_id = c.id AND m.created_at <= @asof), c.created_at) END`;
    due = `CASE WHEN EXISTS (SELECT 1 FROM conversation_events e WHERE e.conversation_id = c.id AND e.type = 'promise' AND e.at > @asof)
      THEN (SELECT json_extract(e.detail, '$.due_at') FROM conversation_events e WHERE e.conversation_id = c.id AND e.type = 'promise' AND e.at <= @asof ORDER BY e.id DESC LIMIT 1)
      ELSE c.promise_due_at END`;
  }
  return db
    .prepare(
      `SELECT c.id, c.kind, c.channel, c.address, c.title, c.assignee_id, c.priority, p.first_name, p.last_name,
         ${activity} AS activity, ${due} AS due
       FROM conversations c LEFT JOIN crm_patients p ON p.id = c.patient_id
       WHERE ${where.join(' AND ')}`,
    )
    .all(params) as Row[];
}

/** `q` against the title (folded), or, with four or more digits, against a phone address's digits: never message text. */
function matcher(q: string | undefined): (r: Row) => boolean {
  const text = fold((q ?? '').trim());
  if (text === '') return () => true;
  const digits = (q ?? '').replace(/\D/g, '');
  return (r) => {
    if (fold(titleOf(r)).includes(text)) return true;
    return digits.length >= 4 && r.channel !== null && PHONE_CHANNELS.has(r.channel) && r.address !== null && r.address.replace(/\D/g, '').includes(digits);
  };
}

// ───────────── cursor ─────────────

type SortKey = [priority: number, due: string | null, activity: string, id: number];

const keyOf = (r: Row): SortKey => [PRIORITY_RANK[r.priority], r.due, r.activity, r.id];

/** Urgent first, then the soonest promise (none last), then the latest activity, then the newest item. */
function compareKeys(a: SortKey, b: SortKey): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) {
    if (a[1] === null) return 1;
    if (b[1] === null) return -1;
    return a[1] < b[1] ? -1 : 1;
  }
  if (a[2] !== b[2]) return a[2] < b[2] ? 1 : -1;
  return b[3] - a[3];
}

interface Cursor {
  asof: string;
  after: SortKey;
}

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify({ v: 1, a: c.asof, k: c.after }), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): Cursor {
  const bad = (): never => {
    throw new InvalidCursorError();
  };
  if (!/^[A-Za-z0-9_-]{1,600}$/.test(raw)) return bad();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return bad();
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return bad();
  const p = parsed as Record<string, unknown>;
  const k = p.k;
  if (p.v !== 1 || typeof p.a !== 'string' || !Number.isFinite(Date.parse(p.a)) || !Array.isArray(k) || k.length !== 4) return bad();
  const [rank, due, activity, id] = k as unknown[];
  if (!Number.isInteger(rank) || (rank as number) < 0 || (rank as number) > 3) return bad();
  if (due !== null && typeof due !== 'string') return bad();
  if (typeof activity !== 'string' || !Number.isSafeInteger(id) || (id as number) < 1) return bad();
  return { asof: p.a, after: [rank as number, due as string | null, activity, id as number] };
}

// ───────────── items ─────────────

interface Context {
  teams: Map<number, { key: string; name: string }>;
  staff: Map<number, string>;
  profile: PracticeProfile;
  targets: PromiseTargets;
  now: Date;
}

function contextFor(db: Db, now: Date): Context {
  const teams = new Map((db.prepare('SELECT id, key, name FROM teams').all() as { id: number; key: string; name: string }[]).map((t) => [t.id, { key: t.key, name: t.name }]));
  const staff = new Map(
    (db.prepare('SELECT id, first_name, last_name FROM agents').all() as { id: number; first_name: string; last_name: string }[]).map((a) => [a.id, `${a.first_name} ${a.last_name}`.trim()]),
  );
  return { teams, staff, profile: getPracticeProfile(db), targets: getPromiseTargets(db), now };
}

function itemOf(db: Db, c: ConversationRow, name: { first_name: string | null; last_name: string | null }, ctx: Context): InboxItem {
  const team = c.team_id === null ? null : (ctx.teams.get(c.team_id) ?? null);
  const labels = db
    .prepare('SELECT l.key, l.name, l.color FROM conversation_labels cl JOIN labels l ON l.id = cl.label_id WHERE cl.conversation_id = ? ORDER BY l.name, l.id')
    .all(c.id) as { key: string; name: string; color: LabelColor }[];
  const state = promiseState({ ...c, team_key: team?.key ?? null }, ctx.now, ctx.profile, ctx.targets);
  return {
    id: c.id,
    kind: c.kind,
    channel: c.channel,
    // A social thread is titled by its author and where it came from (FD-77), never by its address.
    title: socialThreadLabel(db, c) ?? titleOf({ channel: c.channel, address: c.address, title: c.title, ...name }),
    preview: previewOf(db, c),
    team,
    assignee: c.assignee_id === null ? null : { id: c.assignee_id, name: ctx.staff.get(c.assignee_id) ?? '' },
    priority: c.priority,
    status: c.status,
    labels,
    // a pause that has ended reads on: the assistant answers again (assistantActive)
    assistant: assistantActive(c, ctx.now.toISOString()) ? 'on' : c.assistant,
    promise:
      state.state === 'none' || c.promise_kind === null || c.promise_due_at === null
        ? null
        : { kind: c.promise_kind, due_at: c.promise_due_at, state: state.state, business_minutes_left: state.business_minutes_left },
    last_activity_at: c.last_activity_at,
  };
}

function mirrorName(db: Db, patientId: string | null): { first_name: string | null; last_name: string | null } {
  if (patientId === null) return { first_name: null, last_name: null };
  const row = db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?').get(patientId) as { first_name: string; last_name: string } | undefined;
  return row ?? { first_name: null, last_name: null };
}

/** One conversation as the list shows it; null when there is none. */
export function getInboxItem(db: Db, id: number, now: Date = clockNow()): InboxItem | null {
  const c = getConversation(db, id);
  return c ? itemOf(db, c, mirrorName(db, c.patient_id), contextFor(db, now)) : null;
}

/** An item and what the thread header needs beside it. */
export function getInboxDetail(
  db: Db,
  id: number,
  now: Date = clockNow(),
): (InboxItem & { patient_id: string | null; ops_type: string | null; identity: Identity; address: string | null; payload: unknown }) | null {
  const c = getConversation(db, id);
  if (!c) return null;
  return { ...itemOf(db, c, mirrorName(db, c.patient_id), contextFor(db, now)), patient_id: c.patient_id, ops_type: c.ops_type, identity: c.identity, address: c.address, payload: c.payload };
}

// ───────────── the list ─────────────

type Counts = Record<InboxView, number>;

function countsOf(rows: Row[], staffId: number | null): Counts {
  let mine = 0;
  let unassigned = 0;
  for (const r of rows) {
    if (r.assignee_id === null) unassigned += 1;
    else if (staffId !== null && r.assignee_id === staffId) mine += 1;
  }
  return { mine, unassigned, all: rows.length };
}

type Narrowing = Pick<InboxQuery, 'kind' | 'team' | 'label' | 'q'>;

/**
 * The open items per view for the caller, with the other filters applied. The owner has no staff row, so holds none.
 * FD-92 points the nav badge at it.
 */
export function inboxCounts(db: Db, staffId: number | null, filters: Narrowing = {}): Counts {
  const rows = loadRows(db, { status: 'open', kind: filters.kind, team: filters.team, label: filters.label }, null).filter(matcher(filters.q));
  return countsOf(rows, staffId);
}

/**
 * One page of the list for the caller, in work order, with the counts for the nav. `next_cursor` continues the walk:
 * it is opaque, and the order it continues is the one when the walk began, so a message arriving mid-walk neither
 * repeats an item nor hides one.
 */
export function listInbox(
  db: Db,
  staffId: number | null,
  q: InboxQuery = {},
  now: Date = clockNow(),
): { items: InboxItem[]; next_cursor: string | null; counts: Counts } {
  const cursor = q.cursor === undefined ? null : decodeCursor(q.cursor);
  const asked = Number.isFinite(q.limit) ? Math.floor(q.limit as number) : INBOX_LIMIT.default;
  const limit = Math.min(Math.max(asked, INBOX_LIMIT.min), INBOX_LIMIT.max);
  const view = q.view ?? 'all';
  const filters = { kind: q.kind, team: q.team, label: q.label };
  const asof = cursor?.asof ?? now.toISOString();

  let rows = loadRows(db, { status: q.status ?? 'open', ...filters }, cursor === null ? null : cursor.asof).filter(matcher(q.q));
  if (view === 'mine') rows = rows.filter((r) => staffId !== null && r.assignee_id === staffId);
  else if (view === 'unassigned') rows = rows.filter((r) => r.assignee_id === null);
  const sorted = rows
    .map((r) => ({ r, key: keyOf(r) }))
    .filter((x) => cursor === null || compareKeys(x.key, cursor.after) > 0)
    .sort((a, b) => compareKeys(a.key, b.key));

  const page = sorted.slice(0, limit);
  const last = page[page.length - 1];
  const ctx = contextFor(db, now);
  const items: InboxItem[] = [];
  for (const { r } of page) {
    const c = getConversation(db, r.id);
    if (c) items.push(itemOf(db, c, r, ctx));
  }
  return {
    items,
    next_cursor: sorted.length > limit && last !== undefined ? encodeCursor({ asof, after: last.key }) : null,
    counts: inboxCounts(db, staffId, { ...filters, q: q.q }),
  };
}
