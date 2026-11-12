import type { WorkflowDetail } from '@contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DETAIL } from './fixtures';

// `PatternSettingsForm` keeps its draft in state and saves it through `saveWorkflow`. There is no DOM here, so the hooks it
// uses are stood in for by a one-component runtime (`h`): state is kept by call order, effects do not run, and the test
// presses the form's own `onChange` and `onSave` and reads what `saveWorkflow` was handed. While `h.on` is false the real
// hooks run, so `renderToStaticMarkup` still works.
const h = vi.hoisted(() => ({ on: false, slots: [] as unknown[], at: 0, saved: [] as unknown[] }));
vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>();
  return {
    ...real,
    useState: ((init: unknown) => {
      if (!h.on) return (real.useState as (i: unknown) => unknown)(init);
      const k = h.at++;
      if (!(k in h.slots)) h.slots[k] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [h.slots[k], (v: unknown) => void (h.slots[k] = typeof v === 'function' ? (v as (p: unknown) => unknown)(h.slots[k]) : v)];
    }) as typeof real.useState,
    useEffect: ((...a: Parameters<typeof real.useEffect>) => (h.on ? undefined : real.useEffect(...a))) as typeof real.useEffect,
    useMemo: ((f: () => unknown, d: unknown[]) => (h.on ? f() : real.useMemo(f, d))) as typeof real.useMemo,
  };
});
vi.mock('../../app/session', () => ({ useSession: () => ({ me: { user: { kind: 'owner' } } }) }));
vi.mock('../../lib/useMediaQuery', () => ({ useMediaQuery: () => true }));
vi.mock('../workflows/context', async (orig) => ({ ...(await orig<object>()), useLive: () => ({ live: null, fetchedAt: null, failed: false, admin: true }), useGuard: () => ({ setDirty: () => undefined }) }));
vi.mock('../workflows/api', async (orig) => ({
  ...(await orig<object>()),
  saveWorkflow: (key: string, body: unknown) => {
    h.saved.push([key, body]);
    return Promise.resolve({ workflow: { ...WEEKLY, settings: (body as { settings: object }).settings, version: 2 } });
  },
}));

const { PatternSettingsForm, PatternSettingsFormView } = await import('../workflows/PatternSettingsForm');

type Pattern34 = Exclude<WorkflowDetail, { pattern: 'cadence' }>;
// The weekly summary as FD-51's engine describes it: an admins kind, so no team field, and `team_key: null` in its settings.
const WEEKLY: Pattern34 = {
  ...(DETAIL as Pattern34),
  key: 'weekly_summary',
  name: 'Weekly summary',
  settings: { team_key: null, at: '07:30', days: ['mon'], push: 'on' },
  params: (DETAIL as Pattern34).params.filter((p) => p.name !== 'team_key').map((p) => (p.name === 'at' ? { ...p, options: ['07:15', '07:30', '07:45'].map((v) => ({ value: v, label: v })), default: '07:30' } : p)),
};

beforeEach(() => {
  h.on = false;
  h.slots.length = 0;
  h.at = 0;
  h.saved.length = 0;
});

describe("the weekly summary's settings form", () => {
  it('shows no team field, and the body it saves carries team_key: null', async () => {
    // No team field: the admins' report has no team to pick.
    const markup = renderToStaticMarkup(
      <PatternSettingsFormView
        workflow={WEEKLY}
        mode="edit"
        draft={WEEKLY.settings}
        errors={{}}
        notice={null}
        error={null}
        dirty={false}
        busy={false}
        diagram={null}
        onChange={() => undefined}
        onSave={() => undefined}
        onDiscard={() => undefined}
      />,
    );
    expect(markup).not.toContain('Team that reads it');
    for (const label of ['Prepared at', 'Days', 'Push notification']) expect(markup).toContain(label);

    // Change the time and save: the settings go to the server whole, with the null team still in them.
    const form = (PatternSettingsForm({ workflow: WEEKLY }) as ReactElement<{ workflow: Pattern34 }>).type as (p: { workflow: Pattern34 }) => ReactElement<{ draft: Record<string, unknown>; onChange: (n: string, v: string) => void; onSave: () => void }>;
    h.on = true;
    const render = (): ReturnType<typeof form> => {
      h.at = 0;
      return form({ workflow: WEEKLY });
    };
    let view = render();
    expect(view.props.draft).toEqual({ team_key: null, at: '07:30', days: ['mon'], push: 'on' });
    view.props.onChange('at', '07:45');
    view = render();
    expect(view.props.draft).toEqual({ team_key: null, at: '07:45', days: ['mon'], push: 'on' });
    view.props.onSave();
    await Promise.resolve();
    expect(h.saved).toEqual([['weekly_summary', { settings: { team_key: null, at: '07:45', days: ['mon'], push: 'on' } }]]);
    // The server's answer comes back as the saved form: the null is still there.
    await new Promise((r) => setTimeout(r, 0));
    view = render();
    expect(view.props.draft).toEqual({ team_key: null, at: '07:45', days: ['mon'], push: 'on' });
  });
});
