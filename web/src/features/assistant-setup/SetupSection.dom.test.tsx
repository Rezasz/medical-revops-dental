// @vitest-environment jsdom
// The assistant setup's four forms are desk-only: below 768px each section keeps its heading and its anchor (the score
// card's fix links land on it) and a note replaces its fields; from 768px the fields are there.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SetupSection } from './PersonaForm';

function stub(phone: boolean): void {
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

describe('a setup section on a phone', () => {
  it('keeps its heading and anchor and swaps its fields for a note', () => {
    stub(true);
    const phone = render(
      <SetupSection id="who" step="01" title="Who it is" sub="s" what="the persona form">
        <input aria-label="Name" />
      </SetupSection>,
    );
    expect(phone.container.querySelector('section#who')).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Who it is' })).not.toBeNull();
    expect(screen.getByRole('note').textContent).toBe('Edit the persona form on a computer.');
    expect(screen.queryByLabelText('Name')).toBeNull();
    cleanup();
    stub(false);
    render(
      <SetupSection id="who" step="01" title="Who it is" sub="s" what="the persona form">
        <input aria-label="Name" />
      </SetupSection>,
    );
    expect(screen.getByLabelText('Name')).not.toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });
});
