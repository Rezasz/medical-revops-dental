import type { DailyReport } from '@contracts';
import { usePolling } from '../../lib/usePolling';
import { reportCalls, type ReportCalls } from './api';

/** The newest report of a workflow, refreshed every minute while the tab is visible (FD-58's Today card uses it). A failed refresh keeps the last one. */
export function useLatestReport(key: string, calls: ReportCalls = reportCalls): { report: DailyReport | null; nextAt: string | null; loaded: boolean; failed: boolean } {
  const state = usePolling(() => calls.latest(key), [key], 60_000);
  return { report: state.data?.report ?? null, nextAt: state.data?.next_at ?? null, loaded: state.data !== null, failed: state.error !== null };
}
