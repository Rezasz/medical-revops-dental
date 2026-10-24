import { useEffect, useState } from 'react';
import { errorMessage } from '../../lib/api';

/**
 * Runs `load` on mount and whenever `key` changes; a slower older request never overwrites a newer one.
 * `data` keeps the previous answer while the next loads, so the page does not flash empty.
 */
export function useReport<T>(load: () => Promise<T>, key: string, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    let current = true;
    setLoading(true);
    load().then(
      (res) => {
        if (!current) return;
        setData(res);
        setError(null);
        setLoading(false);
      },
      (err: unknown) => {
        if (!current) return;
        setError(errorMessage(err));
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
    // `key` stands for everything `load` closes over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  return { data, error, loading };
}
