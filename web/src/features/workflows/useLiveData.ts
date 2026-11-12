import type { PatternLive } from '@contracts';
import { useEffect, useState } from 'react';
import { usePolling } from '../../lib/usePolling';
import { fetchLive } from './api';

/** Calls `refresh` when the window gains focus, as the polling hook does when the tab becomes visible. */
export function useRefreshOnFocus(refresh: () => void | Promise<void>): void {
  useEffect(() => {
    const on = (): void => void refresh();
    window.addEventListener('focus', on);
    return () => window.removeEventListener('focus', on);
  }, [refresh]);
}

/** A workflow's live counts every 15 s while the tab is visible, and on focus. A failed refresh keeps the last counts. */
export function useLiveData(key: string): { live: PatternLive | null; fetchedAt: number | null; failed: boolean } {
  const [fetched, setFetched] = useState<{ key: string; at: number } | null>(null);
  const state = usePolling(
    async () => {
      const res = await fetchLive(key);
      setFetched({ key, at: Date.now() });
      return { key, live: res.live };
    },
    [key],
    15_000,
  );
  useRefreshOnFocus(state.refresh);
  // Counts from another workflow (the key changed a moment ago) are not shown.
  return { live: state.data?.key === key ? state.data.live : null, fetchedAt: fetched?.key === key ? fetched.at : null, failed: state.error !== null };
}

/** A clock that ticks every `ms`, for a line that counts up ("Updated 12 s ago"); the pure code is handed this `now`. */
export function useNow(ms = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
