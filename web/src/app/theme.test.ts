import { describe, expect, it } from 'vitest';
import { resolveTheme, themeFromStorageEvent } from './theme';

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
