// @vitest-environment jsdom
// The diagram's scroll box sets its minimum width by the viewport: 593px below 768px (chips and sub lines at 9px), 459px
// from it (labels at 9px). render.test.tsx pins the server-rendered desktop value.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiagramBox } from './LiveDiagram';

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

describe('the diagram box', () => {
  it('is 593px wide at least on a phone and 459px from 768px, scrolling inside itself either way', () => {
    stubWidth(true);
    render(<DiagramBox>x</DiagramBox>);
    expect(screen.getByRole('region', { name: 'Diagram, scroll sideways' }).style.getPropertyValue('--flow-min')).toBe('593px');
    cleanup();
    stubWidth(false);
    render(<DiagramBox>x</DiagramBox>);
    expect(screen.getByRole('region', { name: 'Diagram, scroll sideways' }).style.getPropertyValue('--flow-min')).toBe('459px');
  });
});
