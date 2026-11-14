// @vitest-environment jsdom
// DeskOnly: below 768px the note replaces the children, from 768px the children render. jsdom has no matchMedia, so
// each case stubs one that answers for the phone query and nothing else.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeskOnly } from './DeskOnly';

function stubWidth(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767.98px)' ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DeskOnly', () => {
  it('a phone gets the note and none of the editor', () => {
    stubWidth(true);
    render(
      <DeskOnly what="the cadence editor">
        <button type="button">Save cadence</button>
      </DeskOnly>,
    );
    expect(screen.getByText('Edit the cadence editor on a computer.')).not.toBeNull();
    expect(screen.queryByText('Save cadence')).toBeNull();
  });

  it('from 768px the children render and the note does not', () => {
    stubWidth(false);
    render(
      <DeskOnly what="the cadence editor">
        <button type="button">Save cadence</button>
      </DeskOnly>,
    );
    expect(screen.getByText('Save cadence')).not.toBeNull();
    expect(screen.queryByText(/on a computer/)).toBeNull();
  });
});
