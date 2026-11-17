// @vitest-environment jsdom
// The demo phone numbers card through its real client, with `fetch` standing in for the server and its allowlist: when
// it shows, the list, adding one number or a pasted batch, remove, and that no number reaches the console.
import type { DemoAllowlistEntry } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoNumbersCard } from './DemoNumbersCard';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const SAM: DemoAllowlistEntry = { phone: '+16025550123', label: 'Sam', added_at: '2026-11-18T15:12:00.000Z' };
const LEE: DemoAllowlistEntry = { phone: '+442079460958', label: 'Lee (London)', added_at: '2026-11-18T16:30:00.000Z' };

interface Sent {
  method: string;
  url: string;
  body: unknown;
}
let sent: Sent[] = [];
let allowlist: DemoAllowlistEntry[] = [];
let timeAnswer: () => Response = () => json(200, { fictional: true, offset_ms: 0 });
/** numbers the fake server answers 400 / 500 to */
let invalid = new Set<string>();
let broken = new Set<string>();
let removeAnswer: (() => Response) | null = null;

const posts = (): unknown[] => sent.filter((r) => r.method === 'POST').map((r) => r.body);
const view = () => ({ outreach_paused: false, batch_caps: {}, allowlist });

beforeEach(() => {
  sent = [];
  allowlist = [];
  invalid = new Set();
  broken = new Set();
  removeAnswer = null;
  timeAnswer = () => json(200, { fictional: true, offset_ms: 0 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { phone: string; label: string }) : undefined;
      sent.push({ method, url, body });
      if (url === '/api/demo/time') return timeAnswer();
      if (url === '/api/gate' && method === 'GET') return json(200, view());
      if (url === '/api/gate/demo-allowlist' && method === 'POST') {
        if (invalid.has(body!.phone)) return json(400, { error: 'invalid_request', message: 'invalid: phone' });
        if (broken.has(body!.phone)) return json(500, { error: 'internal' });
        if (allowlist.some((e) => e.phone === body!.phone)) return json(409, { error: 'already_listed' });
        allowlist = [...allowlist, { phone: body!.phone, label: body!.label, added_at: '2026-11-18T17:00:00.000Z' }];
        return json(200, view());
      }
      if (url.startsWith('/api/gate/demo-allowlist/') && method === 'DELETE') {
        if (removeAnswer) return removeAnswer();
        const phone = decodeURIComponent(url.slice('/api/gate/demo-allowlist/'.length));
        allowlist = allowlist.filter((e) => e.phone !== phone);
        return json(200, view());
      }
      return json(404, { error: 'not_found' });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const field = async (): Promise<HTMLTextAreaElement> => (await screen.findByLabelText('Add numbers')) as HTMLTextAreaElement;
const type = async (text: string): Promise<void> => {
  fireEvent.change(await field(), { target: { value: text } });
};
const add = (): HTMLElement => screen.getByRole('button', { name: 'Add' });

describe('the demo phone numbers card', () => {
  it('shows on fictional data only, and asks the allowlist of nobody else', async () => {
    allowlist = [SAM];
    render(<DemoNumbersCard />);
    await screen.findByText('(602) 555-0123');
    expect(screen.getByText('Demo phone numbers')).toBeTruthy();
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /api/demo/time', 'GET /api/gate']);

    // Real data: no card, and the allowlist is not asked for
    cleanup();
    sent = [];
    timeAnswer = () => json(200, { fictional: false, offset_ms: 0 });
    render(<DemoNumbersCard />);
    await vi.waitFor(() => expect(sent.length).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Demo phone numbers')).toBeNull();
    expect(sent.map((r) => r.url)).toEqual(['/api/demo/time']);

    // Not an admin (the time view answers admins only): the same
    cleanup();
    sent = [];
    timeAnswer = () => json(403, { error: 'admin_only' });
    render(<DemoNumbersCard />);
    await vi.waitFor(() => expect(sent.length).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Demo phone numbers')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
    expect(sent.map((r) => r.url)).toEqual(['/api/demo/time']);
  });

  it('says what the list is for, in one line', async () => {
    render(<DemoNumbersCard />);
    await screen.findByText('In demo mode the app texts and messages only the numbers listed here, and ignores texts from any other.');
  });

  it('lists each number as it reads, with its label, when it was added and a Remove button, newest first', async () => {
    allowlist = [SAM, LEE];
    render(<DemoNumbersCard />);
    await screen.findByText('(602) 555-0123');
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^\+442079460958.*Lee \(London\).*Added Nov 18.*9:30 am.*Remove$/),
      expect.stringMatching(/^\(602\) 555-0123.*Sam.*Added Nov 18.*8:12 am.*Remove$/),
    ]);
    expect(within(rows[1]!).getByRole('button', { name: 'Remove (602) 555-0123' })).toBeTruthy();
    expect(screen.queryByText(/Nothing listed yet/)).toBeNull();
  });

  it('has an empty state', async () => {
    render(<DemoNumbersCard />);
    await screen.findByText('Nothing listed yet. Add the numbers of the people in the room.');
    expect(screen.queryAllByRole('listitem')).toEqual([]);
  });

  it('adds one number: sends E.164 with the label, lists it, says so and empties the field', async () => {
    render(<DemoNumbersCard />);
    await type('+1 602 555 0123 Sam');
    fireEvent.click(add());
    await screen.findByText('Added 1.');
    expect(posts()).toEqual([{ phone: '+16025550123', label: 'Sam' }]);
    expect(screen.getByText('(602) 555-0123')).toBeTruthy();
    expect((await field()).value).toBe('');
    expect(screen.queryByText('Nothing listed yet. Add the numbers of the people in the room.')).toBeNull();
  });

  it('adds nothing while the field is blank', async () => {
    render(<DemoNumbersCard />);
    await type('  \n ');
    expect(add().hasAttribute('disabled')).toBe(true);
    fireEvent.click(add());
    expect(posts()).toEqual([]);
  });

  it('adds a batch with good, repeated and bad lines, and reads the result in one line', async () => {
    allowlist = [SAM];
    render(<DemoNumbersCard />);
    await screen.findByText('(602) 555-0123');
    // Four new numbers, one already on the list (a 409), one repeated in the paste, one that is not a number
    await type('602 555 0101 Ann\n(602) 555-0102\n602-555-0103, +44 20 7946 0958 Lee\n+1 602 555 0123 Sam\nabc\n602 555 0101 again');
    fireEvent.click(add());
    await screen.findByText("Added 4. Already listed 2. Not a phone number: 'abc'.");
    expect(posts()).toEqual([
      { phone: '+16025550101', label: 'Ann' },
      { phone: '+16025550102', label: 'Demo guest' },
      { phone: '+16025550103', label: 'Demo guest' },
      { phone: '+442079460958', label: 'Lee' },
      { phone: '+16025550123', label: 'Sam' },
    ]);
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    // What was not a number stays in the field to fix; what went in does not
    expect((await field()).value).toBe('abc');
  });

  it('counts a number the server refuses as not a phone number, and keeps one it could not take for a retry', async () => {
    invalid = new Set(['+16025550102']);
    broken = new Set(['+16025550103']);
    render(<DemoNumbersCard />);
    await type('602 555 0101\n602 555 0102\n602 555 0103 Zed');
    fireEvent.click(add());
    await screen.findByText("Added 1. Not a phone number: '602 555 0102'. Could not add 1: try again.");
    expect((await field()).value).toBe('602 555 0102\n602 555 0103 Zed');
    // The retry goes through once the server is well
    broken = new Set();
    invalid = new Set();
    fireEvent.click(add());
    await screen.findByText('Added 2.');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('removes a number with one tap, by its encoded E.164, and drops it from the list', async () => {
    allowlist = [SAM, LEE];
    render(<DemoNumbersCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove (602) 555-0123' }));
    await waitFor(() => expect(screen.queryByText('(602) 555-0123')).toBeNull());
    expect(sent.filter((r) => r.method === 'DELETE').map((r) => r.url)).toEqual(['/api/gate/demo-allowlist/%2B16025550123']);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('a refused remove says so, and the number stays', async () => {
    allowlist = [SAM];
    removeAnswer = () => json(404, { error: 'not_found' });
    render(<DemoNumbersCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove (602) 555-0123' }));
    await screen.findByText('not found');
    expect(screen.getByText('(602) 555-0123')).toBeTruthy();
  });

  it('sends no number to the console, on success or on failure', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    broken = new Set(['+16025550103']);
    allowlist = [SAM];
    render(<DemoNumbersCard />);
    await type('602 555 0101\n602 555 0103\nabc');
    fireEvent.click(add());
    await screen.findByText(/Could not add 1/);
    fireEvent.click(screen.getByRole('button', { name: 'Remove (602) 555-0123' }));
    await waitFor(() => expect(screen.queryByText('(602) 555-0123')).toBeNull());
    expect(spies.flatMap((s) => s.mock.calls)).toEqual([]);
  });
});
