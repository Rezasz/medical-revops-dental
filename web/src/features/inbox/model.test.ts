import { BLOCK_REASONS, type BlockReason, type GateDecision, type InboxItem, type MessageRow, type TimelineEntry } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, errorMessage } from '../../lib/api';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import {
  APPROVE_ACTION_FAILED,
  BLOCK_REASON_TEXT,
  approveFailure,
  DEFAULT_INBOX_QUERY,
  DELIVERY_TEXT,
  INBOX_PAGE,
  REPLY_CHANNELS,
  canReply,
  cardMeta,
  cardPreview,
  createRefKeeper,
  decisionNotice,
  inboxQueryFromSearch,
  inboxReadOnly,
  isAnswer,
  inboxTabs,
  listAfter,
  listRequest,
  listTime,
  mergeEarlier,
  mergeEntries,
  pollLimit,
  promiseChip,
  replyLength,
  replyLimit,
  replyPlaceholder,
  replySendOff,
  searchFromInboxQuery,
  socialThread,
  sendOnce,
  threadSubtitle,
  timelineRows,
  titleInitials,
  withEarlier,
  type InboxQuery,
  type ListWindow,
} from './model';

// 2026-11-10 15:00 in Phoenix (UTC-7, no daylight saving), a Tuesday.
const NOW = new Date('2026-11-10T22:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function item(over: Partial<InboxItem> = {}): InboxItem {
  return {
    id: 1,
    kind: 'patient',
    channel: 'sms',
    title: 'Test Person',
    preview: 'hello',
    team: { key: 'billing', name: 'Billing' },
    assignee: null,
    priority: 'normal',
    status: 'open',
    labels: [],
    assistant: 'on',
    promise: null,
    last_activity_at: ago(MIN),
    ...over,
  };
}

describe('the inbox query', () => {
  it('the inbox query round-trips through the URL and leaves defaults out', () => {
    const q: InboxQuery = { view: 'unassigned', status: 'snoozed', kind: 'operations', team: 'front-office', label: 'urgent-care', q: 'ann lee' };
    const search = searchFromInboxQuery(q);
    expect(search.startsWith('?')).toBe(true);
    expect(inboxQueryFromSearch(new URLSearchParams(search))).toEqual(q);

    // The default is Mine, open, no filters, no search; it leaves nothing in the URL.
    expect(DEFAULT_INBOX_QUERY).toEqual({ view: 'mine', status: 'open', kind: null, team: null, label: null, q: '' });
    expect(searchFromInboxQuery(DEFAULT_INBOX_QUERY)).toBe('');
    expect(inboxQueryFromSearch(new URLSearchParams(''))).toEqual(DEFAULT_INBOX_QUERY);
    expect(searchFromInboxQuery({ ...DEFAULT_INBOX_QUERY, view: 'all' })).toBe('?view=all');
    expect(searchFromInboxQuery({ ...DEFAULT_INBOX_QUERY, status: 'resolved' })).toBe('?status=resolved');
    expect(searchFromInboxQuery({ ...DEFAULT_INBOX_QUERY, kind: 'patient', team: 'billing' })).toBe('?kind=patient&team=billing');
    // A search of spaces is no search.
    expect(searchFromInboxQuery({ ...DEFAULT_INBOX_QUERY, q: '   ' })).toBe('');
    // Characters that matter in a URL survive.
    const odd: InboxQuery = { ...DEFAULT_INBOX_QUERY, q: 'a&b=c#d é' };
    expect(inboxQueryFromSearch(new URLSearchParams(searchFromInboxQuery(odd)))).toEqual(odd);
  });

  it('bad query values fall back to the defaults', () => {
    const read = (s: string) => inboxQueryFromSearch(new URLSearchParams(s));
    expect(read('?view=everything&status=gone&kind=robot')).toEqual(DEFAULT_INBOX_QUERY);
    // The values are exact: no case folding.
    expect(read('?view=ALL&status=Open')).toEqual(DEFAULT_INBOX_QUERY);
    // One bad value does not spoil the good ones.
    expect(read('?view=nope&status=resolved&team=billing')).toEqual({ ...DEFAULT_INBOX_QUERY, status: 'resolved', team: 'billing' });
    // An empty team or label is no filter.
    expect(read('?team=&label=')).toEqual(DEFAULT_INBOX_QUERY);
  });

  it("the owner's inbox is read only, with no Mine tab and All by default", () => {
    expect(inboxReadOnly({ kind: 'owner' })).toBe(true);
    expect(inboxReadOnly({ kind: 'staff', staff_id: 3, role: 'admin' })).toBe(false);
    expect(inboxReadOnly({ kind: 'staff', staff_id: 4, role: 'staff' })).toBe(false);

    // The tabs: staff get Mine first; the owner has no Mine tab.
    expect(inboxTabs(false).map((t) => t.view)).toEqual(['mine', 'unassigned', 'all']);
    expect(inboxTabs(true).map((t) => t.view)).toEqual(['unassigned', 'all']);
    expect(inboxTabs(false).map((t) => t.label)).toEqual(['Mine', 'Unassigned', 'All']);

    // Reading the URL: nothing in it is All, and a stale view=mine reads as All.
    const read = (s: string) => inboxQueryFromSearch(new URLSearchParams(s), true);
    expect(read('').view).toBe('all');
    expect(read('?view=mine').view).toBe('all');
    expect(read('?view=unassigned').view).toBe('unassigned');
    expect(read('?view=all').view).toBe('all');
    // Staff are unchanged by the flag being false.
    expect(inboxQueryFromSearch(new URLSearchParams(''), false).view).toBe('mine');

    // Writing it: All is the owner's default and stays out; Mine reads as All; Unassigned shows.
    expect(searchFromInboxQuery({ ...DEFAULT_INBOX_QUERY, view: 'all' }, true)).toBe('');
    expect(searchFromInboxQuery({ ...DEFAULT_INBOX_QUERY, view: 'mine' }, true)).toBe('');
    expect(searchFromInboxQuery({ ...DEFAULT_INBOX_QUERY, view: 'unassigned' }, true)).toBe('?view=unassigned');
    expect(searchFromInboxQuery({ ...DEFAULT_INBOX_QUERY, view: 'all' }, false)).toBe('?view=all');
    // The owner's URL round-trips too.
    const q = read('?view=unassigned&q=lee');
    expect(read(searchFromInboxQuery(q, true))).toEqual(q);
  });
});

describe('the list', () => {
  it('card meta names the channel and team in capitals', () => {
    expect(cardMeta(item())).toBe('SMS · BILLING');
    expect(cardMeta(item({ kind: 'operations', channel: null, team: { key: 'front-office', name: 'Front Office' } }))).toBe('OPERATIONS · FRONT OFFICE');
    expect(cardMeta(item({ channel: 'whatsapp', team: null }))).toBe('WHATSAPP');
    expect(cardMeta(item({ channel: 'webchat', team: { key: 'front-office', name: 'Front Office' } }))).toBe('WEB CHAT · FRONT OFFICE');
    expect(cardMeta(item({ kind: 'operations', channel: null, team: null }))).toBe('OPERATIONS');
  });

  it('list times read now, minutes, hours, today\'s clock, yesterday, weekday and date', () => {
    const at = (ms: number) => listTime(ago(ms), NOW);
    expect(at(20_000)).toBe('now');
    expect(at(59_999)).toBe('now');
    // A clock a little ahead of the server's is still "now".
    expect(at(-30_000)).toBe('now');
    expect(at(MIN)).toBe('1m');
    expect(at(9 * MIN)).toBe('9m');
    expect(at(59 * MIN)).toBe('59m');
    expect(at(60 * MIN)).toBe('1h');
    expect(at(2 * HOUR + 30 * MIN)).toBe('2h');
    expect(at(5 * HOUR + 59 * MIN)).toBe('5h');
    // Six hours or more, the same practice day: the clock. 15:00 minus 8 hours is 7:00.
    expect(at(8 * HOUR)).toBe('7:00 AM');
    expect(at(6 * HOUR)).toBe('9:00 AM');
    // The day before, whatever the hours between (21:00 Monday is 18 hours back).
    expect(listTime('2026-11-10T04:00:00.000Z', NOW)).toBe('Yesterday');
    expect(listTime('2026-11-09T19:00:00.000Z', NOW)).toBe('Yesterday');
    // Minutes beat the calendar: ten minutes before midnight reads as minutes just after it.
    const justAfterMidnight = new Date('2026-11-10T07:05:00.000Z');
    expect(listTime('2026-11-10T06:55:00.000Z', justAfterMidnight)).toBe('10m');
    // Under 7 days back, the weekday: Fri Nov 6, Wed Nov 4.
    expect(listTime('2026-11-06T20:00:00.000Z', NOW)).toBe('Fri');
    expect(listTime('2026-11-04T20:00:00.000Z', NOW)).toBe('Wed');
    // From 7 days, the date; another year carries its year.
    expect(listTime('2026-11-03T20:00:00.000Z', NOW)).toBe('Nov 3');
    expect(listTime('2026-10-27T16:00:00.000Z', NOW)).toBe('Oct 27');
    expect(listTime('2025-12-30T16:00:00.000Z', NOW)).toBe('Dec 30, 2025');
  });

  it('promise chips: overdue and at risk are red, on track counts down, long ones show the due time', () => {
    const p = (state: 'on_track' | 'at_risk' | 'breached', minutes: number | null, due = ago(-HOUR)): InboxItem['promise'] => ({
      kind: 'first_reply',
      due_at: due,
      state,
      business_minutes_left: minutes,
    });
    expect(promiseChip(null, NOW)).toBeNull();
    expect(promiseChip(p('breached', 0), NOW)).toEqual({ text: 'Overdue', tone: 'danger' });
    expect(promiseChip(p('breached', null), NOW)).toEqual({ text: 'Overdue', tone: 'danger' });

    expect(promiseChip(p('at_risk', 12), NOW)).toEqual({ text: '12m left', tone: 'danger' });
    expect(promiseChip(p('at_risk', 0), NOW)).toEqual({ text: '0m left', tone: 'danger' });
    expect(promiseChip(p('at_risk', 135), NOW)).toEqual({ text: '2h left', tone: 'danger' });

    expect(promiseChip(p('on_track', 6), NOW)).toEqual({ text: '6m left', tone: 'muted' });
    expect(promiseChip(p('on_track', 59), NOW)).toEqual({ text: '59m left', tone: 'muted' });
    expect(promiseChip(p('on_track', 60), NOW)).toEqual({ text: '1h left', tone: 'muted' });
    expect(promiseChip(p('on_track', 599), NOW)).toEqual({ text: '9h left', tone: 'muted' });

    // 600 business minutes or more, or none counted: the due time. Due 5:00 PM today, 8:00 AM tomorrow, Friday, a date.
    expect(promiseChip(p('on_track', 600, '2026-11-11T00:00:00.000Z'), NOW)).toEqual({ text: 'Due 5:00 PM', tone: 'muted' });
    expect(promiseChip(p('on_track', 900, '2026-11-11T15:00:00.000Z'), NOW)).toEqual({ text: 'Due Tomorrow 8:00 AM', tone: 'muted' });
    expect(promiseChip(p('on_track', null, '2026-11-13T16:30:00.000Z'), NOW)).toEqual({ text: 'Due Fri 9:30 AM', tone: 'muted' });
    expect(promiseChip(p('on_track', 5000, '2026-11-24T16:00:00.000Z'), NOW)).toEqual({ text: 'Due Nov 24 9:00 AM', tone: 'muted' });
    // At risk with nothing counted keeps its red.
    expect(promiseChip(p('at_risk', null, '2026-11-11T00:00:00.000Z'), NOW)).toEqual({ text: 'Due 5:00 PM', tone: 'danger' });
  });

  it('the list window: pages append without repeats, a poll replaces what it re-read, an edit reloads from the first page', () => {
    const rows = (...ids: number[]) => ids.map((id) => item({ id, title: `Row ${id}` }));
    const win = (ids: number[], next: string | null): ListWindow => ({ items: rows(...ids), next });

    // What each step asks for.
    expect(INBOX_PAGE).toBe(50);
    expect(pollLimit(0)).toBe(50);
    expect(pollLimit(50)).toBe(50);
    expect(pollLimit(80)).toBe(80);
    expect(pollLimit(100)).toBe(100);
    expect(pollLimit(240)).toBe(100);
    const loaded = win([1, 2, 3], 'c1');
    expect(listRequest(null, 'poll')).toEqual({ cursor: null, limit: 50 });
    expect(listRequest(loaded, 'poll')).toEqual({ cursor: null, limit: 50 });
    expect(listRequest(loaded, 'more')).toEqual({ cursor: 'c1', limit: 50 });
    // After an edit the list starts over at the first page, however many were loaded.
    const deep = { items: rows(...Array.from({ length: 120 }, (_, i) => i + 1)), next: 'c9' };
    expect(listRequest(deep, 'edit')).toEqual({ cursor: null, limit: 50 });
    expect(listRequest(deep, 'poll')).toEqual({ cursor: null, limit: 100 });

    // Load more: the cursor froze each row's activity, not its status or assignee, so a row can come back; it is kept once.
    const more = listAfter(loaded, 'more', { items: rows(3, 4, 5), next_cursor: null }, 50);
    expect(more.items.map((i) => i.id)).toEqual([1, 2, 3, 4, 5]);
    expect(more.next).toBeNull();
    // The copy already shown stays; the repeat is dropped.
    const changed = listAfter(win([1, 2], 'c1'), 'more', { items: [item({ id: 2, title: 'Newer copy' }), item({ id: 6 })], next_cursor: 'c2' }, 50);
    expect(changed.items.map((i) => [i.id, i.title])).toEqual([[1, 'Row 1'], [2, 'Row 2'], [6, 'Test Person']]);
    expect(changed.next).toBe('c2');

    // A poll re-reads the first `asked` rows and replaces them; what was loaded beyond stays, once.
    const polled = listAfter(win([1, 2, 3, 4, 5], 'c1'), 'poll', { items: [item({ id: 9, title: 'New' }), item({ id: 1, title: 'Moved up' }), item({ id: 2 })], next_cursor: 'p1' }, 3);
    expect(polled.items.map((i) => i.id)).toEqual([9, 1, 2, 4, 5]);
    expect(polled.items[1]?.title).toBe('Moved up');
    // Rows beyond the re-read keep the cursor they came with; a poll that covered everything takes the new one.
    expect(polled.next).toBe('c1');
    const whole = listAfter(win([1, 2, 3], 'c1'), 'poll', { items: rows(2, 1), next_cursor: null }, 3);
    expect(whole.items.map((i) => i.id)).toEqual([2, 1]);
    expect(whole.next).toBeNull();
    // A first poll for a list with nothing yet is just the page.
    expect(listAfter(null, 'poll', { items: rows(7, 8), next_cursor: 'x' }, 50)).toEqual({ items: rows(7, 8), next: 'x' });

    // After an edit the answer replaces the window outright: nothing from the old pages survives.
    const edited = listAfter(deep, 'edit', { items: rows(4, 2), next_cursor: 'e1' }, 50);
    expect(edited).toEqual({ items: rows(4, 2), next: 'e1' });
  });
});

function entry(over: Partial<TimelineEntry> & { id: string; at: string }): TimelineEntry {
  return { type: 'message', direction: 'in', author: { kind: 'patient' }, body: 'hi', ...over };
}

describe('the server clock in the list', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetServerTime();
  });

  it("promise chips and due text read the server's day", () => {
    // The browser says Mon Nov 9; a demo jump put the server on Wed Nov 11, 07:00 in Phoenix.
    const browser = Date.parse('2026-11-09T17:00:00.000Z');
    vi.useFakeTimers();
    vi.setSystemTime(browser);
    noteServerTime('2026-11-11T14:00:00.000Z', browser);
    const due = (at: string): InboxItem['promise'] => ({ kind: 'first_reply', due_at: at, state: 'on_track', business_minutes_left: null });
    // No `now` given: today by the server's day is a bare clock, tomorrow reads "Tomorrow", not a weekday of the browser's week.
    expect(promiseChip(due('2026-11-11T22:00:00.000Z'))).toEqual({ text: 'Due 3:00 PM', tone: 'muted' });
    expect(promiseChip(due('2026-11-12T15:00:00.000Z'))).toEqual({ text: 'Due Tomorrow 8:00 AM', tone: 'muted' });
    expect(promiseChip(due('2026-11-13T16:30:00.000Z'))).toEqual({ text: 'Due Fri 9:30 AM', tone: 'muted' });
    // Seven days on by the server's clock is a date; by the browser's it would still be a weekday.
    expect(promiseChip(due('2026-11-18T16:00:00.000Z'))).toEqual({ text: 'Due Nov 18 9:00 AM', tone: 'muted' });
    // An explicit now is still taken as given.
    expect(promiseChip(due('2026-11-11T22:00:00.000Z'), new Date('2026-11-10T22:00:00.000Z'))).toEqual({ text: 'Due Tomorrow 3:00 PM', tone: 'muted' });
  });
});

describe('the thread', () => {
  it('timeline rows put the patient left and everyone else right, with names, avatars and day separators', () => {
    const entries: TimelineEntry[] = [
      entry({ id: 'm:1', at: '2026-10-27T15:00:00.000Z', body: 'Old one' }),
      entry({ id: 'm:2', at: '2026-11-09T18:00:00.000Z', body: 'Yesterday, 11:00 AM' }),
      entry({ id: 'm:3', at: '2026-11-10T15:41:00.000Z', direction: 'out', author: { kind: 'assistant', name: 'Assistant' }, delivery: 'delivered' }),
      entry({ id: 'e:4', at: '2026-11-10T15:42:00.000Z', type: 'event', author: { kind: 'system', name: 'System' }, text: 'Assigned to Jordan Lee' }),
      entry({ id: 'm:5', at: '2026-11-10T15:43:00.000Z', direction: 'out', author: { kind: 'staff', id: 3, name: 'Jordan Lee' }, delivery: 'sent' }),
      entry({ id: 'm:6', at: '2026-11-10T15:44:00.000Z', direction: 'out', author: { kind: 'break_glass' }, delivery: 'read' }),
      entry({ id: 'm:7', at: '2026-11-10T15:45:00.000Z', direction: 'out', author: { kind: 'business_phone' } }),
      entry({ id: 'm:8', at: '2026-11-10T15:46:00.000Z', direction: 'out', author: { kind: 'workflow' }, delivery: 'pending' }),
      entry({ id: 'm:9', at: '2026-11-10T15:47:00.000Z', direction: 'out', author: { kind: 'system' } }),
      entry({ id: 'm:10', at: '2026-11-10T15:48:00.000Z', type: 'note', direction: 'internal', author: { kind: 'staff', id: 3, name: 'Jordan Lee' }, body: 'Call booked' }),
      entry({ id: 'm:11', at: '2026-11-10T15:49:00.000Z', type: 'draft', direction: 'internal', author: { kind: 'assistant', name: 'Assistant' }, draft_state: 'pending' }),
      entry({ id: 'm:12', at: '2026-11-10T15:50:00.000Z', type: 'call_turn', author: { kind: 'patient' } }),
    ];
    const rows = timelineRows(entries, 'Lena Park', NOW);

    // A separator opens each day, and only a change of day makes one.
    expect(rows.filter((r) => r.type === 'day').map((r) => r.type === 'day' && r.label)).toEqual(['Tue, Oct 27', 'Yesterday', 'Today']);
    expect(rows.map((r) => r.type)).toEqual([
      'day', 'message',
      'day', 'message',
      'day', 'message', 'event', 'message', 'message', 'message', 'message', 'message', 'note', 'draft', 'call_turn',
    ]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);

    const messages = rows.filter((r): r is Extract<typeof r, { type: 'message' }> => r.type === 'message');
    // The patient is on the left with the title's initials; the name is the title, the time the practice's clock.
    expect(messages[0]).toMatchObject({ side: 'in', who: 'Lena Park', avatar: { kind: 'initials', text: 'LP' }, time: '8:00 AM', status: null, problem: false });
    expect(messages[1]).toMatchObject({ side: 'in', time: '11:00 AM' });
    // Everyone else is on the right: the assistant with the brand mark, staff and the owner with initials.
    expect(messages[2]).toMatchObject({ side: 'out', who: 'Assistant', avatar: { kind: 'brand' }, time: '8:41 AM', status: 'Delivered', problem: false });
    expect(messages[3]).toMatchObject({ side: 'out', who: 'Jordan Lee', avatar: { kind: 'initials', text: 'JL' }, status: 'Sent' });
    expect(messages[4]).toMatchObject({ side: 'out', who: 'Owner', avatar: { kind: 'initials', text: 'O' }, status: 'Read' });
    // The business phone, workflows and the system have icons.
    expect(messages[5]).toMatchObject({ side: 'out', who: 'WhatsApp phone', avatar: { kind: 'icon', icon: 'phone' }, status: null });
    expect(messages[6]).toMatchObject({ side: 'out', who: 'Workflow', avatar: { kind: 'icon', icon: 'workflow' }, status: 'Sending…' });
    expect(messages[7]).toMatchObject({ side: 'out', who: 'System', avatar: { kind: 'icon', icon: 'system' } });

    // The other kinds carry who and when, and nothing about a side.
    const by = (type: string) => rows.find((r) => r.type === type);
    expect(by('note')).toMatchObject({ who: 'Jordan Lee', time: '8:48 AM' });
    expect(by('draft')).toMatchObject({ who: 'Assistant', time: '8:49 AM' });
    expect(by('call_turn')).toMatchObject({ who: 'Lena Park', time: '8:50 AM' });
    expect(by('event')).toMatchObject({ who: 'System', time: '8:42 AM' });
    // A staff member who has since left is still someone.
    const [row] = timelineRows([entry({ id: 'm:1', at: ago(MIN), direction: 'out', author: { kind: 'staff', id: 99 } })], 'Lena Park', NOW).filter((r) => r.type === 'message');
    expect(row).toMatchObject({ who: 'Staff', avatar: { kind: 'initials', text: 'S' } });
    // A conversation titled by a phone number has no letters to take initials from.
    const [anon] = timelineRows([entry({ id: 'm:1', at: ago(MIN) })], '(623) 555-0133', NOW).filter((r) => r.type === 'message');
    expect(anon).toMatchObject({ avatar: { kind: 'initials', text: '#' } });
    expect(titleInitials('(623) 555-0133')).toBe('#');
    expect(titleInitials('Lena Park')).toBe('LP');
    expect(titleInitials('maria@example.com')).toBe('M');
    // No entries, no rows.
    expect(timelineRows([], 'Lena Park', NOW)).toEqual([]);
  });

  it('every delivery state has a text and problems are flagged', () => {
    expect(DELIVERY_TEXT).toEqual({ pending: 'Sending…', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Not delivered', blocked: 'Not sent' });
    const row = (delivery: NonNullable<TimelineEntry['delivery']>) => {
      const rows = timelineRows([entry({ id: 'm:1', at: ago(MIN), direction: 'out', author: { kind: 'staff', id: 1, name: 'Jordan Lee' }, delivery })], 'Lena Park', NOW);
      const message = rows.find((r) => r.type === 'message');
      if (message?.type !== 'message') throw new Error('no message row');
      return message;
    };
    for (const delivery of Object.keys(DELIVERY_TEXT) as (keyof typeof DELIVERY_TEXT)[]) {
      expect(row(delivery).status, delivery).toBe(DELIVERY_TEXT[delivery]);
      expect(row(delivery).problem, delivery).toBe(delivery === 'failed' || delivery === 'blocked');
    }
    // Only a message we sent has a delivery line.
    const incoming = timelineRows([entry({ id: 'm:2', at: ago(MIN), delivery: 'delivered' })], 'Lena Park', NOW).find((r) => r.type === 'message');
    expect(incoming).toMatchObject({ status: null, problem: false });
  });

  it('merging a polled page keeps one copy of each entry in time order', () => {
    const a = entry({ id: 'm:1', at: '2026-11-10T15:00:00.000Z', direction: 'out', delivery: 'pending' });
    const b = entry({ id: 'm:2', at: '2026-11-10T15:01:00.000Z' });
    const c = entry({ id: 'e:3', at: '2026-11-10T15:02:00.000Z', type: 'event', text: 'Assigned' });
    const aDelivered = { ...a, delivery: 'delivered' as const };
    const older = entry({ id: 'm:0', at: '2026-11-10T14:00:00.000Z' });
    const current = [a, b];
    const snapshot = JSON.stringify(current);

    // The poll brings the same two and a new one; the repeat of `a` is the newer copy.
    const merged = mergeEntries(current, [aDelivered, b, c]);
    expect(merged.map((e) => e.id)).toEqual(['m:1', 'm:2', 'e:3']);
    expect(merged[0]?.delivery).toBe('delivered');
    // An older page (Load earlier) goes above; the order is by time, not by arrival.
    expect(mergeEarlier(merged, [older]).map((e) => e.id)).toEqual(['m:0', 'm:1', 'm:2', 'e:3']);
    // The same page twice changes nothing.
    expect(mergeEntries(merged, merged)).toEqual(merged);
    expect(mergeEntries([], [c, b])).toEqual([b, c]);
    expect(mergeEntries(merged, [])).toEqual(merged);
    // The inputs are not touched.
    expect(JSON.stringify(current)).toBe(snapshot);
    // Entries of one instant keep the page's order, whatever order they were held in.
    const x = entry({ id: 'm:5', at: '2026-11-10T16:00:00.000Z' });
    const y = entry({ id: 'e:4', at: '2026-11-10T16:00:00.000Z', type: 'event' });
    expect(mergeEntries([x, y], [y, x]).map((e) => e.id)).toEqual(['e:4', 'm:5']);
  });

  it('loading an earlier page keeps the server\'s order across a tie at the page boundary', () => {
    const T = '2026-11-10T16:00:00.000Z';
    const held = [entry({ id: 'm:99', at: T }), entry({ id: 'm:100', at: T })];
    const earlier = [entry({ id: 'm:97', at: '2026-11-10T15:59:59.000Z' }), entry({ id: 'm:98', at: T })];
    expect(mergeEarlier(held, earlier).map((e) => e.id)).toEqual(['m:97', 'm:98', 'm:99', 'm:100']);
    // An incoming copy of a held id replaces it, in the earlier page's place.
    const again = entry({ id: 'm:99', at: T, delivery: 'delivered' });
    const out = mergeEarlier(held, [earlier[0]!, earlier[1]!, again]);
    expect(out.map((e) => e.id)).toEqual(['m:97', 'm:98', 'm:99', 'm:100']);
    expect(out[2]).toBe(again);
  });

  it("loading an earlier page goes above what is held and moves the cursor to the page's", () => {
    const T = '2026-11-10T16:00:00.000Z';
    const held = { entries: [entry({ id: 'm:99', at: T }), entry({ id: 'm:100', at: '2026-11-10T16:01:00.000Z' })], before: 'm:99' };
    const page = { timeline: [entry({ id: 'm:97', at: '2026-11-10T15:59:00.000Z' }), entry({ id: 'm:98', at: T })], next_before: 'm:97' };
    const out = withEarlier(held, page);
    // The page's entry of the boundary's instant goes before the held one: it is older in the server's order.
    expect(out.entries.map((e) => e.id)).toEqual(['m:97', 'm:98', 'm:99', 'm:100']);
    expect(out.before).toBe('m:97');
    // The first page of all: nothing earlier is left.
    expect(withEarlier(out, { timeline: [entry({ id: 'm:1', at: '2026-11-10T15:00:00.000Z' })], next_before: null })).toMatchObject({ before: null });
    expect(held.entries.map((e) => e.id)).toEqual(['m:99', 'm:100']);
  });

  it('a polled page puts held entries of an instant before the page\'s new ones', () => {
    const T = '2026-11-10T16:00:00.000Z';
    const m1 = entry({ id: 'm:1', at: T });
    const m2 = entry({ id: 'm:2', at: T, direction: 'out', delivery: 'pending' });
    const m2Delivered = { ...m2, delivery: 'delivered' as const };
    const m3 = entry({ id: 'm:3', at: T });
    const merged = mergeEntries([m1, m2], [m2Delivered, m3]);
    expect(merged.map((e) => e.id)).toEqual(['m:1', 'm:2', 'm:3']);
    expect(merged[1]).toBe(m2Delivered);
  });

  it('the thread header reads channel, team and who has it', () => {
    const c = (over: Partial<Parameters<typeof threadSubtitle>[0]> = {}) => ({ kind: 'patient' as const, channel: 'sms' as const, team: { key: 'billing', name: 'Billing' }, assignee: { id: 3, name: 'Jordan Lee' }, ...over });
    expect(threadSubtitle(c())).toBe('SMS · Billing · Assigned to Jordan Lee');
    expect(threadSubtitle(c({ assignee: null }))).toBe('SMS · Billing · Unassigned');
    expect(threadSubtitle(c({ team: null }))).toBe('SMS · Assigned to Jordan Lee');
    expect(threadSubtitle(c({ channel: 'webchat', team: null, assignee: null }))).toBe('Web chat · Unassigned');
    // An operations item reads "Operations · team".
    expect(threadSubtitle(c({ kind: 'operations', channel: null }))).toBe('Operations · Billing · Assigned to Jordan Lee');
    expect(threadSubtitle(c({ kind: 'operations', channel: null, team: null, assignee: null }))).toBe('Operations · Unassigned');
  });
});

describe('the reply', () => {
  const message = (): MessageRow => ({
    id: 7,
    conversation_id: 1,
    kind: 'message',
    direction: 'out',
    author_kind: 'staff',
    author_id: 3,
    body: 'x',
    subject: null,
    media: [],
    provider_message_id: null,
    delivery: 'blocked',
    draft_state: null,
    created_at: ago(MIN),
    updated_at: ago(MIN),
  });

  it('every block reason has a text, and a blocked send names the next window', () => {
    expect(Object.keys(BLOCK_REASON_TEXT).sort()).toEqual([...BLOCK_REASONS].sort());
    expect(BLOCK_REASON_TEXT).toEqual({
      invalid_address: "This address can't receive messages.",
      no_channel: 'No provider is connected for this channel.',
      not_allowlisted: "Demo mode: this number isn't on the demo allowlist.",
      opted_out: 'This patient opted out of this channel.',
      paused: 'Outreach is paused.',
      outside_window: 'Outside the sending window.',
      reply_cap: 'This conversation reached its reply limit.',
      daily_cap: "This patient already got today's message.",
      weekly_cap: 'This patient reached this week\'s message limit.',
      batch_cap: "This workflow reached today's limit.",
      call_state: "Calls can't take a typed reply.",
    });

    const blocked = (reason: BlockReason, next: string | null): GateDecision => ({ outcome: 'blocked', reason, message: message(), next_window_at: next });
    // Monday Nov 16, 08:00 in Phoenix.
    expect(decisionNotice(blocked('outside_window', '2026-11-16T15:00:00.000Z'))).toEqual({
      tone: 'warning',
      text: 'Not sent — Outside the sending window. Next window Mon 8:00 AM.',
    });
    expect(decisionNotice(blocked('opted_out', null))).toEqual({ tone: 'warning', text: 'Not sent — This patient opted out of this channel.' });
    for (const reason of BLOCK_REASONS) {
      const notice = decisionNotice(blocked(reason, null));
      expect(notice?.text, reason).toBe(`Not sent — ${BLOCK_REASON_TEXT[reason]}`);
    }
    // A send the provider refused is red and says nothing went.
    const failed = decisionNotice({ outcome: 'failed', message: message(), error: 'unavailable' });
    expect(failed?.tone).toBe('danger');
    expect(failed?.text).toMatch(/^Not delivered — /);
    // Sent is not a notice.
    expect(decisionNotice({ outcome: 'sent', message: { ...message(), delivery: 'sent' } })).toBeNull();
  });

  it('reply limits, placeholders and which conversations take a reply', () => {
    expect([...REPLY_CHANNELS]).toEqual(['sms', 'whatsapp', 'email', 'webchat', 'social']);
    expect(replyLimit('sms')).toBe(1600);
    expect(replyLimit('whatsapp')).toBe(4096);
    expect(replyLimit('email')).toBe(20_000);
    expect(replyLimit('webchat')).toBe(4096);
    expect(replyLimit('social')).toBe(4096);
    // Characters as a person counts them: an emoji is one.
    expect(replyLength('hi 🙂')).toBe(4);
    expect(replyLength('')).toBe(0);

    expect(replyPlaceholder({ title: 'Lena Park', channel: 'sms', patient_id: 'p-1' })).toBe('Reply to Lena by SMS');
    expect(replyPlaceholder({ title: '(480) 555-0182', channel: 'sms', patient_id: null })).toBe('Reply by SMS');
    expect(replyPlaceholder({ title: 'Lena Park', channel: 'whatsapp', patient_id: 'p-1' })).toBe('Reply to Lena by WhatsApp');
    expect(replyPlaceholder({ title: 'Lena Park', channel: 'email', patient_id: 'p-1' })).toBe('Reply to Lena by email');
    expect(replyPlaceholder({ title: 'x', channel: 'webchat', patient_id: null })).toBe('Reply by web chat');
    expect(replyPlaceholder({ title: 'x', channel: null, patient_id: null })).toBe('Reply');

    for (const channel of REPLY_CHANNELS) expect(canReply({ kind: 'patient', channel }), channel).toBe(true);
    // A call or a form cannot take a reply, and an operations item has no composer.
    expect(canReply({ kind: 'patient', channel: 'voice' })).toBe(false);
    expect(canReply({ kind: 'patient', channel: 'form' })).toBe(false);
    expect(canReply({ kind: 'patient', channel: null })).toBe(false);
    expect(canReply({ kind: 'operations', channel: null })).toBe(false);
    expect(canReply({ kind: 'operations', channel: 'sms' })).toBe(false);
  });

  it('a send nobody answered retries with the same reference, and an answer or an edit makes a new one', () => {
    let n = 0;
    const keeper = createRefKeeper(() => `ref-${++n}`);
    const first = keeper.refFor('Hello', null);
    // No answer (a dropped connection): the same words go again with the same reference.
    expect(keeper.refFor('Hello', null)).toBe(first);
    // Other words are another send.
    const edited = keeper.refFor('Hello again', null);
    expect(edited).not.toBe(first);
    // A different subject is another send too.
    expect(keeper.refFor('Hello again', 'Subject')).not.toBe(edited);
    // Any answer, a block included, ends it: the next send is new.
    const third = keeper.refFor('Hello again', 'Subject');
    keeper.answered();
    expect(keeper.refFor('Hello again', 'Subject')).not.toBe(third);
    // Every reference the real maker produces passes the server's pattern.
    const real = createRefKeeper();
    expect(real.refFor('x', null)).toMatch(/^[A-Za-z0-9_.:-]{1,128}$/);
  });

  it('a refusal ends the attempt; a server error or a dropped connection keeps its reference', () => {
    let n = 0;
    const keeper = createRefKeeper(() => `ref-${++n}`);
    const refused = [new ApiError(400, 'invalid_request'), new ApiError(409, 'conflict')];
    for (const err of refused) {
      const held = keeper.refFor('Hello', null);
      keeper.failed(err);
      expect(keeper.refFor('Hello', null), String(err.status)).not.toBe(held);
    }
    const unanswered = [new ApiError(500, 'error'), new ApiError(503, 'unavailable'), new TypeError('Failed to fetch'), new DOMException('aborted', 'AbortError')];
    for (const err of unanswered) {
      const held = keeper.refFor('Hello', null);
      keeper.failed(err);
      expect(keeper.refFor('Hello', null), err.name).toBe(held);
    }
    expect(isAnswer(new ApiError(404, 'not_found'))).toBe(true);
    expect(isAnswer(new ApiError(502, 'bad_gateway'))).toBe(false);
    expect(isAnswer('boom')).toBe(false);
  });

  it("a failed approval: a settled draft or a decided key reads the thread again; a failed proposed action also says so plainly; anything else shows the error", () => {
    expect(approveFailure(new ApiError(409, 'draft_settled'))).toEqual({ refresh: true, notice: null });
    expect(approveFailure(new ApiError(400, 'invalid_request', 'invalid: client_ref'))).toEqual({ refresh: true, notice: null });
    // The server's note in the thread names the action and its answer; the card says only that one failed.
    expect(approveFailure(new ApiError(400, 'invalid_request', 'invalid: proposed_action'))).toEqual({ refresh: true, notice: APPROVE_ACTION_FAILED });
    expect(APPROVE_ACTION_FAILED).toBe('The draft was not sent: a proposed action failed. The note in the thread says which.');
    for (const err of [
      new ApiError(400, 'invalid_request', 'invalid: body'),
      new ApiError(409, 'pending_draft'),
      new ApiError(500, 'error'),
      new TypeError('Failed to fetch'),
    ]) {
      expect(approveFailure(err)).toEqual({ refresh: false, notice: errorMessage(err) });
    }
  });

  it('a card leaves out a preview that repeats its title', () => {
    expect(cardPreview(item({ kind: 'operations', title: 'Unconfirmed visits', preview: 'Unconfirmed visits' }))).toBeNull();
    expect(cardPreview(item({ title: 'Lena Park', preview: 'How much would the crown cost' }))).toBe('How much would the crown cost');
    expect(cardPreview(item({ preview: '' }))).toBeNull();
    expect(cardPreview(item({ preview: '   ' }))).toBeNull();
  });

  it('one attempt keeps its reference while the send gets no answer, and a refusal or a decision ends it', async () => {
    let n = 0;
    const refs = createRefKeeper(() => `ref-${++n}`);
    const words = { body: 'See you Friday', subject: null };
    const seen: string[] = [];
    const outcomes: (Error | 'ok')[] = [new TypeError('Failed to fetch'), new ApiError(503, 'unavailable'), new ApiError(400, 'invalid_request'), 'ok', 'ok'];
    for (const outcome of outcomes) {
      const attempt = sendOnce(refs, words, async (client_ref) => {
        seen.push(client_ref);
        if (outcome !== 'ok') throw outcome;
        return { sent: client_ref };
      });
      // A throw comes back to the caller as it was; an answer is returned.
      if (outcome === 'ok') await expect(attempt).resolves.toEqual({ sent: seen.at(-1) });
      else await expect(attempt).rejects.toBe(outcome);
    }
    // No answer (a dropped connection, a 503): the same reference again. A refusal ends it; so does a decision.
    expect(seen).toEqual(['ref-1', 'ref-1', 'ref-1', 'ref-2', 'ref-3']);
  });
});

describe('social threads (FD-77)', () => {
  it("a social thread's card names its author, with the network and kind above", () => {
    // The server titles a social thread "{author} · {network} {DM|comment}" (socialThreadLabel).
    expect(socialThread(item({ channel: 'social', title: 'Pell T. · Instagram comment' }))).toEqual({ who: 'Pell T.', where: 'Instagram comment', comment: true });
    expect(socialThread(item({ channel: 'social', title: 'Ana · Google Business Profile DM' }))).toEqual({ who: 'Ana', where: 'Google Business Profile DM', comment: false });
    // A name that itself holds the separator keeps it: only the last one splits.
    expect(socialThread(item({ channel: 'social', title: 'Lee · Q · Facebook comment' }))).toEqual({ who: 'Lee · Q', where: 'Facebook comment', comment: true });
    // Any other channel, or a social title the server did not label, is left as it is.
    expect(socialThread(item({ channel: 'sms', title: 'Pell T. · Instagram comment' }))).toBeNull();
    expect(socialThread(item({ channel: 'social', title: 'dm:acct_ig:u_1' }))).toBeNull();
  });

  it("a comment thread's Send is disabled while the check has hits", () => {
    const hit = { key: 'treatment' as const, label: 'Mentions a treatment', match: 'crown' };
    const base = { text: 'Thanks for the kind words!', channel: 'social' as const, busy: false };
    // A DM, or any thread with no public check, sends as before.
    expect(replySendOff(base)).toBe(false);
    expect(replySendOff({ ...base, channel: 'sms' })).toBe(false);
    // A comment thread waits for the check of exactly these words…
    expect(replySendOff({ ...base, comment: { checked: null } })).toBe(true);
    expect(replySendOff({ ...base, comment: { checked: { text: 'Thanks for the kind', hits: [] } } })).toBe(true);
    // …sends when the check found nothing…
    expect(replySendOff({ ...base, comment: { checked: { text: 'Thanks for the kind words!', hits: [] } } })).toBe(false);
    // …the words as sent, without the spaces around them…
    expect(replySendOff({ ...base, text: '  Thanks for the kind words!\n', comment: { checked: { text: 'Thanks for the kind words!', hits: [] } } })).toBe(false);
    // …and stays off while hits remain.
    const unsafe = 'Glad your new crown feels great!';
    expect(replySendOff({ ...base, text: unsafe, comment: { checked: { text: unsafe, hits: [hit] } } })).toBe(true);
    // The rules every reply keeps: blank, over the channel's bound, or a send in flight.
    expect(replySendOff({ ...base, text: '   ', comment: { checked: { text: '', hits: [] } } })).toBe(true);
    expect(replySendOff({ ...base, text: 'a'.repeat(4097) })).toBe(true);
    expect(replySendOff({ ...base, busy: true, comment: { checked: { text: base.text, hits: [] } } })).toBe(true);
  });
});
