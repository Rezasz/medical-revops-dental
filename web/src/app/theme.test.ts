// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveTheme, themeFromStorageEvent, useTheme } from './theme';

/** jsdom has no matchMedia: this one answers the dark query with `dark` and never changes. */
function stubDevice(dark: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-color-scheme: dark)' ? dark : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe('resolveTheme', () => {
  it('a stored choice wins over the system preference, no choice follows it', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme(null, true)).toBe('dark');
    expect(resolveTheme(null, false)).toBe('light');
  });

  it('an unknown stored value follows the system preference', () => {
    expect(resolveTheme('sepia', true)).toBe('dark');
    expect(resolveTheme('', false)).toBe('light');
    expect(resolveTheme('DARK', false)).toBe('light');
  });
});

describe('themeFromStorageEvent', () => {
  it('another tab writing the theme key switches this one', () => {
    expect(themeFromStorageEvent({ key: 'revops.theme', newValue: 'dark' }, false)).toBe('dark');
    expect(themeFromStorageEvent({ key: 'revops.theme', newValue: 'light' }, true)).toBe('light');
  });

  it('the key being removed, or storage cleared, follows the system preference', () => {
    expect(themeFromStorageEvent({ key: 'revops.theme', newValue: null }, true)).toBe('dark');
    expect(themeFromStorageEvent({ key: null, newValue: null }, false)).toBe('light');
    expect(themeFromStorageEvent({ key: 'revops.theme', newValue: 'sepia' }, false)).toBe('light');
  });

  it('other keys change nothing', () => {
    expect(themeFromStorageEvent({ key: 'something.else', newValue: 'dark' }, false)).toBeNull();
  });
});

describe('the theme choice', () => {
  it('System clears the stored theme and follows the device', () => {
    stubDevice(true);
    window.localStorage.setItem('revops.theme', 'light');
    document.documentElement.dataset.theme = 'light';
    const { result } = renderHook(() => useTheme());
    expect(result.current.choice).toBe('light');
    expect(result.current.theme).toBe('light');

    act(() => result.current.setChoice('system'));
    // No stored choice at all, and <html> carries no attribute, so the media query decides there as well.
    expect(window.localStorage.getItem('revops.theme')).toBeNull();
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(result.current.choice).toBe('system');
    expect(result.current.theme).toBe('dark');

    // A named choice is stored again, and the Shell's switch keeps working from it.
    act(() => result.current.setChoice('light'));
    expect(window.localStorage.getItem('revops.theme')).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(result.current.choice).toBe('light');
    act(() => result.current.toggle());
    expect(window.localStorage.getItem('revops.theme')).toBe('dark');
    expect(result.current.choice).toBe('dark');
  });

  it('System still works when storage throws', () => {
    stubDevice(false);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { result } = renderHook(() => useTheme());
    expect(() => act(() => result.current.setChoice('system'))).not.toThrow();
    expect(result.current.theme).toBe('light');
    vi.restoreAllMocks();
  });
});
