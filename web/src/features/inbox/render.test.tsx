import type { InboxItem, TimelineEntry } from '@contracts';
import { readFileSync, readdirSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { INBOX_SPLIT_QUERY } from '../../lib/useMediaQuery';
import { ConversationCard } from './ConversationCard';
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
