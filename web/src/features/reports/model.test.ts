import { describe, expect, it } from 'vitest';
import {
  afterHoursLine,
  customRangeProblem,
  failureMessage,
  handledRows,
  hourLabel,
  hourTick,
  isEmptyReport,
  keptPercent,
  keptText,
  onlineHeading,
  peakLine,
  PRESET_OPTIONS,
  rangeKey,
  kpiQuery,
  rangeForTab,
  rangeQuery,
  rangeSub,
  replyText,
  satisfactionText,
  sortTabs,
  stateLabel,
  tileViews,
  trafficRows,
  trafficTable,
  updatedText,
} from './model';

const TODAY = '2026-11-10';

describe('reports model', () => {
  it('4 s, 12 min, 1 h 05; 92 %; — for none', () => {
    expect(replyText({ median: 4, unit: 's' })).toBe('4 s');
    expect(replyText({ median: 4.4, unit: 's' })).toBe('4 s');
    expect(replyText({ median: 12, unit: 'business_min' })).toBe('12 min');
    expect(replyText({ median: 59, unit: 'business_min' })).toBe('59 min');
    expect(replyText({ median: 65, unit: 'business_min' })).toBe('1 h 05');
    expect(replyText({ median: 60, unit: 'business_min' })).toBe('1 h 00');
    expect(replyText({ median: 125, unit: 'business_min' })).toBe('2 h 05');
    // an assistant reply past a minute reads in minutes
    expect(replyText({ median: 90, unit: 's' })).toBe('2 min');
    expect(replyText(null)).toBe('—');

    expect(keptText({ kept: 23, due: 25 })).toBe('92 %');
    expect(keptText({ kept: 1, due: 3 })).toBe('33 %');
    expect(keptText({ kept: 2, due: 3 })).toBe('67 %');
    expect(keptText({ kept: 4, due: 4 })).toBe('100 %');
    expect(keptText({ kept: 0, due: 4 })).toBe('0 %');
    expect(keptText({ kept: 0, due: 0 })).toBe('—');
    expect(keptPercent({ kept: 23, due: 25 })).toBe(92);
    expect(keptPercent({ kept: 0, due: 0 })).toBeNull();

    expect(satisfactionText(null)).toBe('—');
    expect(satisfactionText({ average: 4.5, answers: 8 })).toBe('4.5');
  });

  it('peak and after-hours lines', () => {
    expect(peakLine({ weekday: 'tue', hour: 9, count: 38 })).toBe('Busiest: Tue 9 am · 38');
    expect(peakLine({ weekday: 'mon', hour: 0, count: 5 })).toBe('Busiest: Mon 12 am · 5');
    expect(peakLine({ weekday: 'sat', hour: 12, count: 2 })).toBe('Busiest: Sat 12 pm · 2');
    expect(peakLine({ weekday: 'fri', hour: 17, count: 11 })).toBe('Busiest: Fri 5 pm · 11');
    expect(peakLine(null)).toBeNull();

    expect(afterHoursLine(0.41)).toBe('After hours, the assistant took 41 % of all conversations');
    expect(afterHoursLine(0.4149)).toBe('After hours, the assistant took 41 % of all conversations');
    expect(afterHoursLine(1)).toBe('After hours, the assistant took 100 % of all conversations');
    // nothing after hours, or nothing at all: no line to say
    expect(afterHoursLine(0)).toBeNull();
    expect(afterHoursLine(null)).toBeNull();
  });

  it('range labels', () => {
    expect(PRESET_OPTIONS).toEqual([
      { value: 'today', label: 'Today' },
      { value: '7d', label: '7 days' },
      { value: '30d', label: '30 days' },
      { value: '90d', label: '90 days' },
    ]);
    expect(rangeSub({ preset: 'today' }, TODAY)).toBe('Today');
    expect(rangeSub({ preset: '7d' }, TODAY)).toBe('Last 7 days');
    expect(rangeSub({ preset: '30d' }, TODAY)).toBe('Last 30 days');
    expect(rangeSub({ preset: '90d' }, TODAY)).toBe('Last 90 days');
    expect(rangeSub({ from: '2026-10-03', to: '2026-10-12' }, TODAY)).toBe('Oct 3 – Oct 12');
    expect(rangeSub({ from: '2026-10-12', to: '2026-10-12' }, TODAY)).toBe('Oct 12');
    // a date outside this year says its year
    expect(rangeSub({ from: '2025-12-28', to: '2026-01-04' }, TODAY)).toBe('Dec 28, 2025 – Jan 4');

    expect(rangeQuery({ preset: '30d' })).toEqual({ range: '30d' });
    expect(rangeQuery({ from: '2026-10-03', to: '2026-10-12' })).toEqual({ from: '2026-10-03', to: '2026-10-12' });
    expect(rangeKey({ preset: '7d' })).not.toBe(rangeKey({ preset: '30d' }));
    expect(rangeKey({ from: '2026-10-03', to: '2026-10-12' })).not.toBe(rangeKey({ from: '2026-10-03', to: '2026-10-13' }));

    expect(customRangeProblem('2026-10-03', '2026-10-12', TODAY)).toBeNull();
    expect(customRangeProblem('', '2026-10-12', TODAY)).toBe('Pick both dates.');
    expect(customRangeProblem('2026-10-12', '2026-10-03', TODAY)).toBe('The start is after the end.');
    // 92 days inclusive is the most: 2026-08-10 to 2026-11-09
    expect(customRangeProblem('2026-08-10', '2026-11-09', TODAY)).toBeNull();
    expect(customRangeProblem('2026-08-09', '2026-11-09', TODAY)).toBe('A range is at most 92 days.');
    // 400 days before 2026-11-10 is 2025-10-06
    expect(customRangeProblem('2025-10-06', '2025-10-20', TODAY)).toBeNull();
    expect(customRangeProblem('2025-10-05', '2025-10-20', TODAY)).toBe('A range reaches back at most 400 days.');
  });

  it('hours read 12 am to 11 pm, and the axis shortens them', () => {
    expect([0, 1, 9, 12, 13, 23].map(hourLabel)).toEqual(['12 am', '1 am', '9 am', '12 pm', '1 pm', '11 pm']);
    expect([0, 6, 9, 12, 15, 23].map(hourTick)).toEqual(['12a', '6a', '9a', '12p', '3p', '11p']);
  });

  it('traffic rows and their table, one per hour', () => {
    const traffic = Array.from({ length: 24 }, (_, hour) => ({ hour, office: hour === 9 ? 5 : 0, after_hours: hour === 22 ? 3 : 0 }));
    const rows = trafficRows(traffic);
    expect(rows).toHaveLength(24);
    expect(rows[9]).toEqual({ hour: 9, label: '9a', office: 5, after_hours: 0 });
    expect(rows[22]).toEqual({ hour: 22, label: '10p', office: 0, after_hours: 3 });
    const table = trafficTable(traffic);
    expect(table.columns).toEqual(['Hour', 'Office hours', 'After hours']);
    expect(table.rows).toHaveLength(24);
    expect(table.rows[9]).toEqual(['9 am', 5, 0]);
    expect(table.rows[22]).toEqual(['10 pm', 0, 3]);
  });

  it('handled rows: kinds, the bar against the busiest row, team colours in order, and the survey line', () => {
    const rows = handledRows([
      { key: 'assistant', label: 'Assistant', conversations: 40, first_reply: { median: 4, unit: 's' }, promises: { kept: 10, due: 10 }, satisfaction: null },
      { key: 'front', label: 'Front desk', conversations: 10, first_reply: { median: 12, unit: 'business_min' }, promises: { kept: 4, due: 5 }, satisfaction: null },
      { key: 'billing', label: 'Billing', conversations: 5, first_reply: null, promises: { kept: 0, due: 0 }, satisfaction: { average: 4.5, answers: 2 } },
      { key: 'unrouted', label: 'Unrouted', conversations: 1, first_reply: null, promises: { kept: 0, due: 0 }, satisfaction: null },
    ]);
    expect(rows.map((r) => [r.key, r.kind, r.barPct])).toEqual([
      ['assistant', 'assistant', 100],
      ['front', 'team', 25],
      ['billing', 'team', 12.5],
      ['unrouted', 'unrouted', 2.5],
    ]);
    expect(rows.map((r) => r.reply)).toEqual(['4 s', '12 min', '—', '—']);
    expect(rows.map((r) => r.keptText)).toEqual(['100 %', '80 %', '—', '—']);
    expect(rows.map((r) => r.kept)).toEqual([100, 80, null, null]);
    expect(rows.map((r) => r.satisfaction)).toEqual(['—', '—', '4.5', '—']);
    // teams take the series colours in team order; the assistant and unrouted have none of their own
    expect(rows.map((r) => r.color)).toEqual([null, 'var(--series-1)', 'var(--series-2)', null]);
    // an empty report has no row to size a bar by
    expect(handledRows([])).toEqual([]);
  });

  it('who is online: the heading counts online members, and each state has its word', () => {
    const row = (staff_id: number, state: 'online' | 'away' | 'offline') => ({ staff_id, name: `Staff ${staff_id}`, title: null, teams: [], state, last_seen_at: null });
    expect(onlineHeading([row(1, 'online'), row(2, 'away'), row(3, 'online'), row(4, 'offline')])).toBe('2 online');
    expect(onlineHeading([row(1, 'away')])).toBe('0 online');
    expect(onlineHeading([])).toBe('0 online');
    expect([stateLabel('online'), stateLabel('away'), stateLabel('offline')]).toEqual(['Online', 'Away', 'Offline']);
  });

  it('updated text counts seconds, then minutes, and never reads negative', () => {
    expect(updatedText(1_000_000, 1_000_000)).toBe('Updated just now');
    expect(updatedText(1_000_000, 1_003_000)).toBe('Updated just now');
    expect(updatedText(1_000_000, 1_012_000)).toBe('Updated 12 s ago');
    expect(updatedText(1_000_000, 1_059_000)).toBe('Updated 59 s ago');
    expect(updatedText(1_000_000, 1_060_000)).toBe('Updated 1 min ago');
    expect(updatedText(1_000_000, 1_200_000)).toBe('Updated 3 min ago');
    // the server's clock moved back by a request: not a negative age
    expect(updatedText(1_000_000, 990_000)).toBe('Updated just now');
  });

  it('tiles: four, each linking to the patient inbox, the danger chip only with some at risk', () => {
    const views = tileViews({ open: 16, unattended: 3, unattended_at_risk: 2, unassigned: 7, pending_approval: 4 });
    expect(views.map((v) => [v.key, v.label, v.value, v.chip])).toEqual([
      ['open', 'Open', 16, null],
      ['unattended', 'Unattended', 3, '2 at risk'],
      ['unassigned', 'Unassigned', 7, null],
      ['pending', 'Pending approval', 4, null],
    ]);
    expect(views.map((v) => v.href)).toEqual([
      '/inbox?view=all&kind=patient',
      '/inbox?view=all&kind=patient',
      '/inbox?view=unassigned&kind=patient',
      '/inbox?view=all&kind=patient',
    ]);
    expect(tileViews({ open: 1, unattended: 1, unattended_at_risk: 0, unassigned: 0, pending_approval: 0 })[1]?.chip).toBeNull();
  });

  it('a report is empty when no episode has a peak; tabs sort by their order; failures read in words', () => {
    expect(isEmptyReport({ peak: null })).toBe(true);
    expect(isEmptyReport({ peak: { weekday: 'mon', hour: 9, count: 1 } })).toBe(false);
    expect(sortTabs([{ id: 'b', order: 20 }, { id: 'a', order: 10 }]).map((t) => t.id)).toEqual(['a', 'b']);
    expect(failureMessage('range_too_big')).toBe('That range holds too many conversations to chart. Pick a shorter one.');
    expect(failureMessage('invalid_range')).toBe('That range is not valid.');
    expect(failureMessage('network')).toBe('The report could not load.');
    expect(failureMessage('error')).toBe('The report could not load.');
  });

  it('a tab with presets keeps one it offers and sends anything else to 7 days', () => {
    const KPI_PRESETS = ['7d', '30d', '90d'] as const;
    // a preset the tab offers is kept
    for (const preset of KPI_PRESETS) expect(rangeForTab({ preset }, KPI_PRESETS)).toEqual({ preset });
    // Today, which the tab does not offer, and a custom range both go to 7 days
    expect(rangeForTab({ preset: 'today' }, KPI_PRESETS)).toEqual({ preset: '7d' });
    expect(rangeForTab({ from: '2026-11-02', to: '2026-11-09' }, KPI_PRESETS)).toEqual({ preset: '7d' });
    // a tab with its own short list sends the others to 7 days, even a custom range
    expect(rangeForTab({ preset: '90d' }, ['30d'])).toEqual({ preset: '7d' });
    // a tab with no list offers everything: the range is returned as it is
    const custom = { from: '2026-11-02', to: '2026-11-09' };
    expect(rangeForTab(custom, undefined)).toBe(custom);
    expect(rangeForTab({ preset: 'today' }, undefined)).toEqual({ preset: 'today' });
    // the page's own range is never rewritten: the same object comes back for the tab that offers it
    const picked = { preset: '30d' } as const;
    expect(rangeForTab(picked, KPI_PRESETS)).toBe(picked);
  });

  it('the KPI request carries 7d, 30d or 90d, and nothing else', () => {
    expect(kpiQuery({ preset: '7d' })).toEqual({ range: '7d' });
    expect(kpiQuery({ preset: '30d' })).toEqual({ range: '30d' });
    expect(kpiQuery({ preset: '90d' })).toEqual({ range: '90d' });
    expect(kpiQuery({ preset: 'today' })).toEqual({ range: '7d' });
    expect(kpiQuery({ from: '2026-11-02', to: '2026-11-09' })).toEqual({ range: '7d' });
  });
});
