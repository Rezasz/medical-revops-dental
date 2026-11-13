import type { ChatTrigger, SiteTheme, WorkflowSummary } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkflowsContext, type WorkflowsCtx } from '../workflows/context';
import { PRACTICE, RECALL_SUMMARY } from '../workflows/fixtures';
import { ChatCompactView } from './chat/ChatCompact';
import { LiveChatView } from './chat/LiveChatTab';
import { SmsView } from './sms/SmsTab';
import { CAMPAIGN_TABS } from './tabs';

// Invented data, drawn without a DOM: `renderToStaticMarkup`, inside the Workflows context as workflows/render.test.tsx does.
const ctx = (over: Partial<WorkflowsCtx> = {}): WorkflowsCtx => ({ admin: false, narrow: false, practice: PRACTICE, busyKey: null, onSwitch: () => undefined, ...over });
const wf = (key: string, name: string, over: Partial<WorkflowSummary> = {}): WorkflowSummary => ({ ...RECALL_SUMMARY, key, name, ...over });

const sms = (props: { workflows: WorkflowSummary[]; outreachPaused?: boolean; admin: boolean; narrow?: boolean }): string =>
  renderToStaticMarkup(
    // The outer context is the loader's: who is looking is the view's own `admin`, so a context that says admin does not change it.
    <WorkflowsContext.Provider value={ctx({ admin: true })}>
      <SmsView outreachPaused={false} narrow={false} {...props} />
    </WorkflowsContext.Provider>,
  );

describe('the SMS tab', () => {
  const list = [
    wf('recall', 'Recall', { results_7d: { sent: 212, replied: 81, booked: 61, goals: 61 } }),
    wf('reactivation', 'Reactivation', { status: 'off', results_7d: { sent: 0, replied: 0, booked: 0, goals: 0 } }),
    wf('triage', 'Overdue payments check', { pattern: 'exception', cadence: null }),
  ];

  it("renders FD-45's cadence card for each campaign and no toggle for staff", () => {
    const html = sms({ workflows: list, admin: false });
    // FD-45's own card: its list item, the name, the audience, the schedule, the sample message and the week's three results.
    expect(html.match(/class="wf-card[ "]/g)).toHaveLength(2);
    for (const text of ['Recall', 'Reactivation', 'Recall due', '7 steps · −30d to +90d · 10:00', 'Hi Alex, it&#x27;s Atlantic Dental.', '212', '38%', '61', 'booked']) expect(html).toContain(text);
    expect(html).toContain('href="/workflows/recall"');
    expect(html).not.toContain('Overdue payments check');
    // Staff see the status and no switch.
    expect(html).not.toContain('role="switch"');
    expect(html).toContain('wf-status wf-status--on');
    expect(html).toContain('wf-status wf-status--off');
    // The strip, from the on ones only.
    expect(html).toContain('1 running');
    expect(html).toContain('212 sent');
    expect(html).toContain('38% replied');
    expect(html).toContain('61 booked');
    expect(html).toContain('last 7 days');
    expect(html).toContain('Previews fill in a sample first name. Each campaign is the same workflow you see on the Workflows page.');
  });

  it('gives an admin a switch on each card, and shows the paused notice', () => {
    const html = sms({ workflows: list, admin: true, outreachPaused: true });
    expect(html.match(/role="switch"/g)).toHaveLength(2);
    expect(html).not.toContain('wf-status');
    expect(html).toContain('All outreach is paused.');
    expect(sms({ workflows: list, admin: false })).not.toContain('All outreach is paused.');
  });

  it("draws FD-45's phone rows on a narrow screen, with the replied figure", () => {
    const html = sms({ workflows: list, admin: true, narrow: true });
    expect(html.match(/wf-card--narrow/g)).toHaveLength(2);
    expect(html).toContain('212 sent');
    expect(html).toContain('38% replied');
    expect(html).toContain('61 booked');
    expect(html).toContain('Pause or resume here. Create and edit campaigns on a computer, or ask the AI assistant.');
    expect(html).not.toContain('running');
  });

  it('says so when there is no campaign', () => {
    expect(sms({ workflows: [list[2]!], admin: true })).toContain('No SMS campaigns yet.');
  });
});

const trig = (id: number, over: Partial<ChatTrigger> = {}): ChatTrigger => ({
  id,
  name: `Trigger ${id}`,
  page: null,
  message: 'Tooth pain? Tell us what is happening.',
  delay_seconds: 5,
  hours: 'any',
  enabled: true,
  started_month: 0,
  booked_month: 0,
  ...over,
});
const theme: SiteTheme = { primary: '#1a3c6e', accent: '#2f9e8f', font: 'sans', mark: 'tooth' };
const chat = (props: { triggers: ChatTrigger[]; admin: boolean; theme?: SiteTheme | null }): string =>
  renderToStaticMarkup(<LiveChatView pages={[]} theme={theme} {...props} />);

describe('the live chat tab', () => {
  it("shows each trigger's path, line and month numbers, and the empty state", () => {
    const html = chat({
      admin: false,
      triggers: [
        trig(1, { name: 'Emergency page', page: { id: 4, path: '/emergency' }, started_month: 184, booked_month: 52 }),
        trig(2, { name: 'Anywhere', delay_seconds: 0, hours: 'office', enabled: false }),
      ],
    });
    expect(html).toContain('Emergency page');
    expect(html).toContain('/emergency');
    expect(html).toContain('Every page');
    expect(html).toContain('After 5 s on page · sent by the assistant · any time');
    expect(html).toContain('As soon as the page opens · sent by the assistant · office hours only');
    expect(html).toContain('184 chats started');
    expect(html).toContain('52 booked');
    expect(html).toContain('0 chats started');
    expect(html).toContain('Tooth pain? Tell us what is happening.');
    expect(html).toContain('Triggers are written by your team and shown by the chat bubble; replies come from the same assistant, under the same rules.');
    // Staff: the status, and no switch and no buttons.
    expect(html).toContain('wf-status--on');
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain('<button');

    const empty = chat({ admin: true, triggers: [] });
    expect(empty).toContain('No chat triggers yet. A trigger shows a short message from the assistant after a visitor spends a few seconds on a page.');
    expect(empty).toContain('New chat trigger');
    // Staff are told the same, with no button.
    const staffEmpty = chat({ admin: false, triggers: [] });
    expect(staffEmpty).toContain('No chat triggers yet.');
    expect(staffEmpty).not.toContain('New chat trigger');
  });

  it('gives an admin a switch, Edit and Delete on each card', () => {
    const html = chat({ admin: true, triggers: [trig(1), trig(2)] });
    expect(html.match(/role="switch"/g)).toHaveLength(2);
    expect(html.match(/>Edit</g)).toHaveLength(2);
    expect(html.match(/>Delete</g)).toHaveLength(2);
  });

  it("draws the teaser in the practice's colours, with the app's own mark, and loads nothing from the site", () => {
    const html = chat({ admin: false, triggers: [trig(1)] });
    expect(html).toContain('--chat-primary:#1a3c6e');
    expect(html).toContain('--chat-accent:#2f9e8f');
    expect(html).toContain('lucide-sparkles');
    expect(html).not.toMatch(/<img|src=|url\(/);
    // No theme (its read failed): the app's own colours, with no property set.
    expect(chat({ admin: false, triggers: [trig(1)], theme: null })).not.toContain('--chat-primary');
    // A value that is not a colour never reaches a style.
    expect(chat({ admin: false, triggers: [trig(1)], theme: { ...theme, primary: 'red; background: url(x)' } })).not.toContain('url(x)');
  });

  it('draws one row for each trigger on a narrow screen: its name, its chats and bookings, and its switch', () => {
    const triggers = [trig(1, { name: 'Emergency page', started_month: 184, booked_month: 52 })];
    const admin = renderToStaticMarkup(<ChatCompactView triggers={triggers} admin busyId={null} onToggle={() => undefined} />);
    expect(admin).toContain('Emergency page');
    expect(admin).toContain('184 chats · 52 booked');
    expect(admin).toContain('role="switch"');
    const staff = renderToStaticMarkup(<ChatCompactView triggers={triggers} admin={false} busyId={null} onToggle={() => undefined} />);
    expect(staff).not.toContain('role="switch"');
    expect(staff).toContain('wf-status--on');
    expect(renderToStaticMarkup(<ChatCompactView triggers={[]} admin busyId={null} onToggle={() => undefined} />)).toContain('No chat triggers yet.');
  });
});

describe('the Campaigns tab lines', () => {
  it('the two tab lines sit at orders 1 and 2 with Compact views', () => {
    const line = (key: string) => CAMPAIGN_TABS.find((t) => t.key === key);
    expect(line('sms')).toMatchObject({ label: 'SMS', order: 1 });
    expect(line('live_chat')).toMatchObject({ label: 'Live chat', order: 2 });
    for (const key of ['sms', 'live_chat']) {
      expect(typeof line(key)?.Compact).toBe('function');
      expect(typeof line(key)?.Panel).toBe('function');
      expect(typeof line(key)?.Actions).toBe('function');
      expect(line(key)?.roles).toBeUndefined(); // everyone sees both
    }
    const sorted = [...CAMPAIGN_TABS].sort((a, b) => a.order - b.order).map((t) => t.key);
    expect(sorted.slice(0, 2)).toEqual(['sms', 'live_chat']);
    expect(sorted.at(-1)).toBe('seo');
  });
});
