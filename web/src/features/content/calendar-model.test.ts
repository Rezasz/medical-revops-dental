import type { AutomationView, CalendarDay, CalendarEntry } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import { sortTabs } from './model';
import { CONTENT_TABS } from './tabs';
import {
  agendaGroups,
  automationErrorText,
  automationLine,
  calendarQuery,
  calendarSearch,
  channelDots,
  errorTag,
  mondayOf,
  readyChip,
  runResultText,
  weekLabel,
  weekNav,
} from './calendar-model';

// Invented content. The practice's "today" is Thursday 2026-11-12, in the week of Monday 2026-11-09.
const TODAY = '2026-11-12';
const WEEK = '2026-11-09';
// 2026-11-13 12:00 in Phoenix (UTC-7, no daylight saving) is 19:00 UTC.
const NOW_MS = Date.parse('2026-11-13T19:00:00.000Z');

const entry = (o: Partial<CalendarEntry> = {}): CalendarEntry => ({
  id: 7,
  type: 'social_post',
  title: 'Three habits for brighter smiles',
  channels: ['instagram', 'facebook'],
  status: 'scheduled',
  at: '2026-11-12T16:00:00.000Z',
  ...o,
});

const DATES = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15'];
/** A week of seven days; `by` fills the days that have entries or are closed. */
const week = (by: Record<string, Partial<CalendarDay>> = {}): CalendarDay[] => DATES.map((date) => ({ date, closed: false, entries: [], ...by[date] }));

const automation = (o: Partial<AutomationView> = {}): AutomationView => ({
  key: 'review_to_post',
  label: '5★ review to post',
  trigger: 'When a 5★ review arrives → social post',
  enabled: true,
  on_since: '2026-11-02T15:00:00.000Z',
  last_run_at: '2026-11-13T17:00:00.000Z',
  made_total: 4,
  made_30d: 3,
  last_error: null,
  ...o,
});

describe('content calendar model', () => {
  it('the week label and navigation', () => {
    // The range reads as the design's "Nov 9 – 15", and names both months when the week crosses one.
    expect(weekLabel('2026-11-09')).toBe('Nov 9 – 15');
    expect(weekLabel('2026-10-26')).toBe('Oct 26 – Nov 1');
    expect(weekLabel('2026-12-28')).toBe('Dec 28, 2026 – Jan 3, 2027');

    // A date that is not a Monday reads as its own week's Monday, as the server reads it.
    expect(mondayOf('2026-11-09')).toBe('2026-11-09');
    expect(mondayOf('2026-11-12')).toBe('2026-11-09');
    expect(mondayOf('2026-11-15')).toBe('2026-11-09');
    expect(mondayOf('2026-11-16')).toBe('2026-11-16');

    // ‹ and › move by a week across a month and a year end; This week is off on this week.
    expect(weekNav('2026-11-09', TODAY)).toEqual({ prev: '2026-11-02', next: '2026-11-16', thisWeek: '2026-11-09', onThisWeek: true });
    expect(weekNav('2026-11-23', TODAY)).toMatchObject({ prev: '2026-11-16', next: '2026-11-30', onThisWeek: false });
    expect(weekNav('2026-12-28', TODAY)).toMatchObject({ prev: '2026-12-21', next: '2027-01-04' });

    // The URL carries the week and the open item, and reads back what it wrote; a bad week is dropped.
    expect(calendarSearch({ week: '2026-11-16', item: 12 })).toBe('?week=2026-11-16&item=12');
    expect(calendarSearch({ week: null, item: null })).toBe('');
    expect(calendarQuery(new URLSearchParams('week=2026-11-16&item=12'))).toEqual({ week: '2026-11-16', item: 12 });
    expect(calendarQuery(new URLSearchParams('week=2026-13-40&item=0'))).toEqual({ week: null, item: null });
    expect(calendarQuery(new URLSearchParams('week=soon'))).toEqual({ week: null, item: null });

    // The chip and its words.
    expect(readyChip(3)).toBe('3 approved, ready to schedule');
    expect(readyChip(0)).toBeNull();
  });

  it('agenda grouping on phones', () => {
    // An empty week is one collapsed group, however many days it has.
    const empty = agendaGroups(week(), '2026-11-18');
    expect(empty).toEqual([{ kind: 'quiet', from: '2026-11-09', to: '2026-11-15', label: 'Mon Nov 9 – Sun Nov 15' }]);

    // A day with entries, today (even empty) and a closed day each stand alone; runs of other empty days collapse.
    const groups = agendaGroups(
      week({
        '2026-11-10': { entries: [entry({ id: 1 }), entry({ id: 2 })] },
        '2026-11-14': { closed: true },
      }),
      TODAY,
    );
    expect(groups.map((g) => (g.kind === 'day' ? `day ${g.date}` : `quiet ${g.from}..${g.to}`))).toEqual([
      'quiet 2026-11-09..2026-11-09',
      'day 2026-11-10',
      'quiet 2026-11-11..2026-11-11',
      'day 2026-11-12',
      'quiet 2026-11-13..2026-11-13',
      'day 2026-11-14',
      'quiet 2026-11-15..2026-11-15',
    ]);
    const today = groups.find((g) => g.kind === 'day' && g.date === TODAY);
    expect(today).toMatchObject({ kind: 'day', today: true, closed: false, heading: 'Thu, Nov 12', entries: [] });
    const closed = groups.find((g) => g.kind === 'day' && g.date === '2026-11-14');
    expect(closed).toMatchObject({ closed: true, today: false, heading: 'Sat, Nov 14' });
    const busy = groups.find((g) => g.kind === 'day' && g.date === '2026-11-10');
    expect(busy).toMatchObject({ entries: [{ id: 1 }, { id: 2 }] });

    // Two or more empty days in a row are one group with a range.
    const run = agendaGroups(week({ '2026-11-09': { entries: [entry()] } }), '2026-11-09');
    expect(run.map((g) => g.kind)).toEqual(['day', 'quiet']);
    expect(run[1]).toEqual({ kind: 'quiet', from: '2026-11-10', to: '2026-11-15', label: 'Tue Nov 10 – Sun Nov 15' });

    // Today outside the shown week marks nothing.
    expect(agendaGroups(week({ '2026-11-10': { entries: [entry()] } }), '2026-11-30').every((g) => g.kind === 'quiet' || !g.today)).toBe(true);

    // A channel dot per channel, three at most, and the rest counted.
    expect(channelDots(['instagram', 'facebook'])).toEqual({ shown: ['instagram', 'facebook'], more: 0 });
    expect(channelDots(['instagram', 'facebook', 'google_business', 'youtube', 'tiktok'])).toEqual({ shown: ['instagram', 'facebook', 'google_business'], more: 2 });
  });

  it("an automation row's line and error tag", () => {
    // "Made {n} drafts in 30 days · last run {relative}", with the clock the server gave.
    expect(automationLine(automation(), NOW_MS)).toBe('Made 3 drafts in 30 days · last run 2 h ago');
    expect(automationLine(automation({ made_30d: 1, last_run_at: '2026-11-13T18:59:40.000Z' }), NOW_MS)).toBe('Made 1 draft in 30 days · last run just now');
    expect(automationLine(automation({ made_30d: 0, last_run_at: '2026-11-13T18:30:00.000Z' }), NOW_MS)).toBe('Made 0 drafts in 30 days · last run 30 min ago');
    expect(automationLine(automation({ last_run_at: '2026-11-12T12:00:00.000Z' }), NOW_MS)).toBe('Made 3 drafts in 30 days · last run yesterday');
    expect(automationLine(automation({ last_run_at: '2026-11-08T12:00:00.000Z' }), NOW_MS)).toBe('Made 3 drafts in 30 days · last run 5 days ago');
    expect(automationLine(automation({ last_run_at: null, made_30d: 0 }), NOW_MS)).toBe('Made 0 drafts in 30 days · never run');
    // A last run a little ahead of the browser's guess of the server's clock is "just now", never negative.
    expect(automationLine(automation({ last_run_at: '2026-11-13T19:00:30.000Z' }), NOW_MS)).toContain('just now');

    // Each last_error code, as the PM's words, pinned here as literals.
    expect(errorTag('no_model')).toBe('Needs an LLM key');
    expect(errorTag('no_connector')).toBe('Needs the practice system');
    expect(errorTag('content_unsafe')).toBe('A draft hit the guardrails');
    expect(errorTag('timeout')).toBe('Took too long');
    expect(errorTag('failed')).toBe("Didn't finish");
    // A code the web does not know yet is still said, in the general words.
    expect(errorTag('something_new' as never)).toBe("Didn't finish");
    expect(errorTag(null)).toBeNull();

    // Run now's answer, and each refusal in words (no key, no code, no message from the server is shown).
    expect(runResultText(0)).toBe('Nothing new to make.');
    expect(runResultText(1)).toBe('Made 1 draft. It is in review.');
    expect(runResultText(3)).toBe('Made 3 drafts. They are in review.');
    expect(automationErrorText(new ApiError(409, 'automation_off'))).toBe('Turn the automation on first.');
    expect(automationErrorText(new ApiError(429, 'rate_limited'))).toBe('Run now works once a minute. Try again shortly.');
    expect(automationErrorText(new ApiError(403, 'forbidden'))).toBe('Only admins can change automations.');
    expect(automationErrorText(new ApiError(500, 'error', 'a patient said something'))).toBe('That did not work. Try again.');
    expect(automationErrorText(new Error('boom'))).toBe('That did not work. Try again.');
  });

  it('the Calendar and Automations tabs follow the Library, for admins and staff', () => {
    expect(CONTENT_TABS.filter((t) => ['calendar', 'automations'].includes(t.key)).map((t) => [t.key, t.label, t.order, [...t.roles]])).toEqual([
      ['calendar', 'Calendar', 20, ['admin', 'staff']],
      ['automations', 'Automations', 30, ['admin', 'staff']],
    ]);
    expect(sortTabs(CONTENT_TABS, 'staff').map((t) => t.key).slice(0, 3)).toEqual(['library', 'calendar', 'automations']);
  });
});
