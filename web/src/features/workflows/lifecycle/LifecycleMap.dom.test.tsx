// @vitest-environment jsdom
// FD-104's m4: below 768 px the lifecycle map is the stage list and no picture, and above it the picture and no list. Each
// test looks for one thing only its branch shows. The stub answers the stages' fetch; the component picks the branch.
import type { WorkflowsApi } from '@contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LifecycleMap } from './LifecycleMap';

type Lifecycle = WorkflowsApi['GET /api/workflows/lifecycle']['res'];

const STAGES: Lifecycle = {
  stages: [
    {
      key: 'recall',
      label: 'Recall',
      patients: 214,
      workflows: [{ key: 'recall-six-month', name: 'Six-month recall', pattern: 'cadence', status: 'on', active: 2, sent_7d: 40, booked_7d: 6 }],
      covered: true,
    },
  ],
  demo: null,
};

// Only the stage list writes a workflow's figures under its stage; the map shows them only once a stage is clicked.
const FIGURES = '2 active · 40 sent · 6 booked in 7 days';
// Only the map draws this under the picture.
const MAP_HINT = 'Click a stage to see its workflows.';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(STAGES), { status: 200, headers: { 'content-type': 'application/json' } })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const answer = (body: Lifecycle): void => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })));
};

describe('LifecycleMap', () => {
  it('narrow, the lifecycle map shows the stage list and not the map', async () => {
    render(<LifecycleMap narrow />);
    expect(await screen.findByText(FIGURES)).not.toBeNull();
    expect(screen.queryByText(MAP_HINT)).toBeNull();
    expect(screen.queryByRole('group', { name: /^The patient journey/ })).toBeNull();
  });

  it('wide, it shows the map and not the stage list', async () => {
    render(<LifecycleMap narrow={false} />);
    expect(await screen.findByText(MAP_HINT)).not.toBeNull();
    expect(screen.queryByRole('group', { name: /^The patient journey/ })).not.toBeNull();
    expect(screen.queryByText(FIGURES)).toBeNull();
    // The picture draws the stage's words in its box (its own wording, so that the list's heading below is absent for the right reason)
    expect(screen.queryAllByText(/^Recall · 214/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: 'Recall · 214 due' })).toBeNull();
  });

  it('shows the demo-data note when the route says so, and nothing when it does not', async () => {
    answer({ ...STAGES, demo: { from: '2026-11-03', to: '2026-11-10', conversations: 40, calls: 20 } });
    const first = render(<LifecycleMap narrow />);
    expect(await screen.findByText('Includes demo history · Nov 3 – Nov 10')).not.toBeNull();
    first.unmount();
    answer(STAGES);
    render(<LifecycleMap narrow />);
    expect(await screen.findByText(FIGURES)).not.toBeNull();
    expect(screen.queryByText(/Includes demo history/)).toBeNull();
  });
});
