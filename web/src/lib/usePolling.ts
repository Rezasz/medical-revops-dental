import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from './api';

/**
 * Loads on mount and whenever `deps` change, then every `ms` while the tab is visible.
 * `set` lets an action replace the data with the server's answer without waiting for the next poll.
 */
export function usePolling<T>(load: () => Promise<T>, deps: unknown[], ms = 10_000) {
  const [data, set] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  // A load's answer lands only when no change of deps came after it started, and no newer load has answered before it.
  const generation = useRef(0);
  const started = useRef(0);
  const landed = useRef(0);

  const refresh = useCallback(async () => {
    const gen = generation.current;
    const mine = (started.current += 1);
    const current = (): boolean => gen === generation.current && mine > landed.current;
    try {
      const value = await loadRef.current();
      if (!current()) return;
      landed.current = mine;
      set(value);
      setError(null);
    } catch (err) {
      if (!current()) return;
      landed.current = mine;
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    generation.current += 1;
    const tick = () => {
      if (alive && document.visibilityState === 'visible') void refresh();
    };
    void refresh();
    const timer = setInterval(tick, ms);
    document.addEventListener('visibilitychange', tick);
    return () => {
      alive = false;
      generation.current += 1;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, refresh, ...deps]);

  return { data, error, refresh, set };
}
