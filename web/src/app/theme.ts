import { useCallback, useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';
export type ThemeChoice = Theme | 'system';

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

/** "System" is no stored choice at all: the key is removed, and the device decides. */
export function storeThemeChoice(choice: ThemeChoice): void {
  if (choice !== 'system') return storeTheme(choice);
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing was stored that this page could not also fail to read.
  }
}

export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // The choice then lasts until the page closes.
  }
}

function choiceOf(stored: string | null): ThemeChoice {
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

// One store for the whole page: the Shell's switch and phone Settings' toggles each call useTheme(), and a change in one
// must reach the other. The setter, the device's media query and another tab's storage event all write it.
interface ThemeState {
  theme: Theme;
  choice: ThemeChoice;
}
const prefersDark = (): boolean => window.matchMedia(DARK_QUERY).matches;
const listeners = new Set<() => void>();
let state: ThemeState | null = null;

function readState(): ThemeState {
  const stored = readStoredTheme();
  return { theme: resolveTheme(stored, prefersDark()), choice: choiceOf(stored) };
}

/** Subscribers hear only a real change, and an unchanged state keeps its identity, as getSnapshot needs. */
function publish(next: ThemeState): void {
  if (state && state.theme === next.theme && state.choice === next.choice) return;
  state = next;
  for (const l of [...listeners]) l();
}

function snapshot(): ThemeState {
  // With nobody subscribed, nothing has kept the state current: read it afresh.
  if (state === null || listeners.size === 0) publish(readState());
  return state as ThemeState;
}

// With no stored choice the page follows the system, including while it is open.
function onSystemChange(): void {
  publish(readState());
}

// Another open tab switching the theme switches this one too.
function onStorage(e: StorageEvent): void {
  if (!themeFromStorageEvent(e, prefersDark())) return;
  // With no stored choice <html> carries no attribute, so the media query decides there as well.
  const stored = readStoredTheme();
  if (stored === 'light' || stored === 'dark') document.documentElement.dataset.theme = stored;
  else delete document.documentElement.dataset.theme;
  publish(readState());
}

function subscribe(onChange: () => void): () => void {
  if (listeners.size === 0) {
    window.matchMedia(DARK_QUERY).addEventListener('change', onSystemChange);
    window.addEventListener('storage', onStorage);
  }
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      window.matchMedia(DARK_QUERY).removeEventListener('change', onSystemChange);
      window.removeEventListener('storage', onStorage);
    }
  };
}

function setChoice(next: ThemeChoice): void {
  storeThemeChoice(next);
  if (next === 'system') {
    delete document.documentElement.dataset.theme;
    publish({ theme: resolveTheme(null, prefersDark()), choice: 'system' });
  } else {
    document.documentElement.dataset.theme = next;
    publish({ theme: next, choice: next });
  }
}

/**
 * The active theme, a switch for it, and the choice behind it (`system` when none is stored). The switch and the setter
 * store the choice and set `data-theme` on <html>; `system` removes both, so the device decides.
 */
export function useTheme(): { theme: Theme; toggle: () => void; choice: ThemeChoice; setChoice: (c: ThemeChoice) => void } {
  const { theme, choice } = useSyncExternalStore(subscribe, snapshot);
  const toggle = useCallback(() => setChoice(theme === 'dark' ? 'light' : 'dark'), [theme]);
  return { theme, toggle, choice, setChoice };
}
