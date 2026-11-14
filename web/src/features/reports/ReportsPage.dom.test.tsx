// @vitest-environment jsdom
// The Reports page through its real client, with `fetch` standing in for the server: what the tiles link to, the Chart | Table
// toggle, the empty state, the range picker's requests and a refused range.
import type { LiveNow, LiveReport, SessionUser } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReportsPage } from './index';

// The signed-in user: the Handled by table reads the survey's settings for an admin only.
let user: SessionUser = { kind: 'owner' };
vi.mock('../../app/session', async (orig) => ({
  ...(await orig<typeof import('../../app/session')>()),
  useSession: () => ({ me: { user, name: 'Casey Morgan', must_change: false } }),
}));

// Invented people and numbers.
const NOW: LiveNow = {
  now: '2026-11-10T17:00:00.000Z',
  tiles: { open: 16, unattended: 3, unattended_at_risk: 2, unassigned: 7, pending_approval: 4 },
  online: [
    { staff_id: 1, name: 'Casey Morgan', title: 'Front desk lead', teams: ['Front desk'], state: 'online', last_seen_at: '2026-11-10T16:59:30.000Z' },
    { staff_id: 2, name: 'Riley Quinn', title: null, teams: ['Billing'], state: 'away', last_seen_at: '2026-11-10T16:50:00.000Z' },
    { staff_id: 3, name: 'Drew Parker', title: 'Hygienist', teams: [], state: 'offline', last_seen_at: null },
  ],
};
const traffic = Array.from({ length: 24 }, (_, hour) => ({ hour, office: hour === 9 ? 38 : 0, after_hours: hour === 22 ? 5 : 0 }));
const REPORT: LiveReport = {
  range: { from: '2026-11-04', to: '2026-11-10', days: 7 },
  traffic,
  peak: { weekday: 'tue', hour: 9, count: 38 },
  after_hours_share: 0.41,
  handled: [
    { key: 'assistant', label: 'Assistant', conversations: 40, first_reply: { median: 4, unit: 's' }, promises: { kept: 10, due: 10 }, satisfaction: null },
    { key: 'front', label: 'Front desk', conversations: 10, first_reply: { median: 65, unit: 'business_min' }, promises: { kept: 23, due: 25 }, satisfaction: null },
  ],
  demo: null,
};
const EMPTY: LiveReport = { ...REPORT, traffic: traffic.map((t) => ({ ...t, office: 0, after_hours: 0 })), peak: null, after_hours_share: null, handled: [] };

let asked: string[] = [];
let answer: (url: string) => Response;
const SURVEY_OFF = { settings: { enabled: false, delay_minutes: 60 }, preview: { en: 'a', es: 'b' }, answered_30d: 0 };
const SURVEY_ON = { ...SURVEY_OFF, settings: { enabled: true, delay_minutes: 60 } };
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  asked = [];
  user = { kind: 'owner' };
  answer = (url) => (url.startsWith('/api/reports/live/now') ? json(200, NOW) : url === '/api/survey/settings' ? json(200, SURVEY_OFF) : json(200, REPORT));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      return answer(url);
    }),
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Reports page', () => {
  it('draws the tiles as links to the patient inbox, who is online, and the Handled by rows', async () => {
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');

    const open = screen.getByRole('link', { name: /Open/ });
    expect(open.getAttribute('href')).toBe('/inbox?view=all&kind=patient');
    expect(screen.getByRole('link', { name: /Unassigned/ }).getAttribute('href')).toBe('/inbox?view=unassigned&kind=patient');
    expect(within(screen.getByRole('link', { name: /Unattended/ })).getByText('2 at risk')).toBeTruthy();
    expect(screen.getByText("Who's online")).toBeTruthy();
    expect(screen.getByText('1 online')).toBeTruthy();
    expect(screen.getByText('Away')).toBeTruthy();
    expect(screen.getByText('Busiest: Tue 9 am · 38')).toBeTruthy();
    expect(screen.getByText('After hours, the assistant took 41 % of all conversations')).toBeTruthy();

    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    // the header, then one row each
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText('4 s')).toBeTruthy();
    expect(within(rows[1]!).getByText('100 %')).toBeTruthy();
    expect(within(rows[2]!).getByText('1 h 05')).toBeTruthy();
    expect(within(rows[2]!).getByText('92 %')).toBeTruthy();
    expect(within(rows[2]!).getByTitle('No answers in this range')).toBeTruthy();
    // the first call of each route, with the default range
    expect(asked).toContain('/api/reports/live/now');
    expect(asked).toContain('/api/reports/live?range=7d');
  });

  it('an admin with the survey off sees Turn on the survey; staff never read the survey settings', async () => {
    // an admin, the survey off: one link to Settings, once, not in each row
    render(<ReportsPage />);
    const link = await screen.findByRole('link', { name: 'Turn on the survey' });
    expect(link.getAttribute('href')).toBe('/settings');
    expect(screen.getAllByRole('link', { name: 'Turn on the survey' })).toHaveLength(1);
    expect(asked.filter((u) => u === '/api/survey/settings')).toEqual(['/api/survey/settings']);
    cleanup();

    // the survey on: no link
    asked = [];
    answer = (url) => (url.startsWith('/api/reports/live/now') ? json(200, NOW) : url === '/api/survey/settings' ? json(200, SURVEY_ON) : json(200, REPORT));
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    await waitFor(() => expect(asked).toContain('/api/survey/settings'));
    expect(screen.queryByRole('link', { name: 'Turn on the survey' })).toBeNull();
    cleanup();

    // a read that fails: no link, and the table is still there
    asked = [];
    answer = (url) => (url.startsWith('/api/reports/live/now') ? json(200, NOW) : url === '/api/survey/settings' ? json(500, { error: 'internal' }) : json(200, REPORT));
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    await waitFor(() => expect(asked).toContain('/api/survey/settings'));
    expect(screen.queryByRole('link', { name: 'Turn on the survey' })).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
    cleanup();

    // staff (and an admin staff member is not one): the survey's settings are never asked for, and no link shows
    asked = [];
    user = { kind: 'staff', staff_id: 7, role: 'staff' };
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(3);
    expect(asked.filter((u) => u.startsWith('/api/survey'))).toEqual([]);
    expect(screen.queryByRole('link', { name: 'Turn on the survey' })).toBeNull();
    cleanup();

    // with answers, the cell shows the average and its tooltip counts them
    asked = [];
    user = { kind: 'owner' };
    const withAnswers: LiveReport = { ...REPORT, handled: REPORT.handled.map((h) => (h.key === 'front' ? { ...h, satisfaction: { average: 4.25, answers: 38 } } : h)) };
    answer = (url) => (url.startsWith('/api/reports/live/now') ? json(200, NOW) : url === '/api/survey/settings' ? json(200, SURVEY_ON) : json(200, withAnswers));
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    const cell = (await screen.findByTitle('38 answers')) as HTMLElement;
    expect(cell.textContent).toBe('4.3');
  });

  it('the Chart | Table toggle shows the same numbers as a table', async () => {
    render(<ReportsPage />);
    await screen.findByText('Busiest: Tue 9 am · 38');
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    const tables = screen.getAllByRole('table');
    const chartTable = tables.find((t) => within(t).queryByText('After hours') !== null && within(t).queryByText('Office hours') !== null)!;
    expect(within(chartTable).getAllByRole('row')).toHaveLength(25);
    expect(within(within(chartTable).getByText('9 am').closest('tr')!).getByText('38')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chart' }));
    expect(screen.getByText('Busiest: Tue 9 am · 38')).toBeTruthy();
  });

  it('an empty range says so, with no chart and no Handled by table', async () => {
    answer = (url) => (url.startsWith('/api/reports/live/now') ? json(200, NOW) : json(200, EMPTY));
    render(<ReportsPage />);
    await screen.findByText('No conversations in this range.');
    expect(screen.queryByText('Traffic by hour')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    // who is online still shows: it is the present, not the range
    expect(screen.getByText('Casey Morgan')).toBeTruthy();
  });

  it('a preset asks for its range, and a bad custom range is refused before any request', async () => {
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: '30 days' }));
    await waitFor(() => expect(asked).toContain('/api/reports/live?range=30d'));

    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    const dialog = screen.getByRole('dialog', { name: 'Custom date range' });
    fireEvent.change(within(dialog).getByLabelText('From'), { target: { value: '2026-11-09' } });
    fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '2026-11-02' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('The start is after the end.');
    expect(asked.filter((u) => u.includes('from='))).toEqual([]);

    fireEvent.change(within(dialog).getByLabelText('From'), { target: { value: '2026-11-02' } });
    fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '2026-11-09' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(asked).toContain('/api/reports/live?from=2026-11-02&to=2026-11-09'));
  });

  it('a range the server refuses reads in words, and the console carries the code only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = (url) => (url.startsWith('/api/reports/live/now') ? json(200, NOW) : json(400, { error: 'range_too_big' }));
    render(<ReportsPage />);
    await screen.findByText('That range holds too many conversations to chart. Pick a shorter one.');
    expect(warn.mock.calls.flat()).toEqual(['reports range failed', 'range_too_big']);
    warn.mockRestore();
  });
});

// Held-out plant p3: a tile shows another tile's number. The page test asserted every tile's link and chip, never a count.
describe('the Reports page tiles', () => {
  it('each tile shows its own count, read from the matching field of live/now', async () => {
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    // NOW.tiles: open 16, unattended 3, unattended_at_risk 2, unassigned 7, pending_approval 4: every number differs
    expect(within(screen.getByRole('link', { name: /Open/ })).getByText('16')).toBeTruthy();
    expect(within(screen.getByRole('link', { name: /Unattended/ })).getByText('3')).toBeTruthy();
    expect(within(screen.getByRole('link', { name: /Unassigned/ })).getByText('7')).toBeTruthy();
    expect(within(screen.getByRole('link', { name: /Pending approval/ })).getByText('4')).toBeTruthy();
    expect(within(screen.getByRole('link', { name: /Unattended/ })).getByText('2 at risk')).toBeTruthy();
  });
});
