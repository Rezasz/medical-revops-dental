// @vitest-environment jsdom
// The sidebar's setup card (FD-81, plan L19232-19236): it asks on a route change at most every 30 s and shows no error.
// Each case opens on a good read that shows the card, so a later "hidden" is the card going, not a read that never came.
import type { SetupChecklist } from '@contracts';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigate } from '../../app/router';
import { SetupProgressCard } from './SidebarCard';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const checklist = (next: SetupChecklist['next']): SetupChecklist => ({ steps: [], done: 3, total: 9, next });
const NEXT = { id: 'guardrails', label: 'Set your guardrails', fix: { path: '/assistant/guardrails', label: 'Open' } };

let answers: Array<() => Response> = [];
let reads = 0;
let urls: string[] = [];

// Later than the card's 30 s, in the clock the card reads: the page's own time, which only Date feeds in a test.
const thirtyOneSeconds = (): void => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.advanceTimersByTime(31_000);
};

beforeEach(() => {
  reads = 0;
  urls = [];
  // jsdom has no scrollTo, which navigate() calls.
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      const answer = answers[reads] ?? answers[answers.length - 1]!;
      reads += 1;
      return answer();
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('the sidebar setup card', () => {
  it('a failed read hides the card', async () => {
    answers = [() => json(checklist(NEXT)), () => json({ error: 'server_error' }, 500)];
    render(<SetupProgressCard />);
    expect(await screen.findByText('Next: Set your guardrails')).not.toBeNull();
    thirtyOneSeconds();
    act(() => navigate('/assistant'));
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() => expect(screen.queryByText('Next: Set your guardrails')).toBeNull());
    expect(screen.queryByText('Setup progress')).toBeNull();
  });

  it('a null next hides the card', async () => {
    answers = [() => json(checklist(NEXT)), () => json(checklist(null))];
    render(<SetupProgressCard />);
    expect(await screen.findByText('Next: Set your guardrails')).not.toBeNull();
    thirtyOneSeconds();
    act(() => navigate('/assistant'));
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() => expect(screen.queryByText('Next: Set your guardrails')).toBeNull());
    expect(screen.queryByText('Setup progress')).toBeNull();
  });

  it('a second route change within 30 s makes no request', async () => {
    answers = [() => json(checklist(NEXT))];
    render(<SetupProgressCard />);
    expect(await screen.findByText('Next: Set your guardrails')).not.toBeNull();
    expect(reads).toBe(1);
    act(() => navigate('/assistant'));
    act(() => navigate('/calls'));
    // Let any request the two changes made start before the count is read.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(reads).toBe(1);
    // Past 30 s the next change asks again, so the count above is the card's rule and not a stub that never answers twice.
    thirtyOneSeconds();
    act(() => navigate('/patients'));
    await waitFor(() => expect(reads).toBe(2));
    expect(urls).toEqual(['/api/setup/checklist', '/api/setup/checklist']);
  });
});
