import type { ChatTrigger, ChatTriggerInput, SitePageSummary, WorkflowSummary } from '@contracts';
import { describe, expect, it } from 'vitest';
import { smsNoticeRange } from './m5a';
import { RECALL_SUMMARY } from '../workflows/fixtures';
import { DELAY_CHOICES, delayWords, hoursWords, monthLine, pageOptions, saveError, smsCampaigns, smsTotals, totalsStrip, triggerIssues, triggerLine } from './m5a';

// Invented data. Each workflow is Recall's summary with its own key, name, status and week.
const wf = (key: string, over: Partial<WorkflowSummary> = {}): WorkflowSummary => ({ ...RECALL_SUMMARY, key, name: key, ...over });
const week = (sent: number, replied: number, booked: number, goals = booked) => ({ sent, replied, booked, goals });

describe('smsCampaigns', () => {
  it('keeps cadences only, on first, then by sent', () => {
    const list = [
      wf('quiet-off', { status: 'off', results_7d: week(900, 0, 0) }),
      wf('b-on', { results_7d: week(40, 4, 2) }),
      wf('exceptions', { pattern: 'exception', results_7d: week(999, 0, 0) }),
      wf('a-on', { results_7d: week(40, 8, 3) }),
      wf('busy-on', { results_7d: week(212, 81, 61) }),
      wf('daily', { pattern: 'report', status: 'on', results_7d: week(500, 0, 0) }),
    ];
    // On ones by sent, highest first; equal sent by name; then the off ones. Exception and report workflows are not here.
    expect(smsCampaigns(list).map((w) => w.key)).toEqual(['busy-on', 'a-on', 'b-on', 'quiet-off']);
  });

  it('keeps cadences only, on first, then by sent (leaves its input as it was)', () => {
    const list = [wf('z', { status: 'off' }), wf('a')];
    smsCampaigns(list);
    expect(list.map((w) => w.key)).toEqual(['z', 'a']);
  });
});

describe('smsTotals', () => {
  it('counts on ones and gives null replied with nothing sent', () => {
    const list = [
      wf('one', { results_7d: week(200, 80, 60) }),
      wf('two', { results_7d: week(100, 20, 5) }),
      // A balance cadence: its goal is payment, so `goals` is not what the strip counts as booked.
      wf('balance', { goal: 'paid', results_7d: week(50, 10, 1, 30) }),
      wf('off', { status: 'off', results_7d: week(1000, 500, 400) }),
      wf('exception', { pattern: 'exception', results_7d: week(1000, 500, 400) }),
    ];
    // sent 350, replied 110 -> 31.4%, booked 66; the off and non-cadence ones are left out.
    expect(smsTotals(list)).toEqual({ on: 3, sent: 350, replied_pct: 31, booked: 66 });
    expect(smsTotals([wf('quiet', { results_7d: week(0, 0, 0) })])).toEqual({ on: 1, sent: 0, replied_pct: null, booked: 0 });
    expect(smsTotals([])).toEqual({ on: 0, sent: 0, replied_pct: null, booked: 0 });
  });

  it('shows the strip in its words, a dash for a missing percentage', () => {
    expect(totalsStrip({ on: 3, sent: 350, replied_pct: 31, booked: 66 }).map((s) => `${s.value} ${s.label}`)).toEqual(['3 running', '350 sent', '31% replied', '66 booked']);
    expect(totalsStrip({ on: 0, sent: 0, replied_pct: null, booked: 0 }).map((s) => `${s.value} ${s.label}`)).toEqual(['0 running', '0 sent', '— replied', '0 booked']);
  });
});

const trigger = (over: Partial<ChatTrigger> = {}): ChatTrigger => ({
  id: 1,
  name: 'Emergency page',
  page: { id: 4, path: '/emergency' },
  message: 'Tooth pain? Tell us what is happening.',
  delay_seconds: 5,
  hours: 'any',
  enabled: true,
  started_month: 184,
  booked_month: 52,
  ...over,
});

describe('trigger words', () => {
  it('delay and hours words', () => {
    expect(delayWords(0)).toBe('As soon as the page opens');
    expect(delayWords(5)).toBe('After 5 s on page');
    expect(delayWords(120)).toBe('After 120 s on page');
    expect(hoursWords('any')).toBe('any time');
    expect(hoursWords('office')).toBe('office hours only');
    expect(triggerLine(trigger())).toBe('After 5 s on page · sent by the assistant · any time');
    expect(triggerLine(trigger({ delay_seconds: 0, hours: 'office' }))).toBe('As soon as the page opens · sent by the assistant · office hours only');
    expect([...DELAY_CHOICES]).toEqual([0, 5, 10, 20, 30, 60, 120]);
  });

  it("monthLine reads zero as '0 chats started · 0 booked this month'", () => {
    expect(monthLine(trigger())).toBe('184 chats started · 52 booked this month');
    expect(monthLine(trigger({ started_month: 0, booked_month: 0 }))).toBe('0 chats started · 0 booked this month');
    expect(monthLine(trigger({ started_month: 1, booked_month: 1 }))).toBe('1 chat started · 1 booked this month');
  });
});

const input = (over: Partial<ChatTriggerInput> = {}): ChatTriggerInput => ({
  name: 'Emergency page',
  page_id: 4,
  message: 'Tooth pain? Tell us what is happening.',
  delay_seconds: 5,
  hours: 'any',
  enabled: true,
  ...over,
});

describe('triggerIssues', () => {
  it("mirrors FD-69's limits", () => {
    expect(triggerIssues(input())).toEqual([]);
    // The server trims first: the limits are on the trimmed words.
    expect(triggerIssues(input({ name: 'n'.repeat(60) }))).toEqual([]);
    expect(triggerIssues(input({ name: 'n'.repeat(61) }))).toHaveLength(1);
    expect(triggerIssues(input({ name: '   ' }))).toHaveLength(1);
    expect(triggerIssues(input({ name: `  ${'n'.repeat(60)}  ` }))).toEqual([]);
    expect(triggerIssues(input({ message: 'm'.repeat(160) }))).toEqual([]);
    expect(triggerIssues(input({ message: 'm'.repeat(161) }))).toHaveLength(1);
    expect(triggerIssues(input({ message: '\n ' }))).toHaveLength(1);
    expect(triggerIssues(input({ message: ` ${'m'.repeat(160)} ` }))).toEqual([]);
    expect(triggerIssues(input({ delay_seconds: 0 }))).toEqual([]);
    expect(triggerIssues(input({ delay_seconds: 120 }))).toEqual([]);
    expect(triggerIssues(input({ delay_seconds: -1 }))).toHaveLength(1);
    expect(triggerIssues(input({ delay_seconds: 121 }))).toHaveLength(1);
    expect(triggerIssues(input({ delay_seconds: 2.5 }))).toHaveLength(1);
    expect(triggerIssues(input({ name: '', message: '', delay_seconds: 500 }))).toHaveLength(3);
  });
});

describe('the dialog\'s page choice', () => {
  const sp = (id: number, path: string, nav_label: string, state: SitePageSummary['state']): SitePageSummary => ({
    id,
    key: nav_label.toLowerCase(),
    path,
    nav_label,
    in_nav: true,
    state,
    published_at: null,
    published_by: null,
    views_30d: 0,
    visitors_30d: 0,
    conversions_30d: 0,
    conversion_rate: null,
  });
  const pages = [sp(1, '/', 'Home', 'published'), sp(2, '/emergency', 'Emergency', 'draft_changes'), sp(3, '/soon', 'Soon', 'unpublished')];
  it('lists Every page and the published pages, and keeps a trigger\'s own page that has since been unpublished', () => {
    expect(pageOptions(pages, null).map((o) => o.value)).toEqual(['', '1', '2']);
    expect(pageOptions(pages, null)[0]!.label).toBe('Every page');
    expect(pageOptions(pages, { id: 3, path: '/soon' }).map((o) => [o.value, o.label])).toEqual([
      ['', 'Every page'],
      ['1', 'Home (/)'],
      ['2', 'Emergency (/emergency)'],
      ['3', '/soon (not published)'],
    ]);
  });
});

describe('what a refused save says', () => {
  it("a guardrail lists FD-69's words for the hit keys, and the other codes each say one line", () => {
    expect(saveError('guardrail', 'amount, guarantee')).toEqual({ line: null, hits: ['A price or an amount', 'A promise about coverage or results'], fields: [] });
    expect(saveError('limit', '').line).toBe('A site can have up to 20 chat triggers.');
    expect(saveError('unknown_page', '').line).toBe('That page is no longer published. Pick another.');
    expect(saveError('not_found', '').line).toBe('This chat trigger was deleted. Close and refresh.');
    expect(saveError('network', '').line).toBe("Couldn't save. Try again.");
    expect(saveError('forbidden', '').line).toBe("Couldn't save. Try again.");
    expect(saveError('invalid', 'name, delay_seconds')).toEqual({ line: 'Check the name, the delay.', hits: [], fields: ['name', 'delay_seconds'] });
  });
});

describe('the demo-data note on the SMS tab', () => {
  it('counts the 7 days the strip reads, up to now', () => {
    expect(smsNoticeRange(Date.parse('2026-11-10T17:00:00.000Z'))).toEqual({ from: '2026-11-03T17:00:00.000Z', to: '2026-11-10T17:00:00.000Z' });
  });
});
