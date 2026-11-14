// @vitest-environment jsdom
// The Shell's switch and the phone Settings' toggles are two components in one page: each calls useTheme().
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTheme } from './theme';

function stubDevice(dark: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-color-scheme: dark)' ? dark : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function Switch({ id }: { id: string }) {
  const { theme, choice, toggle, setChoice } = useTheme();
  return (
    <div>
      <button onClick={toggle}>{`${id} switch`}</button>
      <button onClick={() => setChoice('system')}>{`${id} system`}</button>
      <output aria-label={`${id} state`}>{`${theme}/${choice}`}</output>
    </div>
  );
}

const state = (id: string) => screen.getByLabelText(`${id} state`).textContent;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe('useTheme in two components', () => {
  it('the switch sets data-theme and stores the choice', () => {
    stubDevice(false);
    render(<Switch id="a" />);
    expect(state('a')).toBe('light/system');

    fireEvent.click(screen.getByText('a switch'));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('revops.theme')).toBe('dark');
    expect(state('a')).toBe('dark/dark');

    fireEvent.click(screen.getByText('a switch'));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem('revops.theme')).toBe('light');
  });

  it('two components using the theme share one state', () => {
    stubDevice(false);
    render(
      <>
        <Switch id="a" />
        <Switch id="b" />
      </>,
    );
    fireEvent.click(screen.getByText('a switch'));
    // b never called its own setter: it must follow a's.
    expect(state('b')).toBe('dark/dark');
    expect(state('a')).toBe('dark/dark');

    fireEvent.click(screen.getByText('b system'));
    expect(state('a')).toBe('light/system');

    // Another tab's write reaches both.
    act(() => {
      window.localStorage.setItem('revops.theme', 'dark');
      window.dispatchEvent(new StorageEvent('storage', { key: 'revops.theme', newValue: 'dark' }));
    });
    expect(state('a')).toBe('dark/dark');
    expect(state('b')).toBe('dark/dark');
  });
});
