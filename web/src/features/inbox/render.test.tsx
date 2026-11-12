import type { InboxApi, InboxItem, PatientRecord, TimelineEntry } from '@contracts';
import { readFileSync, readdirSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { INBOX_SPLIT_QUERY } from '../../lib/useMediaQuery';
import { Composer, ThreadComposer } from './Composer';
import { ConversationCard } from './ConversationCard';
import { DraftCard, type DraftContext } from './DraftCard';
import { LinkedRecord, RecordPanel, recordActions } from './RecordPanel';
import { ThreadActions, menuFor, type ConversationActions } from './ThreadActions';
import { Timeline } from './Timeline';

const NOW = new Date('2026-11-10T22:00:00.000Z');
const noop = () => {};

const item: InboxItem = {
  id: 7,
  kind: 'patient',
  channel: 'sms',
  title: 'Test Person',
  preview: 'How much would the crown cost',
  team: { key: 'billing', name: 'Billing' },
  assignee: null,
  priority: 'urgent',
  status: 'open',
  labels: [
    { key: 'a', name: 'alpha', color: 'blue' },
    { key: 'b', name: 'beta', color: 'red' },
    { key: 'c', name: 'gamma', color: 'amber' },
    { key: 'd', name: 'delta', color: 'teal' },
    { key: 'e', name: 'epsilon', color: 'gray' },
  ],
  assistant: 'on',
  promise: { kind: 'first_reply', due_at: '2026-11-10T22:30:00.000Z', state: 'at_risk', business_minutes_left: 6 },
  last_activity_at: '2026-11-10T21:51:00.000Z',
};

describe('the conversation card', () => {
  it('is one link to the thread, with its meta, time, chips, three labels and "+N"', () => {
    const html = renderToStaticMarkup(<ConversationCard item={item} to="/inbox/7?view=all" selected now={NOW} />);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="/inbox/7?view=all"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('SMS · BILLING');
    expect(html).toContain('>9m<');
    expect(html).toContain('Urgent');
    expect(html).toContain('6m left');
    for (const name of ['alpha', 'beta', 'gamma']) expect(html).toContain(name);
    expect(html).not.toContain('delta');
    expect(html).toContain('+2');
    // Not the open one: no mark, and a quiet card has no chip row.
    const quiet = renderToStaticMarkup(<ConversationCard item={{ ...item, priority: 'normal', labels: [], promise: null }} to="/inbox/7" selected={false} now={NOW} />);
    expect(quiet).not.toContain('aria-current');
    expect(quiet).not.toContain('ib-card__chips');
  });
});

describe('the timeline', () => {
  const entries: TimelineEntry[] = [
    {
      id: 'm:1',
      at: '2026-11-10T21:00:00.000Z',
      type: 'message',
      direction: 'in',
      author: { kind: 'patient' },
      body: 'Line one\nSee https://example.com/x <img src=x onerror=alert(1)> ‮evil',
    },
    { id: 'm:2', at: '2026-11-10T21:05:00.000Z', type: 'message', direction: 'out', author: { kind: 'staff', id: 3, name: 'Jordan Lee' }, subject: 'Your visit', body: 'Hello', delivery: 'failed', media: [{ kind: 'image', name: 'scan.png' }] },
    { id: 'm:3', at: '2026-11-10T21:06:00.000Z', type: 'note', direction: 'internal', author: { kind: 'staff', id: 3, name: 'Jordan Lee' }, body: 'Call booked' },
    { id: 'm:4', at: '2026-11-10T21:07:00.000Z', type: 'draft', direction: 'internal', author: { kind: 'assistant', name: 'Assistant' }, body: 'Draft words', draft_state: 'pending' },
    { id: 'e:5', at: '2026-11-10T21:08:00.000Z', type: 'event', author: { kind: 'system', name: 'System' }, text: 'Assigned to Jordan Lee' },
  ];
  const html = renderToStaticMarkup(<Timeline entries={entries} title="Test Person" now={NOW} hasEarlier onLoadEarlier={noop} loadingEarlier={false} pin={0} />);

  it('renders message text as text: no links, no markup, line breaks and direction kept to the text', () => {
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('Line one\nSee https://example.com/x');
    expect(html).toContain('dir="auto"');
  });

  it('is a polite log with day separators, entries of every kind and "Load earlier" while there are earlier ones', () => {
    expect(html).toContain('role="log"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Today');
    expect(html).toContain('Load earlier');
    expect(html).toContain('Your visit');
    expect(html).toContain('Image · scan.png');
    expect(html).toContain('Not delivered');
    expect(html).toContain('PRIVATE NOTE · Jordan Lee');
    expect(html).toContain('DRAFT · Assistant · awaiting approval');
    expect(html).toContain('Assigned to Jordan Lee');
    const none = renderToStaticMarkup(<Timeline entries={entries} title="Test Person" now={NOW} hasEarlier={false} onLoadEarlier={noop} loadingEarlier={false} pin={0} />);
    expect(none).not.toContain('Load earlier');
  });
});

describe('the layout', () => {
  it('splits at 768px, with a 320px list, in the stylesheet the screen loads', () => {
    expect(INBOX_SPLIT_QUERY).toBe('(min-width: 768px)');
    const css = readFileSync(new URL('./inbox.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.inbox--split \.ib-list \{[^}]*width:\s*320px/);
    expect(readFileSync(new URL('./index.tsx', import.meta.url), 'utf8')).toContain("import './inbox.css'");
  });

  it('styles the patient page\'s conversation link on the link itself, in patients.css', () => {
    const patients = readFileSync(new URL('../patients/patients.css', import.meta.url), 'utf8');
    expect(patients).toMatch(/(^|[\s,}])a\.prow__what\s*[,{]/m);
    // `.prow__what` is the <a>, so a rule for an <a> inside it matches nothing.
    const features = new URL('../', import.meta.url);
    const sheets = (readdirSync(features, { recursive: true }) as string[]).filter((f) => f.endsWith('.css'));
    expect(sheets.length).toBeGreaterThan(1);
    for (const f of sheets) expect(readFileSync(new URL(f, features), 'utf8'), f).not.toMatch(/\.prow__what\s+a\b/);
  });
});

// ───────────── FD-26: the thread's actions, drafts and record ─────────────

type Detail = InboxApi['GET /api/inbox/:id']['res']['conversation'];
const detail: Detail = { ...item, assignee: null, priority: 'normal', labels: [], promise: null, patient_id: null, ops_type: null, identity: 'unknown', address: '+16025550142', payload: {} };
const async200 = async () => true;
const fakeActions: ConversationActions = {
  busy: null,
  error: null,
  clearError: noop,
  say: noop,
  assign: async200,
  team: async200,
  labels: async200,
  priority: async200,
  status: async200,
  assistant: async200,
};
const draftEntry = (state: 'pending' | 'sent' | 'discarded'): TimelineEntry => ({
  id: 'm:41',
  at: '2026-11-10T21:07:00.000Z',
  type: 'draft',
  direction: 'internal',
  author: { kind: 'assistant', name: 'Assistant' },
  body: 'Friday at 9 works for a cleaning.',
  draft_state: state,
});
const context: DraftContext = { conversationId: 7, channel: 'sms', onEntry: noop, onRefresh: noop, onSent: noop };
const record = { patient: { id: 'pat_r1', first_name: 'Test', last_name: 'Person', phone: '+16025550142', email: null } } as PatientRecord;

describe('the thread actions, drafts and record', () => {
  it('the owner sees no thread actions, note tab, link or message, and a pending draft without buttons', () => {
    const header = (readOnly: boolean) =>
      renderToStaticMarkup(<ThreadActions conversation={detail} pendingDraft={false} meId={readOnly ? null : 3} readOnly={readOnly} actions={fakeActions} recordOpen={false} onToggleRecord={noop} />);
    // Staff: Show record, Resolve and the "…" menu. The owner: Show record alone.
    expect(header(false)).toContain('Resolve');
    expect(header(false)).toContain('aria-label="More actions"');
    expect(header(true)).toContain('Show record');
    expect(header(true)).not.toContain('Resolve');
    expect(header(true)).not.toContain('More actions');

    // The composer: Reply and Private note for staff; a read-only line for the owner, with no note tab.
    const composer = (readOnly: boolean, kind: 'patient' | 'operations' = 'patient') =>
      renderToStaticMarkup(<ThreadComposer conversation={{ ...detail, kind, channel: kind === 'operations' ? null : 'sms' }} readOnly={readOnly} onEntry={noop} onSent={noop} />);
    expect(composer(false)).toContain('Private note');
    expect(composer(false)).toContain('>Reply<');
    expect(composer(false, 'operations')).toContain('Private note');
    expect(composer(false, 'operations')).not.toContain('>Reply<');
    expect(composer(true)).toContain('Read only. Sign in as a staff member to reply.');
    expect(composer(true)).not.toContain('Private note');
    expect(composer(true, 'operations')).toBe('');

    // The record: staff link a patient from a search started on the number; the owner only reads.
    const panel = (readOnly: boolean) =>
      renderToStaticMarkup(<RecordPanel conversation={detail} createdAt={null} readOnly={readOnly} meId={readOnly ? null : 3} pendingDraft={false} wide actions={fakeActions} onClose={noop} onRelinked={noop} />);
    expect(panel(false)).toContain('Link a patient');
    expect(panel(false)).toContain('value="5550142"');
    expect(panel(true)).not.toContain('Link a patient');
    expect(panel(true)).not.toContain('<input');
    expect(panel(true)).toContain('No patient is linked');
    const linked = (readOnly: boolean) => renderToStaticMarkup(<LinkedRecord conversation={{ id: 7, patient_id: 'pat_r1', identity: 'unverified' }} readOnly={readOnly} onRelinked={noop} actions={undefined} />);
    expect(linked(false)).toContain('Unlink');
    expect(linked(true)).not.toContain('Unlink');
    expect(linked(true)).toContain('Not verified — the assistant won&#x27;t discuss visits or records here');
    // Message, Assign to me and Resolve on the record are staff's; the owner's record has no actions at all.
    const menu = menuFor(detail, false, 3);
    const staffActions = recordActions({ readOnly: false, menu, actions: fakeActions, meId: 3 });
    expect(staffActions).toBeDefined();
    const staffHtml = renderToStaticMarkup(<>{staffActions?.(record)}</>);
    for (const label of ['Message', 'Assign to me', 'Resolve']) expect(staffHtml).toContain(label);
    expect(recordActions({ readOnly: true, menu: [], actions: fakeActions, meId: null })).toBeUndefined();

    // A pending draft, for the owner: its state, and no buttons.
    const draft = renderToStaticMarkup(<DraftCard entry={draftEntry('pending')} who="Assistant" time="2:07 PM" />);
    expect(draft).toContain('awaiting approval');
    expect(draft).toContain('Friday at 9 works for a cleaning.');
    expect(draft).not.toContain('<button');
  });

  it('the composer\'s tablist holds its tabs and nothing else: the hint and the Macros button sit beside it', () => {
    const sms = { id: 7, title: 'Test Person', channel: 'sms' as const, patient_id: null };
    const tablist = (html: string): string => /<div[^>]*role="tablist"[^>]*>(.*?)<\/div>/s.exec(html)?.[1] ?? '';
    // Two tabs: Reply and Private note.
    const both = renderToStaticMarkup(<Composer id={7} reply={sms} onEntry={noop} onSent={noop} />);
    expect(both).toContain('Macros</button>');
    expect(tablist(both).match(/role="tab"/g)).toHaveLength(2);
    expect(tablist(both).match(/<button/g)).toHaveLength(2);
    expect(tablist(both)).not.toContain('Macros');
    // A channel that cannot take a reply: one tab, and the hint and the button still show, outside the tablist.
    const note = renderToStaticMarkup(<Composer id={7} reply={null} noReplyHint onEntry={noop} onSent={noop} />);
    expect(note).toContain('can&#x27;t take a reply');
    expect(note).toContain('Macros</button>');
    expect(tablist(note).match(/<button/g)).toHaveLength(1);
    expect(tablist(note)).not.toContain('take a reply');
    expect(tablist(note)).not.toContain('Macros');
  });

  it('a pending draft offers Approve and send, Edit and Discard; a settled one only its state', () => {
    const pending = renderToStaticMarkup(<DraftCard entry={draftEntry('pending')} who="Assistant" time="2:07 PM" context={context} />);
    expect(pending).toContain('awaiting approval');
    for (const label of ['Approve and send', 'Edit', 'Discard']) expect(pending).toContain(`>${label}</button>`);
    expect(pending.match(/<button/g)).toHaveLength(3);
    for (const [state, text] of [['sent', 'Sent'], ['discarded', 'Discarded']] as const) {
      const settled = renderToStaticMarkup(<DraftCard entry={draftEntry(state)} who="Assistant" time="2:07 PM" context={context} />);
      expect(settled, state).toContain(`DRAFT · Assistant · ${text}`);
      expect(settled, state).not.toContain('<button');
      expect(settled, state).not.toContain('awaiting approval');
    }
    // The timeline draws its draft rows as these cards.
    const html = renderToStaticMarkup(<Timeline entries={[draftEntry('pending')]} title="Test Person" now={NOW} hasEarlier={false} onLoadEarlier={noop} loadingEarlier={false} pin={0} draft={context} />);
    expect(html).toContain('Approve and send');
  });
});
