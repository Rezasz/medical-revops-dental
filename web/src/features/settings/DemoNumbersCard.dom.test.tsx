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
/** numbers, as typed, that the fake server answers 400 / 500 to (the real one refuses what libphonenumber calls invalid) */
let invalid = new Set<string>();
let broken = new Set<string>();
let removeAnswer: (() => Response) | null = null;

const posts = (): unknown[] => sent.filter((r) => r.method === 'POST').map((r) => r.body);
/** What the server does with a typed number: US when bare, a + number keeps its country, anything else is refused. */
const serverNormalises = (typed: string): string | null => {
  if (invalid.has(typed)) return null;
  const digits = typed.replace(/\D/g, '');
  if (typed.startsWith('+') || typed.startsWith('00')) return /^\d{7,15}$/.test(digits.replace(/^00/, '')) ? `+${digits.replace(/^00/, '')}` : null;
  if (/^[2-9]\d{9}$/.test(digits)) return `+1${digits}`;
  // eleven or more bare digits already carry a country code
  if (/^[1-9]\d{10,14}$/.test(digits)) return `+${digits}`;
  return null;
};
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
        const stored = serverNormalises(body!.phone);
        if (stored === null) return json(400, { error: 'invalid_request', message: 'invalid: phone' });
        if (broken.has(body!.phone)) return json(500, { error: 'internal' });
        if (allowlist.some((e) => e.phone === stored)) return json(409, { error: 'already_listed' });
        allowlist = [...allowlist, { phone: stored, label: body!.label, added_at: '2026-11-18T17:00:00.000Z' }];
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

  it('hides only on a 403: a failed time check shows an error line with a Retry, and Retry loads the card', async () => {
    allowlist = [SAM];
    timeAnswer = () => json(500, { error: 'internal' });
    render(<DemoNumbersCard />);
    await screen.findByText("Couldn't load the demo phone numbers.");
    expect(sent.map((r) => r.url)).toEqual(['/api/demo/time']);
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
    timeAnswer = () => json(200, { fictional: true, offset_ms: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('(602) 555-0123');
    expect(screen.queryByText("Couldn't load the demo phone numbers.")).toBeNull();
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
  });

  it('a network error on the time check is the same: an error line with a Retry', async () => {
    timeAnswer = () => {
      throw new TypeError('Failed to fetch');
    };
    render(<DemoNumbersCard />);
    await screen.findByText("Couldn't load the demo phone numbers.");
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    // and the error text is the short line, not the browser's
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  });

  it('a failed list load shows an error line with a Retry beside the field, and Retry loads the list', async () => {
    allowlist = [SAM];
    let listAnswer: () => Response = () => json(500, { error: 'internal' });
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (url === '/api/gate' && (init?.method ?? 'GET') === 'GET' ? listAnswer() : base(url, init))));
    render(<DemoNumbersCard />);
    await screen.findByText("Couldn't load the demo phone numbers.");
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
    listAnswer = () => json(200, view());
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('(602) 555-0123');
    expect(screen.queryByText("Couldn't load the demo phone numbers.")).toBeNull();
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

  it('adds one number: sends it as typed with the label, lists it as the server stored it, says so and empties the field', async () => {
    render(<DemoNumbersCard />);
    await type('+1 602 555 0123 Sam');
    fireEvent.click(add());
    await screen.findByText('Added 1.');
    expect(posts()).toEqual([{ phone: '+1 602 555 0123', label: 'Sam' }]);
    expect(screen.getByText('(602) 555-0123')).toBeTruthy();
    expect((await field()).value).toBe('');
    expect(screen.queryByText('Nothing listed yet. Add the numbers of the people in the room.')).toBeNull();
  });

  it('sends each number as typed, so the server decides what a phone number is (REV-156-157)', async () => {
    render(<DemoNumbersCard />);
    await type('(602) 555-0101 Sam');
    fireEvent.click(add());
    await screen.findByText('Added 1.');
    expect(posts()).toEqual([{ phone: '(602) 555-0101', label: 'Sam' }]);
  });

  it('puts a typo the server refuses in the bad list, not in Added', async () => {
    invalid = new Set(['555 555 0123']);
    render(<DemoNumbersCard />);
    await type('555 555 0123 Typo');
    fireEvent.click(add());
    await screen.findByText("Not a phone number: '555 555 0123 Typo'.");
    expect(screen.queryByText(/Added/)).toBeNull();
    expect(posts()).toEqual([{ phone: '555 555 0123', label: 'Typo' }]);
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    expect((await field()).value).toBe('555 555 0123 Typo');
  });

  it('leaves shapes the server takes to the server: bare international digits and a 00 prefix', async () => {
    render(<DemoNumbersCard />);
    await type('971501234567 Dana\n0044 20 7946 0958');
    fireEvent.click(add());
    await screen.findByText('Added 2.');
    expect(posts()).toEqual([
      { phone: '971501234567', label: 'Dana' },
      { phone: '0044 20 7946 0958', label: 'Demo guest' },
    ]);
    expect(screen.getByText('+442079460958')).toBeTruthy();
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
    // As typed; the repeat inside the paste and the number already listed are not sent again
    expect(posts()).toEqual([
      { phone: '602 555 0101', label: 'Ann' },
      { phone: '(602) 555-0102', label: 'Demo guest' },
      { phone: '602-555-0103', label: 'Demo guest' },
      { phone: '+44 20 7946 0958', label: 'Lee' },
    ]);
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    // What was not a number stays in the field to fix; what went in does not
    expect((await field()).value).toBe('abc');
  });

  it('counts a number the server refuses as not a phone number, and keeps one it could not take for a retry', async () => {
    invalid = new Set(['602 555 0102']);
    broken = new Set(['602 555 0103']);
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

  it('a remove answering 404 drops the row without an error: the number is already gone', async () => {
    allowlist = [SAM, LEE];
    removeAnswer = () => json(404, { error: 'not_found' });
    render(<DemoNumbersCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove (602) 555-0123' }));
    await waitFor(() => expect(screen.queryByText('(602) 555-0123')).toBeNull());
    expect(screen.queryByText('not found')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    // The other row is still there, and Remove works again
    expect((screen.getByRole('button', { name: 'Remove +442079460958' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a remove the server could not do says so, and the number stays', async () => {
    allowlist = [SAM];
    removeAnswer = () => json(500, { error: 'internal' });
    render(<DemoNumbersCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove (602) 555-0123' }));
    await screen.findByText('internal');
    expect(screen.getByText('(602) 555-0123')).toBeTruthy();
  });

  it('sends no number to the console, on success or on failure', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    broken = new Set(['602 555 0103']);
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
