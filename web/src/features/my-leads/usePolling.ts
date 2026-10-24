import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../lib/api';

/**
 * Loads on mount and whenever `deps` change, then every `ms` while the tab is visible.
 * `set` lets an action replace the data with the server's answer without waiting for the next poll.
 */
export function usePolling<T>(load: () => Promise<T>, deps: unknown[], ms = 10_000) {
  const [data, set] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  const refresh = useCallback(async () => {
    try {
      set(await loadRef.current());
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = () => {
      if (alive && document.visibilityState === 'visible') void refresh();
    };
    void refresh();
    const timer = setInterval(tick, ms);
    document.addEventListener('visibilitychange', tick);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, refresh, ...deps]);

  return { data, error, refresh, set };
}
