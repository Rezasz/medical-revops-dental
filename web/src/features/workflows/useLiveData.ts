import type { PatternLive } from '@contracts';
import { useEffect, useState } from 'react';
import { serverNow } from '../../lib/clock';
import { usePolling } from '../../lib/usePolling';
import { fetchLive } from './api';

/** A workflow's live counts every 15 s while the tab is visible, and when it becomes visible again (usePolling). A failed refresh keeps the last counts. */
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
  // Counts from another workflow (the key changed a moment ago) are not shown.
  return { live: state.data?.key === key ? state.data.live : null, fetchedAt: fetched?.key === key ? fetched.at : null, failed: state.error !== null };
}

/** A clock that ticks every `ms`, reading `read`. */
function useTicker(ms: number, read: () => Date): Date {
  const [now, setNow] = useState(read);
  useEffect(() => {
    const t = setInterval(() => setNow(read()), ms);
    return () => clearInterval(t);
  }, [ms, read]);
  return now;
}

/** The server's clock, ticking every `ms`, for a line that counts from a time the server wrote ("saved 2 h ago", "Next in"); the pure code is handed this `now`. */
export function useNow(ms = 1000): Date {
  return useTicker(ms, serverNow);
}

/** The browser's own clock, for a line that counts from a time this browser took ("Updated 12 s ago" counts from the fetch). */
export function useBrowserNow(ms = 1000): Date {
  return useTicker(ms, newDate);
}

const newDate = (): Date => new Date();
