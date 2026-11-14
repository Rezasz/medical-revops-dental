// @vitest-environment jsdom
// The test-case editor is desk-only: below 768px a note replaces its fields, and from 768px they are all there.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaseEditor } from './CaseEditor';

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

describe('the test-case editor on a phone', () => {
  it('shows a note instead of its fields, and the fields from 768px', () => {
    stub(true);
    const phone = render(<CaseEditor title="Asks the hours" expect={{}} options={null} onChange={() => {}} />);
    expect(screen.getByRole('note').textContent).toBe('Edit the test-case editor on a computer.');
    expect(phone.container.querySelector('input, select')).toBeNull();
    cleanup();
    stub(false);
    const desk = render(<CaseEditor title="Asks the hours" expect={{}} options={null} onChange={() => {}} />);
    expect(screen.queryByRole('note')).toBeNull();
    expect(desk.container.querySelector('input')).not.toBeNull();
  });
});
