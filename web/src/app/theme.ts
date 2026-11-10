import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

const KEY = 'revops.theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

/** A stored choice wins; with none (or a value this app never wrote) the system preference decides. */
export function resolveTheme(stored: string | null, prefersDark: boolean): Theme {
  if (stored === 'light' || stored === 'dark') return stored;
  return prefersDark ? 'dark' : 'light';
}

/** Storage can throw (private windows, blocked site data), and the page must render without it. */
export function readStoredTheme(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/**
 * The theme another tab's write to localStorage asks for, or null when the event is about some other key.
 * A removed key (or `localStorage.clear()`, key null) means no stored choice, so the system preference decides.
 */
export function themeFromStorageEvent(e: { key: string | null; newValue: string | null }, prefersDark: boolean): Theme | null {
  if (e.key !== null && e.key !== KEY) return null;
  return resolveTheme(e.key === null ? null : e.newValue, prefersDark);
}

export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // The choice then lasts until the page closes.
  }
}

/** The active theme and a switch for it; the switch stores the choice and sets `data-theme` on <html>. */
export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(() => resolveTheme(readStoredTheme(), window.matchMedia(DARK_QUERY).matches));

  // With no stored choice the page follows the system, including while it is open.
  useEffect(() => {
    const list = window.matchMedia(DARK_QUERY);
    const follow = () => {
      const stored = readStoredTheme();
      if (stored === 'light' || stored === 'dark') return;
      setTheme(resolveTheme(null, list.matches));
    };
    list.addEventListener('change', follow);
    return () => list.removeEventListener('change', follow);
  }, []);

  // Another open tab switching the theme switches this one too.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      const next = themeFromStorageEvent(e, window.matchMedia(DARK_QUERY).matches);
      if (!next) return;
      // With no stored choice <html> carries no attribute, so the media query decides there as well.
      const stored = readStoredTheme();
      if (stored === 'light' || stored === 'dark') document.documentElement.dataset.theme = next;
      else delete document.documentElement.dataset.theme;
      setTheme(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const toggle = useCallback(() => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    storeTheme(next);
    setTheme(next);
  }, [theme]);

  return { theme, toggle };
}
