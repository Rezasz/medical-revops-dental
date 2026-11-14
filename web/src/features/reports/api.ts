import type { KpiReport, LiveNow, LiveReport } from '@contracts';
import { api, ApiError } from '../../lib/api';
import { kpiQuery, rangeQuery, type RangeSel } from './model';

// The Reports page's server calls (plan FD-79): the two live routes and the KPIs. `ReportsClient` is the one place a test stands in for
// the server; the page takes it as a parameter and defaults to the real calls.

export interface ReportsClient {
  /** the tiles and who is online, now */
  now(): Promise<LiveNow>;
  /** traffic, the peak and the Handled by rows over a range */
  live(range: RangeSel): Promise<LiveReport>;
  /** the roadmap KPIs over a preset range; admins only */
  kpis(range: RangeSel): Promise<KpiReport>;
}

export const reportsClient: ReportsClient = {
  now: () => api('GET /api/reports/live/now'),
  live: (range) => api('GET /api/reports/live', { query: rangeQuery(range) }),
  kpis: (range) => api('GET /api/reports/kpis', { query: kpiQuery(range) }),
};

/** A refused request's code (the server's), or `network`: all the console may carry. */
export const failureCode = (err: unknown): string => (err instanceof ApiError ? err.code : 'network');
