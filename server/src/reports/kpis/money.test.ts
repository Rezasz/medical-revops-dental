import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeDeps, type TestDeps } from '../../../test/helpers.js';
import type { ConnectorRegistry } from '../../connectors/registry.js';
import { PRACTICE_TIME_ZONE, type ArAgingBody } from '../../contracts.js';
import { addEvent, openPatientConversation } from '../../conversations/core.js';
import { saveRun } from '../../dailyReports/store.js';
import { setClockForTests } from '../../lib/clock.js';
import { zonedInstant } from '../../lib/time.js';
import { parseReportRange } from '../range.js';
import { arOver, costPerBooked } from './money.js';
import { codeOf } from './values.js';

// Friday 2026-11-13 12:00 in Phoenix. Patients are invented: +1 602 555 06xx.
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();
const at = (date: string): Date => phx(date, '12:00');
const NOW = at('2026-11-13');
const signal = new AbortController().signal;
const SYSTEM = { kind: 'system' } as const;
const CODE = 'mr_abcdefghij';

let made: ReturnType<typeof makeDeps>;
let deps: TestDeps;
beforeEach(() => {
  setClockForTests(() => NOW.getTime());
  made = makeDeps();
  deps = made.deps;
});
afterEach(() => {
  made.tmp.cleanup();
  setClockForTests(null);
});

function registryOf(client: unknown): ConnectorRegistry {
  return { forRole: (() => client) as unknown as ConnectorRegistry['forRole'], status: () => [], reload: () => {}, close: async () => {} };
}

// The ad platform's own answer: one campaign, and spend per day, read by the dates the call asks for
const CAMPAIGN = { id: 'ad_0001', platform: 'google', type: 'search', name: 'Invented search', status: 'active', daily_budget_cents: 20_000, final_url: `https://www.atlanticdental.example/emergency?utm_campaign=${CODE}`, created_at: '2026-01-01T00:00:00.000Z' };
const SPEND: Record<string, number> = { '2026-11-02': 400_000, '2026-11-10': 200_000, '2026-10-05': 300_000, '2026-09-05': 50_000 };
function platform(mode: 'ok' | { code: string }) {
  return {
    call: async (tool: string, args: { from?: string; to?: string }) => {
      if (mode !== 'ok') return { ok: false as const, code: mode.code };
      if (tool === 'list_campaigns') return { ok: true as const, value: { campaigns: [CAMPAIGN] } };
      const rows = Object.entries(SPEND)
        .filter(([date]) => date >= (args.from ?? '') && date <= (args.to ?? ''))
        .map(([date, spend_cents]) => ({ campaign_id: CAMPAIGN.id, date, spend_cents, impressions: 0, clicks: 0 }));
      return { ok: true as const, value: { rows } };
    },
  };
}

let n = 0;
/** A patient the campaign brought: a form's attribution, a visit booked the next day, and the mirror's scheduled visit. */
function brought(date: string): void {
  n += 1;
  const conversation = openPatientConversation(deps.db, { channel: 'sms', address: `+160255506${String(n).padStart(2, '0')}` }, SYSTEM).conversation.id;
  deps.db
    .prepare("INSERT INTO attributions (source, conversation_id, ref, page_id, utm_source, utm_medium, utm_campaign, click_id, created_at) VALUES ('form', ?, NULL, NULL, 'google', 'cpc', ?, NULL, ?)")
    .run(conversation, CODE, iso(date, '09:00'));
  const day = `${date.slice(0, 8)}${String(Number(date.slice(8)) + 1).padStart(2, '0')}`;
  addEvent(deps.db, conversation, 'visit_booked', { appointment_id: `apt_ads_${n}`, rescheduled: false, via: 'sms' }, SYSTEM, iso(day, '09:00'));
  deps.db
    .prepare(
      `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
       VALUES (?, ?, 'prov_1', '2026-12-01', '09:00', '10:00', 'new_patient', '[]', 'scheduled', 'sms', ?, ?)`,
    )
    .run(`apt_ads_${n}`, `pt_ads_${n}`, iso(date, '09:00'), iso(date, '09:00'));
}

describe('money KPIs', () => {
  it('AR from the latest report, no_report without one; cost per booked from the overview', async () => {
    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;

    // AR: no report yet
    expect(await arOver.compute(deps, r, NOW, signal)).toEqual({ state: 'unavailable', reason: 'no_report', detail: 'The AR aging report first runs at 6:00 AM on a weekday' });
    const body = (d: number, e: number, f: number, g: number): ArAgingBody => ({
      as_of: '2026-11-12',
      buckets: [
        { bucket: 'd0_30', cents: d, accounts: 9, change_cents: null },
        { bucket: 'd31_60', cents: e, accounts: 4, change_cents: null },
        { bucket: 'd61_90', cents: f, accounts: 3, change_cents: null },
        { bucket: 'd90_plus', cents: g, accounts: 2, change_cents: null },
      ],
      total_cents: d + e + f + g,
      oldest: [],
    });
    const save = (day: string, b: ArAgingBody): void => saveRun(deps.db, { key: 'ar_aging', day, prepared_at: iso(day, '06:00'), ms: 5, body: b, sources: [], demo_night: false });
    save('2026-11-05', body(1, 1, 1, 1)); // older
    save('2026-11-12', body(5_000_000, 400_000, 300_000, 300_000)); // the latest on or before Friday
    save('2026-11-14', body(1, 1, 1, 1)); // a day that has not come
    // the three older buckets are 1,000,000 of 6,000,000
    const ar = await arOver.compute(deps, r, NOW, signal);
    expect(ar).toMatchObject({
      state: 'ok',
      unit: 'pct',
      numerator: null,
      denominator: null,
      previous: null,
      as_of: '2026-11-12',
      parts: [
        { label: '31–60 days', value: 400_000, unit: 'cents' },
        { label: '61–90 days', value: 300_000, unit: 'cents' },
        { label: 'Over 90 days', value: 300_000, unit: 'cents' },
      ],
    });
    expect(ar.state === 'ok' && ar.value).toBeCloseTo(16.6667, 3);
    // a report with nothing owed is no data, not 0 %
    save('2026-11-13', body(0, 0, 0, 0));
    expect(await arOver.compute(deps, r, NOW, signal)).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count yet' });

    // Cost per booked: no ad account connected
    expect(await costPerBooked.compute(deps, r, NOW, signal)).toEqual({ state: 'unavailable', reason: 'no_connector', detail: 'Connect an ad account to see this' });
    // connected, in November: $6,000 spent, 6 patients booked
    const ads = (client: unknown): TestDeps => makeDeps({ connectors: registryOf(client) }, made.tmp).deps;
    for (const day of ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10']) brought(day);
    expect(await costPerBooked.compute(ads(platform('ok')), r, NOW, signal)).toEqual({
      state: 'ok',
      value: 100_000,
      unit: 'cents',
      numerator: 600_000,
      denominator: 6,
      previous: null,
      parts: [
        { label: 'Spend', value: 600_000, unit: 'cents' },
        { label: 'Booked', value: 6, unit: 'count' },
      ],
    });
    // October's figure at its own month's end, as the previous month is asked: 3 booked is too few to say
    for (const day of ['2026-10-05', '2026-10-06', '2026-10-07']) brought(day);
    expect(await costPerBooked.compute(ads(platform('ok')), r, at('2026-10-20'), signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 3 so far' });
    // September: spend and no one booked
    expect(await costPerBooked.compute(ads(platform('ok')), r, at('2026-09-20'), signal)).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count yet' });
    // the platform did not answer in time, or answered an error: each says so, with the connector's code kept for the log
    const slow = await costPerBooked.compute(ads(platform({ code: 'timeout' })), r, at('2026-08-20'), signal);
    expect(slow).toEqual({ state: 'unavailable', reason: 'timed_out', detail: "The ad platform didn't answer in time" });
    expect(codeOf(slow)).toBe('timeout');
    const broken = await costPerBooked.compute(ads(platform({ code: 'unavailable' })), r, at('2026-08-20'), signal);
    expect(broken).toEqual({ state: 'unavailable', reason: 'failed', detail: "Couldn't count this right now" });
    expect(codeOf(broken)).toBe('unavailable');
  });
});
