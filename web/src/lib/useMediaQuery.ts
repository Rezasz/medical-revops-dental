import { useSyncExternalStore } from 'react';

/** From this width the navigation is a fixed sidebar; below it, a drawer. styles.css switches at the same width. */
export const SIDEBAR_QUERY = '(min-width: 1024px)';

/** The leads split view starts here; the CSS uses the same width. */
export const DESK_SPLIT_QUERY = '(min-width: 1100px)';

/** The inbox shows its list (320px) beside the thread from this width; below it they are two screens. */
export const INBOX_SPLIT_QUERY = '(min-width: 768px)';

/** The inbox's record panel is a third pane (360px) from this width; below it, a sheet. */
export const RECORD_PANE_QUERY = '(min-width: 1280px)';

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

/** Below this width the bottom bar replaces the sidebar and the drawer; styles.css uses the same width. */
export const BAR_QUERY = '(max-width: 767.98px)';
