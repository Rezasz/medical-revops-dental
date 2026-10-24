import { useEffect, useState, useSyncExternalStore } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

function subscribe(fn: () => void): () => void {
  const mql = window.matchMedia(QUERY);
  mql.addEventListener('change', fn);
  return () => mql.removeEventListener('change', fn);
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);
}

/** How long the one load animation of a chart may take; also when it counts as played. */
export const CHART_ANIMATION_MS = 800;

/**
 * True for the first load of the charts only: once `ready` has held for the animation time the
 * charts stop animating, so changing a filter redraws without replaying it. Always false under
 * prefers-reduced-motion.
 */
export function useLoadAnimation(ready: boolean): boolean {
  const reduced = usePrefersReducedMotion();
  const [played, setPlayed] = useState(false);
  useEffect(() => {
    if (!ready || played) return;
    const timer = setTimeout(() => setPlayed(true), CHART_ANIMATION_MS + 200);
    return () => clearTimeout(timer);
  }, [ready, played]);
  return !reduced && !played;
}
