// @vitest-environment jsdom
// The checklist's "How?" link (FD-82): an item with a help article links it, and one without shows none.
import type { ChecklistStepView } from '@contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { StepCard } from './StepCard';

const item = (id: string, label: string, fix: boolean) => ({
  id,
  label,
  done: false,
  detail: 'detail',
  optional: false,
  badge: null,
  fix: fix ? { path: '/assistant/guardrails', label: 'Open' } : null,
});
// `guardrails` has an article; `no-article` is an invented id that none names.
const STEP: ChecklistStepView = {
  id: 'teach',
  n: 2,
  title: 'Teach your assistant',
  blurb: 'b',
  done: 0,
  total: 2,
  items: [item('guardrails', 'Guardrails', true), item('no-article', 'Something else', true)],
};

afterEach(cleanup);

describe('a setup item', () => {
  it('shows "How?" linking its article, and none when no article names it', () => {
    render(<StepCard step={STEP} state="current" patterns={['/assistant/guardrails']} />);
    const rows = screen.getAllByRole('listitem');
    const how = within(rows[0]!).getByRole('link', { name: 'How?' });
    expect(how.getAttribute('href')).toBe('/help/guardrails');
    // The row's own fix link is still there.
    expect(within(rows[0]!).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/assistant/guardrails');
    expect(within(rows[1]!).queryByRole('link', { name: 'How?' })).toBeNull();
    expect(within(rows[1]!).getByRole('link', { name: 'Open' })).toBeTruthy();
  });

  it('shows "How?" on an item with no fix link too', () => {
    render(<StepCard step={{ ...STEP, items: [item('knowledge', 'Documents', false)] }} state="todo" patterns={[]} />);
    expect(screen.getByRole('link', { name: 'How?' }).getAttribute('href')).toBe('/help/practice-documents');
    expect(screen.queryByRole('link', { name: 'Open' })).toBeNull();
  });
});
