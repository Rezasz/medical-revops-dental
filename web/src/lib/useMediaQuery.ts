import { useSyncExternalStore } from 'react';

/** From this width the navigation is a fixed sidebar; below it, a drawer. styles.css switches at the same width. */
export const SIDEBAR_QUERY = '(min-width: 1024px)';

/** The leads split view starts here; the CSS uses the same width. */
export const DESK_SPLIT_QUERY = '(min-width: 1100px)';

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
