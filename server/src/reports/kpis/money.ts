// The money KPIs (FD-80): what patients owe, from the latest AR aging report, and what a booked patient cost, from the
// Paid ads overview. Neither counts anything here: the report and the overview are the functions that count them.

import { PRACTICE_TIME_ZONE, type ArAgingBody } from '../../contracts.js';
import { adsOverview, practiceMonth } from '../../ads/overview.js';
import { latestReport } from '../../dailyReports/store.js';
import { localParts } from '../../lib/time.js';
import type { KpiDef } from './registry.js';
import { connectorFailure, MIN_RATIO_DENOMINATOR, noData, okValue, tooFew, unavailable } from './values.js';

export const arOver: KpiDef = {
  key: 'ar_over',
  group: 'money',
  label: 'AR over 30 days',
  how: 'The share of what patients owe that is more than 30 days old, from the latest AR aging report: the 31–60, 61–90 and over-90 day buckets out of the total.',
  window: 'latest_report',
  better: 'lower',
  noun: null,
  source: 'AR aging report',
  async compute(deps, _r, now) {
    const report = latestReport(deps.db, 'ar_aging', localParts(now, PRACTICE_TIME_ZONE).date);
    if (report === null) return unavailable('no_report', 'The AR aging report first runs at 6:00 AM on a weekday');
    const body = report.body as ArAgingBody;
    const cents = (bucket: ArAgingBody['buckets'][number]['bucket']): number => body.buckets.find((b) => b.bucket === bucket)?.cents ?? 0;
    const parts = [
      { label: '31–60 days', value: cents('d31_60'), unit: 'cents' as const },
      { label: '61–90 days', value: cents('d61_90'), unit: 'cents' as const },
      { label: 'Over 90 days', value: cents('d90_plus'), unit: 'cents' as const },
    ];
    if (body.total_cents <= 0) return noData('latest_report');
    return okValue((parts.reduce((n, p) => n + p.value, 0) / body.total_cents) * 100, 'pct', { as_of: report.day, parts });
  },
};

export const costPerBooked: KpiDef = {
  key: 'cost_per_booked',
  group: 'money',
  label: 'Cost per booked patient',
  how: "This month's ad spend divided by the patients the ads booked, as the Paid ads tab counts them.",
  window: 'month',
  better: 'lower',
  noun: null,
  source: 'Mock ads',
  async compute(deps, _r, now, signal) {
    // The overview keeps the platform's answer 60 s per month and has its own 5 s limit; `signal` ends the wait early.
    const o = await adsOverview(deps, { month: practiceMonth(now) }, now, signal);
    if (!o.connected) return unavailable('no_connector', 'Connect an ad account to see this');
    if (o.error !== null) return o.error === 'timeout' ? connectorFailure('timed_out', "The ad platform didn't answer in time", o.error) : connectorFailure('failed', "Couldn't count this right now", o.error);
    const { booked, spend_cents, cost_per_booked_cents } = o.tiles;
    if (booked <= 0 || cost_per_booked_cents === null) return noData('month');
    if (booked < MIN_RATIO_DENOMINATOR) return tooFew(booked);
    return okValue(cost_per_booked_cents, 'cents', {
      numerator: spend_cents,
      denominator: booked,
      parts: [
        { label: 'Spend', value: spend_cents, unit: 'cents' },
        { label: 'Booked', value: booked, unit: 'count' },
      ],
    });
  },
};
