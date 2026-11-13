import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, type TmpDb } from '../../test/helpers.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import { adsOverview, allowedMonths, isAllowedMonth, practiceMonth, within } from './overview.js';

let tmp: TmpDb | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
});

describe('the overview', () => {
  it('reads the practice month and the two before it, across a year', () => {
    // 23:00 on Nov 30 in Phoenix is already December in UTC.
    expect(practiceMonth(new Date('2026-12-01T06:00:00.000Z'))).toBe('2026-11');
    expect(allowedMonths(new Date('2026-01-15T17:00:00.000Z'))).toEqual(['2026-01', '2025-12', '2025-11']);
    const at = new Date('2026-11-10T17:00:00.000Z');
    expect(['2026-11', '2026-10', '2026-09'].map((m) => isAllowedMonth(m, at))).toEqual([true, true, true]);
    expect(['2026-08', '2026-12', '2026-1', '2026-13', 'nope'].map((m) => isAllowedMonth(m, at))).toEqual([false, false, false, false, false]);
  });

  it("stops waiting for the platform at the request's end, with our own counts", async () => {
    // A call that never answers ends at the signal: timeout, and a call that throws is unavailable.
    const ctrl = new AbortController();
    const hung = within(new Promise<never>(() => {}), ctrl.signal);
    ctrl.abort();
    expect(await hung).toEqual({ ok: false, code: 'timeout' });
    expect(await within(Promise.reject(new Error('boom')), new AbortController().signal)).toEqual({ ok: false, code: 'unavailable' });

    // A platform that never answers, and a caller that goes away after 20 ms: the overview answers at once with the
    // error, well inside its 5-second budget.
    const hanging = { call: () => new Promise<never>(() => {}), listServerTools: async () => [] };
    const connectors: ConnectorRegistry = { forRole: (() => hanging) as unknown as ConnectorRegistry['forRole'], status: () => [], reload: () => {}, close: async () => {} };
    const made = makeDeps({ connectors });
    tmp = made.tmp;
    const gone = new AbortController();
    setTimeout(() => gone.abort(), 20);
    const started = performance.now();
    const o = await adsOverview(made.deps, { month: '2026-11' }, new Date('2026-11-10T17:00:00.000Z'), gone.signal);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(o).toEqual({
      connected: true,
      error: 'timeout',
      month: '2026-11',
      tiles: { cost_per_booked_cents: null, spend_cents: 0, leads: 0, booked: 0 },
      platforms: [],
      campaigns: [],
      speed: { leads: 0, median_s: null, p90_s: null, over_60: 0 },
    });
  });
});
