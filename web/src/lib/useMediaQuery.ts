import { useSyncExternalStore } from 'react';

/** The admin's desktop layout (sidebar, leads split view) starts here; the CSS uses the same widths. */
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
