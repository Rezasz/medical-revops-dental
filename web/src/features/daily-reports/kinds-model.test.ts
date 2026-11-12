import type { DailyReport } from '@contracts';
import { describe, expect, it } from 'vitest';
import {
  DASH,
  alsoLines,
  arChange,
  arSegments,
  contactWords,
  countText,
  failedSources,
  funnelCells,
  moneyShort,
  nextVisitText,
  oldestRows,
  percentText,
  planAge,
  preparedWords,
  priorityTiles,
  reasonWords,
  shownNote,
  treatmentRows,
  trendOf,
  viaBars,
  weekWords,
  weeklyTiles,
  workflowRows,
} from './kinds-model';
import { AR, TREATMENT, WEEKLY } from './kinds-fixtures';

describe('money, change arrows and zeros', () => {
  it('money as $12.4k; change arrows and colours; zeros as dashes', () => {
    // Short dollars: thousands to one decimal, never "$12400".
    expect(moneyShort(1_240_000)).toBe('$12.4k');
    expect(moneyShort(1_200_000)).toBe('$12k');
    expect(moneyShort(120_000)).toBe('$1.2k');
    expect(moneyShort(100_000)).toBe('$1k');
    expect(moneyShort(85_000)).toBe('$850');
    expect(moneyShort(99_950)).toBe('$1k');
    expect(moneyShort(123_456_789)).toBe('$1.2M');
    expect(moneyShort(40)).toBe('<$1');
    expect(moneyShort(-120_000)).toBe('−$1.2k');
    // Zero is a dash, in money, counts and shares alike.
    expect(moneyShort(0)).toBe(DASH);
    expect(countText(0)).toBe(DASH);
    expect(countText(1240)).toBe('1,240');
    expect(percentText(0, 0)).toBe(DASH);
    expect(percentText(173, 214)).toBe('81%');

    // A rise in what is owed is the danger colour, a fall the success colour; no change and none to compare are dashes.
    expect(arChange(120_000)).toEqual({ arrow: '▲', tone: 'danger', text: '▲ $1.2k' });
    expect(arChange(-120_000)).toEqual({ arrow: '▼', tone: 'success', text: '▼ $1.2k' });
    expect(arChange(0)).toEqual({ arrow: DASH, tone: 'muted', text: DASH });
    expect(arChange(null)).toEqual({ arrow: DASH, tone: 'muted', text: DASH });
    // For a count it is the other way round: more is good.
    expect(trendOf(4, 'up')).toEqual({ arrow: '▲', tone: 'success' });
    expect(trendOf(-4, 'up')).toEqual({ arrow: '▼', tone: 'danger' });
    expect(trendOf(4, 'down')).toEqual({ arrow: '▲', tone: 'danger' });
    expect(trendOf(null, 'up')).toEqual({ arrow: DASH, tone: 'muted' });
  });
});

describe('the treatment list text', () => {
  it('tiles, the funnel and the rows read as words, with dashes for nothing', () => {
    expect(priorityTiles(TREATMENT)).toEqual([
      { priority: 'A', plans: '1', value: '$12.4k' },
      { priority: 'B', plans: DASH, value: DASH },
      { priority: 'C', plans: '62', value: '$53k' },
    ]);
    expect(shownNote(TREATMENT)).toBe('Showing the first 2 of 63 plans');
    expect(shownNote({ ...TREATMENT, rows: [], by_priority: { A: { plans: 0, value_cents: 0 }, B: { plans: 0, value_cents: 0 }, C: { plans: 0, value_cents: 0 } } })).toBeNull();
    expect(funnelCells(TREATMENT.funnel).map((c) => [c.label, c.count, c.width])).toEqual([
      ['Presented', '40', 100],
      ['Contacted', '30', 75],
      ['Replied', '10', 25],
      ['Gave a reason', DASH, 0],
      ['Scheduled', '4', 10],
      ['Completed', DASH, 0],
    ]);
    expect(funnelCells({ ...TREATMENT.funnel, stages: TREATMENT.funnel.stages.map((s) => ({ ...s, count: 0 })) }).every((c) => c.width === 0)).toBe(true);

    // Now is Monday 2026-11-16 07:30 in Phoenix; the last contact was Friday 13th at 13:00 there (three practice days ago).
    const now = Date.parse('2026-11-16T14:30:00.000Z');
    expect(treatmentRows(TREATMENT, now)).toEqual([
      { plan_id: 'tp_1', patient_id: 'p_1', who: 'Zephyrine Quillfeather', priority: 'A', items: '2', value: '$12.4k', age: '41 days', next_visit: 'Wed Nov 25', reason: 'Cost', in_workflow: true, last_contact: '3 days ago' },
      { plan_id: 'tp_2', patient_id: 'p_2', who: 'a patient', priority: 'C', items: '1', value: '$850', age: 'Today', next_visit: 'None', reason: DASH, in_workflow: false, last_contact: 'No contact yet' },
    ]);
    expect(planAge(1)).toBe('1 day');
    expect(nextVisitText('2026-12-02')).toBe('Wed Dec 2');
    expect(reasonWords('second_opinion')).toBe('Second opinion');
  });

  it('last contact counts practice days from the clock it is given', () => {
    const iso = '2026-11-15T02:00:00.000Z'; // Saturday 19:00 in Phoenix
    expect(contactWords(iso, Date.parse('2026-11-15T05:00:00.000Z'))).toBe('Today');
    expect(contactWords(iso, Date.parse('2026-11-15T14:00:00.000Z'))).toBe('Yesterday');
    expect(contactWords(iso, Date.parse('2026-11-17T14:00:00.000Z'))).toBe('3 days ago');
    // 23:30 Sunday and 00:30 Monday in Phoenix are a day apart, though two hours apart in the clock.
    expect(contactWords('2026-11-16T06:30:00.000Z', Date.parse('2026-11-16T07:30:00.000Z'))).toBe('Yesterday');
  });
});

describe('the AR aging text', () => {
  it('the four segments with shares, accounts and changes; the oldest accounts in short dollars', () => {
    const segs = arSegments(AR);
    expect(segs.map((s) => [s.label, s.money, s.accounts, Math.round(s.share), s.change.text, s.change.tone])).toEqual([
      ['0–30', '$12.4k', '12 accounts', 62, '▲ $1.2k', 'danger'],
      ['31–60', '$6k', '1 account', 30, '▼ $600', 'success'],
      ['61–90', DASH, DASH, 0, DASH, 'muted'],
      ['90+', '$1.6k', '3 accounts', 8, DASH, 'muted'],
    ]);
    expect(oldestRows(AR)).toEqual([
      { patient_id: 'p_1', who: 'Orsolya Bramblewick', total: '$900', d90_plus: '$800', in_workflow: true },
      { patient_id: 'p_2', who: 'a patient', total: '$400', d90_plus: DASH, in_workflow: false },
    ]);
    // Nothing owed: no segment has a width.
    expect(arSegments({ ...AR, buckets: AR.buckets.map((b) => ({ ...b, cents: 0 })) }).every((s) => s.share === 0)).toBe(true);
  });
});

describe('the weekly summary text', () => {
  it('six tiles, each with its arrow against the week before; dashes with none to compare with', () => {
    const tiles = weeklyTiles(WEEKLY);
    expect(tiles.map((t) => [t.id, t.value, t.delta.text, t.delta.tone])).toEqual([
      ['conversations', '214', '▲ 14', 'success'],
      ['assistant', '81%', '▲ 6 pts', 'success'], // 81% against 75%
      ['booked', '37', '▼ 3', 'danger'],
      ['recall', '12', DASH, 'muted'],
      ['cleared', '8', DASH, 'muted'],
      ['kept', '94%', '▼ 6 pts', 'danger'], // 94% against 100%
    ]);
    // The first week has nothing before it: every arrow is a dash, and a zero is a dash too.
    const first = weeklyTiles({ ...WEEKLY, previous: null, handled: { conversations: 0, by_assistant: 0 }, promises: { due: 0, kept: 0 } });
    expect(first.every((t) => t.delta.text === DASH)).toBe(true);
    expect(first.find((t) => t.id === 'conversations')?.value).toBe(DASH);
    expect(first.find((t) => t.id === 'assistant')?.value).toBe(DASH);
    expect(first.find((t) => t.id === 'kept')?.value).toBe(DASH);
  });

  it('bookings by via, the workflows table and the lines under the tiles', () => {
    expect(viaBars(WEEKLY)).toEqual([
      { label: 'Six-month recall', count: '12', width: 100 },
      { label: 'Hours, location and FAQ', count: '6', width: 50 },
      { label: 'Other', count: DASH, width: 0 },
    ]);
    expect(viaBars({ ...WEEKLY, booked: { total: 0, by_assistant: 0, by_via: [] } })).toEqual([]);
    expect(workflowRows(WEEKLY)).toEqual([
      { key: 'recall', name: 'Six-month recall', sent: '90', replied: '30', booked: '12' },
      { key: 'reactivation', name: 'Reactivation', sent: DASH, replied: DASH, booked: DASH },
    ]);
    expect(weekWords('2026-11-09', '2026-11-15')).toBe('Mon Nov 9 – Sun Nov 15');
    const lines = alsoLines(WEEKLY);
    expect(lines.map((l) => [l.label, l.text])).toEqual([
      ['Treatment plans', `12 presented · ${DASH} scheduled`],
      ['Open balances', '$124k'],
      ['Exceptions', `9 raised · ${DASH} open`],
      ['Opt-outs', DASH],
    ]);
    expect(lines[1]?.change?.text).toBe('▲ $12.4k');
    expect(alsoLines({ ...WEEKLY, ar: { total_cents: null, change_cents: null } })[1]).toMatchObject({ text: DASH, change: { text: DASH } });
  });
});

describe('the header and the sources', () => {
  it('prepared words name the team, or the admins; failed sources are named', () => {
    const at = '2026-11-16T14:30:03.000Z';
    expect(preparedWords({ prepared_at: at, team: { key: 'billing', name: 'Billing' } })).toBe('Prepared at 7:30 AM · for Billing');
    expect(preparedWords({ prepared_at: at, team: null })).toBe('Prepared at 7:30 AM · for the admins');
    const sources: DailyReport['sources'] = [
      { id: 'plans', label: 'Treatment plans', ok: true },
      { id: 'funnel', label: 'Acceptance funnel', ok: false },
    ];
    expect(failedSources(sources)).toEqual(['Acceptance funnel']);
    expect(failedSources([])).toEqual([]);
  });
});
