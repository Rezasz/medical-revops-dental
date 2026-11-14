// @vitest-environment jsdom
// The maintenance screen: nothing until the server answers 503 `resetting`, then the step the reset is at, asked for every
// 2 seconds, and a reload once the app is back.
import type { DemoResetView } from '@contracts';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { Maintenance } from './Maintenance';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const RUNNING: DemoResetView = { state: 'running', step: 'clearing', history: true, started_at: '2026-11-14T08:00:00.000Z', finished_at: null, cleared: null, error_code: null };

let reset: DemoResetView;
let maintenance: boolean;
let polls: number;
let hold: boolean;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  reset = RUNNING;
  maintenance = true;
  polls = 0;
  hold = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/demo/reset') {
        polls += 1;
        // The first answer has not come back yet
        if (hold) return new Promise<Response>(() => undefined);
        return json(200, { reset });
      }
      return maintenance ? json(503, { error: 'resetting' }) : json(200, { count: 0 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tick = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
/** Another page's own request meets the maintenance. */
const meetMaintenance = async (): Promise<void> => {
  await act(async () => {
    await api('GET /api/badge').catch(() => undefined);
  });
};

describe('the maintenance screen', () => {
  it('stays out of the way until a 503 resetting, then shows the step, polls every 2 s, and reloads when the app is back', async () => {
    const reload = vi.fn();
    render(<Maintenance reload={reload} />);
    await tick(5000);
    expect(screen.queryByText('The demo is being reset')).toBeNull();
    expect(polls).toBe(0);

    await meetMaintenance();
    await tick(0);
    expect(screen.getByText('The demo is being reset')).toBeTruthy();
    expect(screen.getByText('Clearing demo activity. This page reloads when the app is back.')).toBeTruthy();
    expect(polls).toBe(1);

    reset = { ...RUNNING, step: 'sync' };
    await tick(1900);
    expect(polls).toBe(1);
    await tick(200);
    expect(polls).toBe(2);
    expect(screen.getByText('Syncing the practice data. This page reloads when the app is back.')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();

    // The app serves again from the history step on (maintenance is off while it is written), so the page goes back to work
    reset = { ...RUNNING, step: 'history' };
    await tick(2000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads when the reset ends, done or failed, and asks again through an error', async () => {
    const reload = vi.fn();
    render(<Maintenance reload={reload} />);
    await meetMaintenance();
    await tick(0);
    // The server is restarting: the poll fails, and the screen stays and keeps asking
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('network'))));
    await tick(2000);
    expect(screen.getByText('The demo is being reset')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();

    vi.stubGlobal('fetch', vi.fn(async () => json(200, { reset: { ...RUNNING, state: 'failed', step: 'sync', error_code: 'sync_failed' } })));
    await tick(2000);
    expect(reload).toHaveBeenCalledTimes(1);
    // One reload, however many answers follow
    await tick(6000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('shows the step list under the title, the rows before the current one checked and the current one spinning', async () => {
    reset = { ...RUNNING, step: 'sync' };
    render(<Maintenance reload={vi.fn()} />);
    await meetMaintenance();
    await tick(0);
    const marks = (): (string | null)[] => screen.queryAllByRole('listitem').map((li) => li.getAttribute('data-mark'));
    expect(marks()).toEqual(['done', 'done', 'done', 'current', 'todo', 'todo', 'todo']);
    expect(screen.getByText('Writing demo history')).toBeTruthy();
    // The title and its detail line stay
    expect(screen.getByText('Syncing the practice data. This page reloads when the app is back.')).toBeTruthy();

    // The list follows the poll
    reset = { ...RUNNING, step: 'resuming', history: false };
    await tick(2000);
    expect(marks()).toEqual(['done', 'done', 'done', 'done', 'done', 'current']);
    expect(screen.queryByText('Writing demo history')).toBeNull();
  });

  it('draws no list before the first answer', async () => {
    hold = true;
    render(<Maintenance reload={vi.fn()} />);
    await meetMaintenance();
    await tick(0);
    expect(screen.getByText('The demo is being reset')).toBeTruthy();
    expect(polls).toBe(1);
    expect(screen.queryAllByRole('listitem')).toEqual([]);
  });
});
