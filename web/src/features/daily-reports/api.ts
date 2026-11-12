import type { DailyReport } from '@contracts';
import { api } from '../../lib/api';

// The daily-report calls (FD-51). `ReportCalls` is the one place a test stands in for the server: the components take it as
// a parameter and default to the real calls.

export interface ReportCalls {
  latest(key: string): Promise<{ report: DailyReport | null; next_at: string | null }>;
  day(key: string, day: string): Promise<{ report: DailyReport | null }>;
  days(key: string): Promise<{ days: string[] }>;
  /** "Prepare now", an admin's */
  run(key: string): Promise<{ report: DailyReport }>;
}

export const reportCalls: ReportCalls = {
  latest: (key) => api('GET /api/daily-reports/:key/latest', { params: { key } }),
  day: (key, day) => api('GET /api/daily-reports/:key', { params: { key }, query: { day } }),
  days: (key) => api('GET /api/daily-reports/:key/days', { params: { key } }),
  run: (key) => api('POST /api/daily-reports/:key/run', { params: { key } }),
};
