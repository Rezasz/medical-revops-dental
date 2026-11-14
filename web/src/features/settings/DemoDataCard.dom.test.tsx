// @vitest-environment jsdom
// The demo data card through its real client, with `fetch` standing in for the server: when it shows, what the dialog sends,
// what it locks, and how the card follows a reset and the history it starts.
import type { DemoHistoryView, DemoResetView, HistoryBlock } from '@contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoDataCard } from './DemoDataCard';
import { ResetDialog } from './ResetDialog';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const NONE: DemoResetView = { state: 'none', step: null, history: false, started_at: null, finished_at: null, cleared: null, error_code: null };
const RUNNING: DemoResetView = { state: 'running', step: 'pausing', history: true, started_at: '2026-11-14T08:00:00.000Z', finished_at: null, cleared: null, error_code: null };
const NO_HISTORY: DemoHistoryView = { state: 'none', seed: null, days: null, from: null, to: null, done_through: null, counts: {}, generated_at: null, error_class: null };
const DONE_HISTORY: DemoHistoryView = { ...NO_HISTORY, state: 'done', days: 91, from: '2026-08-15', to: '2026-11-13', done_through: '2026-11-13', counts: { conversations: 1470 } };

interface Sent {
  url: string;
  method: string;
  body: unknown;
}
let sent: Sent[] = [];
let fictional = true;
let history: DemoHistoryView = NO_HISTORY;
let available: { ok: true } | { ok: false; reason: HistoryBlock } = { ok: true };
let reset: DemoResetView = NONE;
let postAnswer: () => Response = () => json(202, { reset: RUNNING });
let offsetMs = 0;
let historyAnswer: () => Response = () => json(202, { history: { ...NO_HISTORY, state: 'running' } });

const posts = (): Sent[] => sent.filter((r) => r.method === 'POST');

beforeEach(() => {
  // Below 768px the page is phone Settings, and the dialog a sheet; the card is the same: no width query matches here.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  sent = [];
  fictional = true;
  history = NO_HISTORY;
  available = { ok: true };
  reset = NONE;
  postAnswer = () => json(202, { reset: RUNNING });
  offsetMs = 0;
  historyAnswer = () => json(202, { history: { ...NO_HISTORY, state: 'running' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const req: Sent = { url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      sent.push(req);
      if (req.url === '/api/demo/time') return fictional ? json(200, { fictional: true, offset_ms: offsetMs }) : json(403, { error: 'admin_only' });
      if (req.url === '/api/demo/history') return req.method === 'POST' ? historyAnswer() : json(200, { history, available });
      if (req.url === '/api/demo/reset') return req.method === 'POST' ? postAnswer() : json(200, { reset });
      return json(404, { error: 'not_found' });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = async (): Promise<HTMLInputElement> => {
  fireEvent.click(await screen.findByRole('button', { name: 'Reset demo' }));
  return (await screen.findByLabelText('Type RESET to confirm')) as HTMLInputElement;
};
const submit = (): HTMLElement => screen.getAllByRole('button', { name: 'Reset demo' }).at(-1)!;

describe('the demo data card', () => {
  it('shows on fictional data only, with the history line from the server', async () => {
    history = DONE_HISTORY;
    render(<DemoDataCard />);
    await screen.findByText('91 days of demo history, Aug 15 – Nov 13 · 1,470 conversations');
    expect(screen.getByText('Demo data')).toBeTruthy();
    // The demo time line sits under the history line, in the row's sub; Reset demo is the danger button
    expect(screen.getByRole('button', { name: 'Reset demo' }).className).toContain('btn--danger');
    expect(screen.getByText('Demo time is real time')).toBeTruthy();
    // No empty body under the row when there is no failure to show
    expect(document.querySelector('.setting-row__body')).toBeNull();
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /api/demo/time', 'GET /api/demo/history', 'GET /api/demo/reset']);

    // Real data, or not an admin (the time view answers admins only): no card, and nothing else asked for
    cleanup();
    sent = [];
    fictional = false;
    render(<DemoDataCard />);
    await act(async () => {
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(sent.length).toBe(1));
    expect(screen.queryByText('Demo data')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset demo' })).toBeNull();
    expect(sent.map((r) => r.url)).toEqual(['/api/demo/time']);
  });

  it('the demo time line says how far ahead demo time is, and reads it again when a reset ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    offsetMs = (2 * 24 + 3) * 3600_000;
    history = DONE_HISTORY;
    render(<DemoDataCard />);
    await vi.waitFor(() => expect(screen.getByText('Demo time is 2d 3h ahead')).toBeTruthy());
    cleanup();

    reset = { ...RUNNING, step: 'history' };
    render(<DemoDataCard />);
    const tick = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    await tick(0);
    expect(screen.getByText('Writing demo history…')).toBeTruthy();

    // The reset puts demo time back to now; the card learns it when the reset ends
    offsetMs = 0;
    reset = { ...RUNNING, state: 'done', step: 'done', finished_at: '2026-11-14T08:01:00.000Z' };
    await tick(2000);
    expect(screen.getByText('Demo time is real time')).toBeTruthy();
    expect(screen.queryByText('Demo time is 2d 3h ahead')).toBeNull();
  });

  it('Generate starts the history when there is none, and is not offered once it is generated', async () => {
    render(<DemoDataCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate' }));
    await vi.waitFor(() => expect(posts()).toEqual([{ url: '/api/demo/history', method: 'POST', body: {} }]));
    await screen.findByText('Writing demo history');
    // It is running now, so it is not offered again
    expect(screen.queryByRole('button', { name: 'Generate' })).toBeNull();

    cleanup();
    history = DONE_HISTORY;
    available = { ok: false, reason: 'generated' };
    render(<DemoDataCard />);
    await screen.findByText('91 days of demo history, Aug 15 – Nov 13 · 1,470 conversations');
    expect(screen.queryByRole('button', { name: 'Generate' })).toBeNull();

    // Not while a reset runs either
    cleanup();
    history = NO_HISTORY;
    available = { ok: true };
    reset = RUNNING;
    render(<DemoDataCard />);
    await screen.findByText('Pausing the app…');
    expect(screen.queryByRole('button', { name: 'Generate' })).toBeNull();
  });

  it('a refused Generate says why in words, never the bare code', async () => {
    historyAnswer = () => json(403, { error: 'forbidden' });
    render(<DemoDataCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate' }));
    await screen.findByText('Only a staff admin can write the history.');
    expect(screen.queryByText('forbidden')).toBeNull();
    // The button is still there to try again
    expect(screen.getByRole('button', { name: 'Generate' })).toBeTruthy();
  });

  it('the button enables on RESET only, and the POST carries { confirm, history } with the box on', async () => {
    history = DONE_HISTORY;
    render(<DemoDataCard />);
    const field = await open();
    expect(submit().hasAttribute('disabled')).toBe(true);
    for (const typed of ['reset', 'RESE', 'RESET now']) {
      fireEvent.change(field, { target: { value: typed } });
      expect(submit().hasAttribute('disabled'), typed).toBe(true);
    }
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect([box.checked, box.disabled]).toEqual([true, false]);
    fireEvent.change(field, { target: { value: 'RESET' } });
    expect(submit().hasAttribute('disabled')).toBe(false);
    expect(posts()).toEqual([]);

    fireEvent.click(submit());
    await screen.findByText('Pausing the app…');
    expect(posts()).toEqual([{ url: '/api/demo/reset', method: 'POST', body: { confirm: 'RESET', history: true } }]);
    // The dialog is closed, and the card shows the step in place of the button
    expect(screen.queryByLabelText('Type RESET to confirm')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset demo' })).toBeNull();
  });

  it('the dialog lists what is cleared and what is kept', async () => {
    history = DONE_HISTORY;
    render(<DemoDataCard />);
    await open();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Reset the demo', 'Cleared', 'Kept']);
    const items = within(dialog)
      .queryAllByRole('listitem')
      .map((li) => li.textContent);
    expect(items.slice(0, 6)).toEqual([
      'Conversations and calls',
      'Workflow runs',
      'Reports and exceptions',
      'Website and ads activity',
      'Reviews and content',
      'Demo time back to now',
    ]);
    expect(items.slice(6)).toEqual(['Staff and sign-ins', 'Settings', 'Integrations and keys', 'Scenarios', 'Workflows', 'Test suites', 'The audit log']);
    // Each list sits under its own heading
    const lists = within(dialog).getAllByRole('list');
    expect(lists.map((l) => l.querySelectorAll('li').length)).toEqual([6, 7]);
  });

  it('a history box that locks while the dialog is open sends history false', async () => {
    const dialog = (available: { ok: true } | { ok: false; reason: HistoryBlock }) => <ResetDialog open available={available} onClose={() => undefined} onStarted={() => undefined} />;
    const view = render(dialog({ ok: true }));
    const field = (await screen.findByLabelText('Type RESET to confirm')) as HTMLInputElement;
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    // A history starts elsewhere while the dialog is open: the box locks, and what was on at mount must not be sent
    view.rerender(dialog({ ok: false, reason: 'running' }));
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'RESET' } });
    fireEvent.click(submit());
    await vi.waitFor(() => expect(posts().map((r) => r.body)).toEqual([{ confirm: 'RESET', history: false }]));
  });

  it('unchecking the box sends history false', async () => {
    render(<DemoDataCard />);
    const field = await open();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(field, { target: { value: 'RESET' } });
    fireEvent.click(submit());
    await screen.findByText('Pausing the app…');
    expect(posts().map((r) => r.body)).toEqual([{ confirm: 'RESET', history: false }]);
  });

  it('a history that cannot run leaves the box off and locked, with the reason, and the POST still says history false', async () => {
    available = { ok: false, reason: 'disabled' };
    render(<DemoDataCard />);
    const field = await open();
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect([box.checked, box.disabled]).toEqual([false, true]);
    expect(screen.getByText('This install has demo history turned off.')).toBeTruthy();
    fireEvent.change(field, { target: { value: 'RESET' } });
    fireEvent.click(submit());
    await screen.findByText('Pausing the app…');
    expect(posts().map((r) => r.body)).toEqual([{ confirm: 'RESET', history: false }]);
  });

  it('a history already written does not lock the box: a reset clears it, so it starts on', async () => {
    history = DONE_HISTORY;
    available = { ok: false, reason: 'generated' };
    render(<DemoDataCard />);
    await open();
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect([box.checked, box.disabled]).toEqual([true, false]);
  });

  it('a refused start stays in the dialog with its reason in words', async () => {
    postAnswer = () => json(409, { error: 'night_running' });
    render(<DemoDataCard />);
    const field = await open();
    fireEvent.change(field, { target: { value: 'RESET' } });
    fireEvent.click(submit());
    await screen.findByText('A night is playing. Try again when it finishes.');
    expect(screen.getByLabelText('Type RESET to confirm')).toBeTruthy();
  });

  it('follows a running reset every 2 seconds, then reads the history again when it is done', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    reset = { ...RUNNING, step: 'clearing' };
    render(<DemoDataCard />);
    const tick = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    await tick(0);
    expect(screen.getByText('Clearing demo activity…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reset demo' })).toBeNull();

    const polls = (): number => sent.filter((r) => r.url === '/api/demo/reset').length;
    const before = polls();
    reset = { ...RUNNING, step: 'sync' };
    await tick(1900);
    expect(polls()).toBe(before);
    await tick(200);
    expect(polls()).toBe(before + 1);
    expect(screen.getByText('Syncing the practice data…')).toBeTruthy();

    // The history follows: the card says where it is, and the polling goes on while either runs
    reset = { ...RUNNING, step: 'history' };
    history = { ...NO_HISTORY, state: 'running', days: 91, from: '2026-08-15', to: '2026-11-13', done_through: '2026-09-01' };
    await tick(2000);
    expect(screen.getByText('Writing demo history…')).toBeTruthy();

    reset = { ...RUNNING, state: 'done', step: 'done', finished_at: '2026-11-14T08:01:00.000Z' };
    history = DONE_HISTORY;
    await tick(2000);
    expect(screen.getByText('91 days of demo history, Aug 15 – Nov 13 · 1,470 conversations')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset demo' })).toBeTruthy();
    // Done: it stops asking
    const settled = sent.length;
    await tick(6000);
    expect(sent.length).toBe(settled);
  });

  it('draws the step list while a reset runs', async () => {
    const marks = (): (string | null)[] => screen.queryAllByRole('listitem').map((li) => li.getAttribute('data-mark'));
    reset = { ...RUNNING, step: 'clearing' };
    render(<DemoDataCard />);
    await screen.findByText('Clearing demo activity…');
    expect(marks()).toEqual(['done', 'current', 'todo', 'todo', 'todo', 'todo', 'todo']);
    // The row's own line keeps the step too
    expect(screen.getAllByText('Clearing demo activity').length).toBe(1);

    // A reset without history has no history row
    cleanup();
    reset = { ...RUNNING, step: 'sync', history: false };
    render(<DemoDataCard />);
    await screen.findByText('Syncing the practice data…');
    expect(marks()).toEqual(['done', 'done', 'done', 'current', 'todo', 'todo']);

    // No list when no reset runs
    cleanup();
    reset = NONE;
    render(<DemoDataCard />);
    await screen.findByRole('button', { name: 'Reset demo' });
    expect(marks()).toEqual([]);
  });

  it('a failed or interrupted reset says so, and the button is back', async () => {
    reset = { ...NONE, state: 'failed', step: 'sync', error_code: 'sync_failed', finished_at: '2026-11-14T08:01:00.000Z' };
    render(<DemoDataCard />);
    await screen.findByText('The practice data could not be synced from the demo systems. Run the reset again.');
    expect(screen.getByRole('button', { name: 'Reset demo' })).toBeTruthy();

    cleanup();
    reset = { ...NONE, state: 'interrupted', step: 'seeding' };
    render(<DemoDataCard />);
    await screen.findByText('The last reset was cut short by a restart. Run it again.');
  });
});
