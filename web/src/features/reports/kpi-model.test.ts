import type { KpiReport, KpiUnavailable, KpiUnit, KpiView } from '@contracts';
import { describe, expect, it } from 'vitest';
import {
  arSegments,
  containmentRows,
  countsLine,
  deltaOf,
  fixLink,
  groupsOf,
  heroOf,
  outcomeRows,
  partsOf,
  reasonText,
  trendRows,
  valueText,
} from './kpi-model';

// Invented figures throughout.
function ok(over: Partial<Extract<KpiView['value'], { state: 'ok' }>> = {}): KpiView['value'] {
  return { state: 'ok', value: 50, unit: 'pct', numerator: null, denominator: null, previous: null, ...over };
}
function view(over: Partial<KpiView> = {}): KpiView {
  return { key: 'containment', group: 'front_desk', label: 'Resolved by the assistant', how: 'h', window: 'range', window_label: '7 days', source: 's', better: 'higher', noun: null, value: ok(), ...over };
}
const off = (reason: KpiUnavailable, detail = ''): KpiView['value'] => ({ state: 'unavailable', reason, detail });

describe('KPI model', () => {
  it('values in words per unit ($62, 4 s, 12 min, 3.2 days, 18 per 100)', () => {
    const cases: [number, KpiUnit, string][] = [
      [6200, 'cents', '$62'],
      [107424, 'cents', '$1,074'],
      [6249.6, 'cents', '$62'],
      [4, 'seconds', '4 s'],
      [3.6, 'seconds', '4 s'],
      [12, 'business_min', '12 min'],
      [65, 'business_min', '1 h 05'],
      [3.2, 'business_days', '3.2 days'],
      [3.24, 'business_days', '3.2 days'],
      [18, 'per_100', '18 per 100'],
      [18.4, 'per_100', '18 per 100'],
      [74, 'pct', '74 %'],
      [73.6, 'pct', '74 %'],
      [0, 'pct', '0 %'],
      [0.27, 'pct', '0.3 %'],
      [12.4, 'pct', '12 %'],
      [1204, 'count', '1,204'],
      [3.5, 'count', '3.5'],
      [0, 'count', '0'],
      [31, 'hours', '31 h'],
      [30.6, 'hours', '31 h'],
      [45, 'minutes', '45 min'],
      [390, 'minutes', '6 h 30 min'],
      [360, 'minutes', '6 h'],
      [4.8, 'rating', '4.8'],
      [4, 'rating', '4.0'],
    ];
    for (const [value, unit, text] of cases) expect(valueText(value, unit), `${value} ${unit}`).toBe(text);
  });

  it('delta colour by better', () => {
    const up = (better: KpiView['better'], value: number, previous: number, unit: KpiUnit = 'pct') => deltaOf(view({ better, value: ok({ value, previous, unit }) }));
    // higher is better: up is success, down is danger
    expect(up('higher', 74, 70)).toMatchObject({ text: '▲ 4 pts', tone: 'success' });
    expect(up('higher', 66, 70)).toMatchObject({ text: '▼ 4 pts', tone: 'danger' });
    // lower is better: the colours swap, the arrow still points the way it moved
    expect(up('lower', 74, 70)).toMatchObject({ text: '▲ 4 pts', tone: 'danger' });
    expect(up('lower', 66, 70)).toMatchObject({ text: '▼ 4 pts', tone: 'success' });
    // no better way: neutral
    expect(up(null, 74, 70)).toMatchObject({ text: '▲ 4 pts', tone: 'neutral' });
    // the change is in the unit
    expect(up('lower', 6200, 10500, 'cents')).toMatchObject({ text: '▼ $43', tone: 'success' });
    expect(up('lower', 6, 4, 'seconds')).toMatchObject({ text: '▲ 2 s', tone: 'danger' });
    expect(up('lower', 3.5, 3.0, 'business_days')).toMatchObject({ text: '▲ 0.5 days', tone: 'danger' });
    // a change that rounds to nothing shows as none, in no colour
    expect(up('higher', 70.2, 70)).toEqual({ text: 'No change', tone: 'neutral', vs: 'the previous 7 days' });
    expect(up('higher', 70, 70)).toMatchObject({ text: 'No change', tone: 'neutral' });
    expect(up('lower', 6200, 6240, 'cents')).toMatchObject({ text: 'No change', tone: 'neutral' });
    // no previous period, or an unavailable figure: no delta at all
    expect(deltaOf(view({ value: ok({ previous: null }) }))).toBeNull();
    expect(deltaOf(view({ value: off('no_data') }))).toBeNull();
    // what it is against
    expect(deltaOf(view({ window: 'month', window_label: 'This month', value: ok({ value: 200, previous: 250, unit: 'cents' }) }))?.vs).toBe('last month');
    expect(deltaOf(view({ window_label: '30 days', value: ok({ value: 80, previous: 70 }) }))?.vs).toBe('the previous 30 days');
  });

  it('unavailable reasons in words', () => {
    const reasons: KpiUnavailable[] = ['no_connector', 'timed_out', 'no_data', 'too_few', 'no_report', 'not_measured', 'failed'];
    const words = reasons.map(reasonText);
    expect(words).toEqual([
      'Not connected yet',
      'Took too long to answer',
      'Nothing to count in this range',
      'Too few to show yet',
      'No report yet',
      'Not measured yet',
      "Couldn't count this right now",
    ]);
    expect(new Set(words).size).toBe(7);
  });

  it('fix links for a missing connector or report, and none for other reasons', () => {
    const link = (key: string, reason: KpiUnavailable) => fixLink(view({ key, value: off(reason) }));
    expect(link('open_chair_time', 'no_connector')).toEqual({ href: '/settings/integrations#ig-practice', label: 'Open Integrations' });
    for (const key of ['cost_per_booked', 'rating', 'review_reply_time', 'visibility']) {
      expect(link(key, 'no_connector'), key).toEqual({ href: '/settings/integrations#ig-growth', label: 'Open Integrations' });
    }
    expect(link('unscheduled_treatment', 'no_report')).toEqual({ href: '/workflows/treatment_list', label: 'Open the report' });
    expect(link('ar_over', 'no_report')).toEqual({ href: '/workflows/ar_aging', label: 'Open the report' });
    // a reason with no screen to fix it, and a key the reason does not fit, link nowhere
    for (const reason of ['timed_out', 'no_data', 'too_few', 'not_measured', 'failed'] as const) {
      expect(link('open_chair_time', reason), reason).toBeNull();
      expect(link('ar_over', reason), reason).toBeNull();
    }
    expect(link('containment', 'no_connector')).toBeNull();
    expect(link('rating', 'no_report')).toBeNull();
    // a figure that is there has no fix
    expect(fixLink(view({ key: 'rating', value: ok() }))).toBeNull();
  });

  it('the hero band: a weekly line for containment only, no delta for recall population, cost per booked against last month', () => {
    const report: KpiReport = {
      range: { from: '2026-11-04', to: '2026-11-10', days: 7 },
      demo: null,
      kpis: [
        view({ key: 'transfer_rate', value: ok({ value: 20, previous: 10 }) }),
        view({ key: 'containment', value: ok({ value: 74, previous: 70 }) }),
        view({ key: 'recall_population', window: 'now', window_label: 'Now', better: null, value: ok({ value: 120, unit: 'count', previous: 100 }) }),
        view({ key: 'cost_per_booked', window: 'month', window_label: 'This month', better: 'lower', value: ok({ value: 23200, unit: 'cents', previous: 27500 }) }),
      ],
      charts: {
        containment_weekly: [
          { week: '2026-10-05', pct: null },
          { week: '2026-10-12', pct: 60 },
          { week: '2026-10-19', pct: 66 },
        ],
        treatment_funnel: null,
        ar_aging: null,
        calls_by_outcome: null,
        site_trend: null,
      },
    };
    const hero = heroOf(report);
    expect(hero.map((h) => h.view.key)).toEqual(['containment', 'recall_population', 'cost_per_booked']);
    const [containment, recall, cost] = hero;
    expect(containment!.spark).toEqual([60, 66]);
    expect(containment!.delta).toMatchObject({ text: '▲ 4 pts', tone: 'success', vs: 'the previous 7 days' });
    // recall population is a "now" figure: no delta even when the server sent a previous, and no line
    expect(recall!.delta).toBeNull();
    expect(recall!.spark).toBeNull();
    // cost per booked: its delta is against last month, lower is better, and it has no line
    expect(cost!.delta).toMatchObject({ text: '▼ $43', tone: 'success', vs: 'last month' });
    expect(cost!.spark).toBeNull();
    // a chart that could not be built draws no line, and an unavailable figure has no delta
    const broken = heroOf({ ...report, kpis: [view({ key: 'containment', value: off('failed') })], charts: { ...report.charts, containment_weekly: null } });
    expect(broken).toHaveLength(1);
    expect(broken[0]).toMatchObject({ delta: null, spark: null });
  });

  it('the groups hold the other figures, in the report order, under their titles', () => {
    const kpis = [
      view({ key: 'containment' }),
      view({ key: 'transfer_rate' }),
      view({ key: 'new_patient_conversion', group: 'patients' }),
      view({ key: 'recall_population', group: 'patients' }),
      view({ key: 'rating', group: 'growth' }),
    ];
    const groups = groupsOf(kpis);
    expect(groups.map((g) => [g.title, g.views.map((v) => v.key)])).toEqual([
      ['Front desk', ['transfer_rate']],
      ['Patients', ['new_patient_conversion']],
      ['Growth', ['rating']],
    ]);
  });

  it('counts and parts read in their own units', () => {
    expect(countsLine(view({ noun: 'conversations', value: ok({ numerator: 312, denominator: 412 }) }))).toBe('312 of 412 conversations');
    expect(countsLine(view({ noun: 'visitors', value: ok({ numerator: 1204, denominator: 5000 }) }))).toBe('1,204 of 5,000 visitors');
    expect(countsLine(view({ noun: null, value: ok({ numerator: 3, denominator: 4 }) }))).toBeNull();
    expect(countsLine(view({ noun: 'plans', value: ok({ numerator: null, denominator: 4 }) }))).toBeNull();
    expect(countsLine(view({ noun: 'plans', value: off('no_data') }))).toBeNull();
    expect(
      partsOf(
        view({
          value: ok({
            parts: [
              { label: 'Urgent calls', value: 5, unit: 'count' },
              { label: 'Spend', value: 850000, unit: 'cents' },
            ],
          }),
        }),
      ),
    ).toEqual([
      { label: 'Urgent calls', text: '5' },
      { label: 'Spend', text: '$8,500' },
    ]);
    expect(partsOf(view({ value: ok() }))).toEqual([]);
    expect(partsOf(view({ value: off('failed') }))).toEqual([]);
  });

  it('the charts read as rows, words and an empty line each', () => {
    expect(containmentRows([{ week: '2026-10-05', pct: 61.4 }, { week: '2026-10-12', pct: null }]).map((r) => [r.label, r.pct])).toEqual([
      ['Oct 5', 61.4],
      ['Oct 12', null],
    ]);
    expect(outcomeRows([{ outcome: 'booked', count: 9 }, { outcome: 'urgent_handoff', count: 2 }])).toEqual([
      { key: 'booked', label: 'Booked', count: 9 },
      { key: 'urgent_handoff', label: 'Urgent handoff', count: 2 },
    ]);
    const ar = arSegments([
      { bucket: 'd0_30', cents: 600000, accounts: 40, change_cents: null },
      { bucket: 'd31_60', cents: 200000, accounts: 12, change_cents: 5000 },
      { bucket: 'd61_90', cents: 100000, accounts: 6, change_cents: null },
      { bucket: 'd90_plus', cents: 100000, accounts: 5, change_cents: null },
    ]);
    expect(ar.map((s) => [s.label, s.cents, s.share, s.text])).toEqual([
      ['0–30 days', 600000, 60, '$6,000'],
      ['31–60 days', 200000, 20, '$2,000'],
      ['61–90 days', 100000, 10, '$1,000'],
      ['Over 90 days', 100000, 10, '$1,000'],
    ]);
    // no money owed: shares are 0, never NaN
    expect(arSegments([{ bucket: 'd0_30', cents: 0, accounts: 0, change_cents: null }]).map((s) => s.share)).toEqual([0]);
    expect(trendRows([{ day: '2026-11-09', visitors: 40, bookings: 3 }]).map((r) => [r.label, r.visitors, r.bookings])).toEqual([['Nov 9', 40, 3]]);
  });
});
