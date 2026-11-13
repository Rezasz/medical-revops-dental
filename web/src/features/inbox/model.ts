// The inbox screens' pure parts: the URL, the card and thread wording, the timeline's rows, the list's paging window and
// the reply's rules. Types come from FD-24's and FD-16's contracts through @contracts; nothing here touches the DOM or
// the network, and every clock reading takes `now`.

import {
  CONVERSATION_STATUSES,
  PRACTICE_TIME_ZONE,
  type BlockReason,
  type Channel,
  type ChannelErrorCode,
  type ConversationStatus,
  type GateDecision,
  type InboxItem,
  type InboxView,
  type IsoTime,
  type SessionUser,
  type TimelineEntry,
} from '@contracts';
import { ApiError, errorMessage } from '../../lib/api';
import { serverNow } from '../../lib/clock';
import { CHANNEL_LABELS, clockTime, initials, practiceToday, shortDate } from '../../lib/format';

const TZ = PRACTICE_TIME_ZONE;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// ------------------------------------------------------------------------------------------------ the URL

export interface InboxQuery {
  view: InboxView;
  status: ConversationStatus;
  kind: 'patient' | 'operations' | null;
  team: string | null;
  label: string | null;
  q: string;
}

export const DEFAULT_INBOX_QUERY: InboxQuery = { view: 'mine', status: 'open', kind: null, team: null, label: null, q: '' };

const VIEWS: readonly InboxView[] = ['mine', 'unassigned', 'all'];
/** The server's own bound on a team or label key and on a search. */
const KEY_MAX = 64;
const SEARCH_MAX = 100;

/** The break-glass owner reads the inbox and never writes to it (consultant Q2; FD-100 enforces it on the server). */
export function inboxReadOnly(user: SessionUser): boolean {
  return user.kind === 'owner';
}

/** The view a URL without one shows: Mine for staff, and All for the owner, who has nothing assigned. */
function defaultView(readOnly: boolean): InboxView {
  return readOnly ? 'all' : DEFAULT_INBOX_QUERY.view;
}

/** The view tabs, in order. The owner has no Mine. */
export function inboxTabs(readOnly: boolean): { view: InboxView; label: string }[] {
  const all: { view: InboxView; label: string }[] = [
    { view: 'mine', label: 'Mine' },
    { view: 'unassigned', label: 'Unassigned' },
    { view: 'all', label: 'All' },
  ];
  return readOnly ? all.filter((t) => t.view !== 'mine') : all;
}

const keyOf = (value: string | null): string | null => (value && value.length <= KEY_MAX ? value : null);

/** Reads the list's state back from the URL; an unknown or stale value reads as the default's. */
export function inboxQueryFromSearch(search: URLSearchParams, readOnly = false): InboxQuery {
  const view = search.get('view');
  const status = search.get('status');
  const kind = search.get('kind');
  return {
    view: VIEWS.includes(view as InboxView) && !(readOnly && view === 'mine') ? (view as InboxView) : defaultView(readOnly),
    status: (CONVERSATION_STATUSES as readonly string[]).includes(status ?? '') ? (status as ConversationStatus) : DEFAULT_INBOX_QUERY.status,
    kind: kind === 'patient' || kind === 'operations' ? kind : null,
    team: keyOf(search.get('team')),
    label: keyOf(search.get('label')),
    q: (search.get('q') ?? '').slice(0, SEARCH_MAX),
  };
}

/** '?view=…&status=…' with every default left out (the default view depends on `readOnly`); '' when all are default. */
export function searchFromInboxQuery(q: InboxQuery, readOnly = false): string {
  const params = new URLSearchParams();
  const view = readOnly && q.view === 'mine' ? 'all' : q.view;
  if (view !== defaultView(readOnly)) params.set('view', view);
  if (q.status !== DEFAULT_INBOX_QUERY.status) params.set('status', q.status);
  if (q.kind) params.set('kind', q.kind);
  if (q.team) params.set('team', q.team);
  if (q.label) params.set('label', q.label);
  if (q.q.trim()) params.set('q', q.q);
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** How many of kind, team and label are set: the number on the Filters button. */
export function activeFilters(q: InboxQuery): number {
  return [q.kind, q.team, q.label].filter((v) => v !== null).length;
}

// ------------------------------------------------------------------------------------------------ times

/** 'Mon', 'Tue' … in the practice's zone. */
function weekdayOf(date: Date): string {
  return date.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' });
}

/** Whole practice days from the practice date `from` to `to` (negative when `to` is earlier). */
function daysBetween(from: string, to: string): number {
  const at = (d: string) => {
    const [y, m, day] = d.split('-').map(Number);
    return Date.UTC(y ?? 0, (m ?? 1) - 1, day ?? 1);
  };
  return Math.round((at(to) - at(from)) / 86_400_000);
}

/**
 * The list's time: 'now', '9m', '2h', then the clock for the rest of the practice day, 'Yesterday', the weekday for
 * under a week, else the date. Minutes and hours go by the elapsed time; the rest by the practice's calendar.
 */
export function listTime(iso: IsoTime, now: Date): string {
  const then = new Date(iso);
  const ms = now.getTime() - then.getTime();
  // A clock a little ahead of the server's reads as now.
  if (ms < MINUTE) return 'now';
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`;
  if (ms < 6 * HOUR) return `${Math.floor(ms / HOUR)}h`;
  const today = practiceToday(now);
  const day = practiceToday(then);
  const back = daysBetween(day, today);
  if (back <= 0) return clockTime(iso);
  if (back === 1) return 'Yesterday';
  if (back < 7) return weekdayOf(then);
  return shortDate(day, today);
}

/** 'Mon 8:00 AM': a day within the week and its clock, for a window that opens soon. */
function weekdayClock(iso: IsoTime): string {
  return `${weekdayOf(new Date(iso))} ${clockTime(iso)}`;
}

// ------------------------------------------------------------------------------------------------ cards

/** 'SMS · BILLING', 'OPERATIONS · FRONT OFFICE', 'WHATSAPP': the small capitals above a card's title. */
export function cardMeta(item: Pick<InboxItem, 'kind' | 'channel' | 'team'>): string {
  const first = item.kind === 'operations' ? 'Operations' : item.channel ? CHANNEL_LABELS[item.channel] : 'Patient';
  return [first, item.team?.name].filter(Boolean).join(' · ').toUpperCase();
}

/** Business minutes under which a promise counts down; above it the chip names the due time. */
const COUNTDOWN_MINUTES = 600;

function countdown(minutes: number): string {
  const m = Math.max(0, minutes);
  return m < 60 ? `${Math.floor(m)}m left` : `${Math.floor(m / 60)}h left`;
}

/** 'Due 5:00 PM' today, 'Due Tomorrow 8:00 AM', 'Due Fri 9:30 AM' within the week, else 'Due Nov 24 9:00 AM'. */
function dueText(iso: IsoTime, now: Date): string {
  const today = practiceToday(now);
  const day = practiceToday(new Date(iso));
  const ahead = daysBetween(today, day);
  const when = ahead === 0 ? '' : ahead === 1 ? 'Tomorrow ' : ahead > 1 && ahead < 7 ? `${weekdayOf(new Date(iso))} ` : `${shortDate(day, today)} `;
  return `Due ${when}${clockTime(iso)}`;
}

/** The promise on a card or a thread header; red when overdue or at risk. `now` is only read for a due time. */
export function promiseChip(p: InboxItem['promise'], now: Date = serverNow()): { text: string; tone: 'danger' | 'muted' } | null {
  if (!p) return null;
  if (p.state === 'breached') return { text: 'Overdue', tone: 'danger' };
  const left = p.business_minutes_left;
  if (p.state === 'at_risk') return { text: left === null ? dueText(p.due_at, now) : countdown(left), tone: 'danger' };
  return { text: left !== null && left < COUNTDOWN_MINUTES ? countdown(left) : dueText(p.due_at, now), tone: 'muted' };
}

/** 'SMS · Billing · Assigned to Jordan Lee'; an operations item reads 'Operations · Billing'. */
export function threadSubtitle(c: { kind: 'patient' | 'operations'; channel: Channel | null; team: { name: string } | null; assignee: { name: string } | null }): string {
  const first = c.kind === 'operations' ? 'Operations' : c.channel ? CHANNEL_LABELS[c.channel] : null;
  return [first, c.team?.name, c.assignee ? `Assigned to ${c.assignee.name}` : 'Unassigned'].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------------------------------------------ the list's window

/** The rows loaded so far and the cursor to the page after them. */
export interface ListWindow {
  items: InboxItem[];
  next: string | null;
}

export const INBOX_PAGE = 50;
/** A poll re-reads what is loaded, but never more than this many rows. */
export const INBOX_POLL_MAX = 100;

export function pollLimit(loaded: number): number {
  return Math.min(INBOX_POLL_MAX, Math.max(INBOX_PAGE, loaded));
}

export type ListStep = 'poll' | 'more' | 'edit';

/**
 * What a step asks the server for. A poll re-reads from the start with as many rows as are loaded. "More" follows the
 * cursor. After an edit the list starts over at the first page: the cursor froze each row's activity and promise but
 * not its priority, status or assignee, so pages read before the edit may no longer line up.
 */
export function listRequest(win: ListWindow | null, step: ListStep): { cursor: string | null; limit: number } {
  if (step === 'poll') return { cursor: null, limit: pollLimit(win?.items.length ?? 0) };
  if (step === 'more') return { cursor: win?.next ?? null, limit: INBOX_PAGE };
  return { cursor: null, limit: INBOX_PAGE };
}

/** `page` after `current`, each conversation once: a row that moved between the two reads shows as first read. */
export function appendPage(current: InboxItem[], page: InboxItem[]): InboxItem[] {
  const seen = new Set(current.map((i) => i.id));
  return [...current, ...page.filter((i) => !seen.has(i.id))];
}

/** The window after a step's answer. `asked` is the limit the request carried. */
export function listAfter(win: ListWindow | null, step: ListStep, res: { items: InboxItem[]; next_cursor: string | null }, asked: number): ListWindow {
  const fresh: ListWindow = { items: res.items, next: res.next_cursor };
  if (!win || step === 'edit') return fresh;
  if (step === 'more') return { items: appendPage(win.items, res.items), next: res.next_cursor };
  // A poll replaces the rows it re-read; rows loaded beyond them stay, with the cursor they came with.
  const beyond = win.items.length > asked;
  return { items: appendPage(res.items, win.items.slice(asked)), next: beyond ? win.next : res.next_cursor };
}

// ------------------------------------------------------------------------------------------------ the timeline

export const DELIVERY_TEXT: Record<NonNullable<TimelineEntry['delivery']>, string> = {
  pending: 'Sending…',
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Not delivered',
  blocked: 'Not sent',
};

export type AvatarSpec = { kind: 'initials'; text: string } | { kind: 'brand' } | { kind: 'icon'; icon: 'phone' | 'workflow' | 'system' };

export type TimelineRow =
  | { type: 'day'; key: string; label: string }
  | { type: 'message'; key: string; side: 'in' | 'out'; entry: TimelineEntry; who: string; avatar: AvatarSpec; time: string; status: string | null; problem: boolean }
  | { type: 'note' | 'draft' | 'call_turn' | 'event'; key: string; entry: TimelineEntry; who: string; time: string };

const WHO: Record<string, string> = {
  patient: '',
  assistant: 'Assistant',
  business_phone: 'WhatsApp phone',
  workflow: 'Workflow',
  system: 'System',
  break_glass: 'Owner',
  staff: 'Staff',
};

/** The author's name, else what their kind is called; the patient is the conversation's title. */
function whoOf(entry: TimelineEntry, title: string): string {
  const kind = entry.author?.kind;
  if (kind === 'patient') return title;
  return entry.author?.name || (kind ? WHO[kind] : undefined) || 'System';
}

/** A conversation's initials: a title with no letters (a phone number shown as the title) reads '#', not '(5'. */
export function titleInitials(title: string): string {
  return /\p{L}/u.test(title) ? initials(title) : '#';
}

/** The picture beside an entry: initials for people, the brand mark for the assistant, an icon for the rest. */
export function avatarOf(entry: TimelineEntry, title: string): AvatarSpec {
  switch (entry.author?.kind) {
    case 'patient':
      return { kind: 'initials', text: titleInitials(title) };
    case 'assistant':
      return { kind: 'brand' };
    case 'staff':
    case 'break_glass':
      return { kind: 'initials', text: initials(whoOf(entry, title)) };
    case 'business_phone':
      return { kind: 'icon', icon: 'phone' };
    case 'workflow':
      return { kind: 'icon', icon: 'workflow' };
    default:
      return { kind: 'icon', icon: 'system' };
  }
}

/** '2026-10-27' → 'Tue, Oct 27'; the practice's today and yesterday read as words. */
function dayLabel(day: string, today: string): string {
  const back = daysBetween(day, today);
  if (back === 0) return 'Today';
  if (back === 1) return 'Yesterday';
  // Noon UTC is the same calendar day in every zone, so the weekday is the date's own.
  const weekday = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
  return `${weekday}, ${shortDate(day, today)}`;
}

/** The entries, oldest first, as rows: a separator opens each practice day. `title` names the patient. */
export function timelineRows(entries: TimelineEntry[], title: string, now: Date): TimelineRow[] {
  const today = practiceToday(now);
  const rows: TimelineRow[] = [];
  let day = '';
  for (const entry of entries) {
    const at = new Date(entry.at);
    const thisDay = practiceToday(at);
    if (thisDay !== day) {
      day = thisDay;
      rows.push({ type: 'day', key: `day:${thisDay}`, label: dayLabel(thisDay, today) });
    }
    const who = whoOf(entry, title);
    const time = clockTime(entry.at);
    if (entry.type === 'message') {
      const side = entry.direction === 'out' ? 'out' : 'in';
      const delivery = side === 'out' ? entry.delivery : undefined;
      rows.push({
        type: 'message',
        key: entry.id,
        side,
        entry,
        who,
        avatar: avatarOf(entry, title),
        time,
        status: delivery ? DELIVERY_TEXT[delivery] : null,
        problem: delivery === 'failed' || delivery === 'blocked',
      });
    } else {
      rows.push({ type: entry.type, key: entry.id, entry, who, time });
    }
  }
  return rows;
}

/** Time order; `sort` is stable, so entries of one instant keep the order they were listed in (the server's). */
function byTime(list: TimelineEntry[]): TimelineEntry[] {
  return list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * A newer page (the poll, the reader's own send) merged into the held entries: one copy of each id, the incoming one
 * winning, in time order. Within one instant, held entries the page lacks go first, then the page's own, in its order.
 */
export function mergeEntries(current: TimelineEntry[], incoming: TimelineEntry[]): TimelineEntry[] {
  const ids = new Set(incoming.map((e) => e.id));
  return byTime([...current.filter((e) => !ids.has(e.id)), ...incoming]);
}

/** An earlier page ("Load earlier") merged in: as `mergeEntries`, but within one instant the page goes before the held entries. */
export function mergeEarlier(current: TimelineEntry[], earlier: TimelineEntry[]): TimelineEntry[] {
  const ids = new Set(earlier.map((e) => e.id));
  return byTime([...earlier, ...current.filter((e) => !ids.has(e.id))]);
}

/** A card's preview line: none when it is blank or only repeats the title (an operations item's preview is its title). */
export function cardPreview(item: Pick<InboxItem, 'title' | 'preview'>): string | null {
  const text = item.preview.trim();
  return text === '' || text === item.title.trim() ? null : item.preview;
}

// ------------------------------------------------------------------------------------------------ the reply

export const BLOCK_REASON_TEXT: Record<BlockReason, string> = {
  invalid_address: "This address can't receive messages.",
  no_channel: 'No provider is connected for this channel.',
  not_allowlisted: "Demo mode: this number isn't on the demo allowlist.",
  opted_out: 'This patient opted out of this channel.',
  paused: 'Outreach is paused.',
  outside_window: 'Outside the sending window.',
  reply_cap: 'This conversation reached its reply limit.',
  daily_cap: "This patient already got today's message.",
  weekly_cap: "This patient reached this week's message limit.",
  batch_cap: "This workflow reached today's limit.",
  call_state: "Calls can't take a typed reply.",
};

/** Why a send the gate let through still did not arrive: the provider's own code in a sentence. */
export const SEND_ERROR_TEXT: Record<ChannelErrorCode, string> = {
  unauthorized: "The provider didn't accept our credentials.",
  invalid_request: "The provider didn't accept this message.",
  unavailable: "The provider isn't answering.",
  timeout: 'The provider took too long to answer.',
  blocked: 'The provider blocked this message.',
};

/** What the composer says about a send that did not go out; null when it did. */
export function decisionNotice(d: GateDecision): { tone: 'warning' | 'danger'; text: string } | null {
  if (d.outcome === 'sent') return null;
  if (d.outcome === 'failed') return { tone: 'danger', text: `Not delivered — ${SEND_ERROR_TEXT[d.error]}` };
  const window = d.next_window_at ? ` Next window ${weekdayClock(d.next_window_at)}.` : '';
  return { tone: 'warning', text: `Not sent — ${BLOCK_REASON_TEXT[d.reason]}${window}` };
}

/** The card's words when an approval's proposed action failed: the system note in the thread names the action. */
export const APPROVE_ACTION_FAILED = 'The draft was not sent: a proposed action failed. The note in the thread says which.';

/**
 * What the draft card does with a failed approval. A draft settled elsewhere (409 draft_settled), or a key already
 * decided (400 on client_ref), reads the thread again. A proposed action that failed (400 on proposed_action) does too,
 * so the server's note shows, with a plain notice. Anything else keeps the thread and shows the error.
 */
export function approveFailure(err: unknown): { refresh: boolean; notice: string | null } {
  if (err instanceof ApiError && err.status === 409 && err.code === 'draft_settled') return { refresh: true, notice: null };
  if (err instanceof ApiError && err.status === 400 && err.message === 'invalid: client_ref') return { refresh: true, notice: null };
  if (err instanceof ApiError && err.status === 400 && err.message === 'invalid: proposed_action') return { refresh: true, notice: APPROVE_ACTION_FAILED };
  return { refresh: false, notice: errorMessage(err) };
}

export const REPLY_CHANNELS: readonly Channel[] = ['sms', 'whatsapp', 'email', 'webchat', 'social'];

/** The server's own bound per channel (inbox/actions.ts). */
export function replyLimit(channel: Channel): number {
  return channel === 'sms' ? 1600 : channel === 'email' ? 20_000 : 4096;
}

/** Characters as a person counts them, as the server does: an emoji is one. */
export function replyLength(text: string): number {
  return Array.from(text).length;
}

const CHANNEL_WORDS: Partial<Record<Channel, string>> = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'email', webchat: 'web chat', social: 'social' };

/** 'Reply to Lena by SMS' with a patient linked (the title is their name), else 'Reply by SMS'. */
export function replyPlaceholder(c: { title: string; channel: Channel | null; patient_id: string | null }): string {
  const first = c.patient_id ? c.title.trim().split(/\s+/)[0] : undefined;
  const channel = c.channel ? (CHANNEL_WORDS[c.channel] ?? CHANNEL_LABELS[c.channel].toLowerCase()) : null;
  return ['Reply', first ? `to ${first}` : null, channel ? `by ${channel}` : null].filter(Boolean).join(' ');
}

/** A patient thread on a channel a message can go out on. Calls and forms cannot take a reply; operations items have no composer. */
export function canReply(c: { kind: 'patient' | 'operations'; channel: Channel | null }): boolean {
  return c.kind === 'patient' && c.channel !== null && REPLY_CHANNELS.includes(c.channel);
}

/** A reference the server's pattern takes (letters, digits and _ . : -). */
export function newClientRef(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Whether an error is the server's answer to a send: a refusal given before the gate ran (an `ApiError` below 500).
 * A server error, a dropped connection or an abort says nothing about whether the first attempt reached the gate.
 */
export function isAnswer(err: unknown): boolean {
  return err instanceof ApiError && err.status < 500;
}

/**
 * The `client_ref` of the send in hand. A send that got no answer (the network dropped) goes again with the reference it
 * had, so the gate treats the repeat as the same send; other words are another send, and any answer (a block too) ends
 * the one in hand.
 */
export function createRefKeeper(make: () => string = newClientRef) {
  let held: { ref: string; body: string; subject: string | null } | null = null;
  return {
    refFor(body: string, subject: string | null): string {
      if (held && held.body === body && held.subject === subject) return held.ref;
      held = { ref: make(), body, subject };
      return held.ref;
    },
    answered(): void {
      held = null;
    },
    /** A send that threw: only a refusal is an answer. */
    failed(err: unknown): void {
      if (isAnswer(err)) held = null;
    },
  };
}

/** What `createRefKeeper` returns. */
export type RefKeeper = ReturnType<typeof createRefKeeper>;

/** "Load earlier": the page goes above the held entries (`mergeEarlier`), and the cursor moves to the page's own. */
export function withEarlier(held: { entries: TimelineEntry[]; before: string | null }, page: { timeline: TimelineEntry[]; next_before: string | null }): { entries: TimelineEntry[]; before: string | null } {
  return { entries: mergeEarlier(held.entries, page.timeline), before: page.next_before };
}

/**
 * One attempt at a send that carries a `client_ref` (a reply, a draft's approval): the reference `refs` holds for these
 * words, then `post`. An answer ends the attempt; a throw ends it only when it is a refusal (`isAnswer`), and is rethrown.
 */
export async function sendOnce<T>(refs: RefKeeper, words: { body: string; subject: string | null }, post: (client_ref: string) => Promise<T>): Promise<T> {
  const ref = refs.refFor(words.body, words.subject);
  let res: T;
  try {
    res = await post(ref);
  } catch (err) {
    refs.failed(err);
    throw err;
  }
  refs.answered();
  return res;
}


// ------------------------------------------------------------------------------------------------ social (FD-77)

/**
 * A social thread's parts, from the title the server gives it ("Pell T. · Instagram comment", `socialThreadLabel`): the
 * author, and the network with the kind. Null for any other channel, or a title the server did not label that way.
 */
export function socialThread(c: { channel: Channel | null; title: string }): { who: string; where: string; comment: boolean } | null {
  if (c.channel !== 'social') return null;
  const m = /^(.+) · (.+ (DM|comment))$/.exec(c.title);
  if (!m) return null;
  return { who: m[1]!, where: m[2]!, comment: m[3] === 'comment' };
}

/** A public comment's thread: its address is `cm:<account>:<comment>` (FD-77's addresses). */
export function isCommentThread(c: { channel: Channel | null; address: string | null }): boolean {
  return c.channel === 'social' && c.address !== null && c.address.startsWith('cm:');
}

/** The newest answer of the public check, for exactly the words it read. */
export interface CommentCheck {
  text: string;
  hits: readonly unknown[];
}

/**
 * Whether the reply's Send is off: blank, over the channel's bound, or a send in flight; and on a public comment's thread
 * (`comment` given) also until the check (FD-70's `POST /api/reviews/check`) has read exactly these words, trimmed as
 * they are sent, and while it finds hits. The provider runs the same check and refuses any hit (FD-77); this says so
 * before anyone presses Send.
 */
export function replySendOff(s: { text: string; channel: Channel; busy: boolean; comment?: { checked: CommentCheck | null } }): boolean {
  const body = s.text.trim();
  if (s.busy || body === '' || replyLength(s.text) > replyLimit(s.channel)) return true;
  if (s.comment === undefined) return false;
  const checked = s.comment.checked;
  return checked === null || checked.text !== body || checked.hits.length > 0;
}
