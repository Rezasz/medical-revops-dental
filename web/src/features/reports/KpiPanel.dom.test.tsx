// @vitest-environment jsdom
// The KPIs tab through the Reports page and its real client, with `fetch` standing in for the server: who sees the tab, the
// range it asks for, a card's words, and the card that cannot be counted. Invented people and figures.
import type { KpiReport, KpiView, LiveNow, LiveReport, SessionUser } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportsClient } from './api';
import { KpiPanel } from './KpiPanel';
import { ReportsPage } from './index';

// The signed-in user, as FD-84's ReportsPage test sets it.
let user: SessionUser = { kind: 'owner' };
vi.mock('../../app/session', async (orig) => ({
  ...(await orig<typeof import('../../app/session')>()),
  useSession: () => ({ me: { user, name: 'Casey Morgan', must_change: false } }),
}));

const NOW: LiveNow = {
  now: '2026-11-10T17:00:00.000Z',
  tiles: { open: 16, unattended: 3, unattended_at_risk: 2, unassigned: 7, pending_approval: 4 },
  online: [{ staff_id: 1, name: 'Casey Morgan', title: 'Front desk lead', teams: ['Front desk'], state: 'online', last_seen_at: '2026-11-10T16:59:30.000Z' }],
};
const LIVE: LiveReport = {
  range: { from: '2026-11-04', to: '2026-11-10', days: 7 },
  traffic: Array.from({ length: 24 }, (_, hour) => ({ hour, office: hour === 9 ? 38 : 0, after_hours: 0 })),
  peak: { weekday: 'tue', hour: 9, count: 38 },
  after_hours_share: null,
  handled: [],
  demo: null,
};

const base = { group: 'front_desk', how: 'Conversations the assistant closed, over all conversations.', window: 'range', window_label: '7 days', source: 'Conversations', better: 'higher', noun: null } as const;
const kpi = (over: Partial<KpiView> & Pick<KpiView, 'key' | 'label' | 'value'>): KpiView => ({ ...base, ...over });
const KPIS: KpiView[] = [
  kpi({ key: 'containment', label: 'Resolved by the assistant', noun: 'conversations', value: { state: 'ok', value: 75.7, unit: 'pct', numerator: 312, denominator: 412, previous: 71.2 } }),
  kpi({ key: 'recall_population', group: 'patients', label: 'Patients due for recall', window: 'now', window_label: 'Now', better: null, source: 'Mock Dentrix', value: { state: 'ok', value: 1204, unit: 'count', numerator: null, denominator: null, previous: 900 } }),
  kpi({ key: 'cost_per_booked', group: 'money', label: 'Cost per booked patient', window: 'month', window_label: 'This month', better: 'lower', source: 'Mock ads', value: { state: 'ok', value: 23200, unit: 'cents', numerator: 255000, denominator: 11, previous: 27500, parts: [{ label: 'Spend', value: 255000, unit: 'cents' }, { label: 'Booked', value: 11, unit: 'count' }] } }),
  kpi({ key: 'person_reply', label: 'First reply by a person', how: 'Median business minutes to a person\'s first reply.', value: { state: 'ok', value: 12, unit: 'business_min', numerator: null, denominator: null, previous: null } }),
  kpi({ key: 'open_chair_time', group: 'operations', label: 'Open chair time', window: 'next_5_days', window_label: 'Next 5 open days', better: 'lower', source: 'Mock Dentrix', value: { state: 'unavailable', reason: 'no_connector', detail: 'Connect Dentrix to see this' } }),
  kpi({ key: 'ar_over', group: 'money', label: 'AR over 30 / 60 / 90 days', window: 'latest_report', window_label: 'Latest report', better: 'lower', source: 'AR aging report', value: { state: 'unavailable', reason: 'no_report', detail: 'The AR aging report first runs at 6:00 AM on a weekday' } }),
  kpi({ key: 'visibility', group: 'growth', label: 'Share of AI answers', window: 'now', window_label: 'Now', source: 'Mock visibility', value: { state: 'unavailable', reason: 'failed', detail: "Couldn't count this right now" } }),
];
const CHARTS: KpiReport['charts'] = {
  containment_weekly: [
    { week: '2026-10-12', pct: 70 },
    { week: '2026-10-19', pct: 72 },
    { week: '2026-10-26', pct: 75.7 },
  ],
  treatment_funnel: null,
  ar_aging: null,
  calls_by_outcome: [],
  site_trend: null,
};
const REPORT: KpiReport = { range: { from: '2026-11-04', to: '2026-11-10', days: 7 }, kpis: KPIS, charts: CHARTS, demo: null };

let asked: string[] = [];
let answerKpis: (url: string) => Response;
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  asked = [];
  user = { kind: 'owner' };
  answerKpis = () => json(200, REPORT);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      if (url.startsWith('/api/reports/live/now')) return json(200, NOW);
      if (url.startsWith('/api/reports/kpis')) return answerKpis(url);
      if (url === '/api/survey/settings') return json(200, { settings: { enabled: true, delay_minutes: 60 }, preview: { en: 'a', es: 'b' }, answered_30d: 0 });
      return json(200, LIVE);
    }),
  );
  // reduced motion: the figures render at once instead of counting up
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const picker = () => within(screen.getByRole('group', { name: 'Date range' }));

describe('the KPIs tab', () => {
  it("staff see no KPIs tab, and an admin's KPIs tab asks for its range with presets only", async () => {
    // staff: Live only, no tab bar and no KPI request
    user = { kind: 'staff', staff_id: 7, role: 'staff' };
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    expect(screen.queryByRole('button', { name: 'KPIs' })).toBeNull();
    expect(asked.filter((u) => u.startsWith('/api/reports/kpis'))).toEqual([]);
    cleanup();

    // an admin: choosing the tab asks for 7 days, with the heading, and the picker offers presets only
    user = { kind: 'staff', staff_id: 8, role: 'admin' };
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('Resolved by the assistant');
    expect(asked).toContain('/api/reports/kpis?range=7d');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('How the practice is doing.');
    expect(screen.getByText('Every number links to how it is counted.')).toBeTruthy();
    expect(within(screen.getByText(/^Reports ·/)).getByText('KPIs')).toBeTruthy();
    const buttons = picker().getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['7 days', '30 days', '90 days']);
    expect(picker().getByRole('button', { name: '7 days' }).getAttribute('aria-pressed')).toBe('true');

    // another preset asks for itself
    fireEvent.click(picker().getByRole('button', { name: '30 days' }));
    await waitFor(() => expect(asked).toContain('/api/reports/kpis?range=30d'));

    // back on Live the picker has Today and Custom again, and keeps the 30 days the viewer chose
    fireEvent.click(screen.getByRole('button', { name: 'Live operations' }));
    await screen.findByText('Busiest: Tue 9 am · 38');
    expect(picker().getAllByRole('button').map((b) => b.textContent)).toEqual(['Today', '7 days', '30 days', '90 days', 'Custom']);
    expect(picker().getByRole('button', { name: '30 days' }).getAttribute('aria-pressed')).toBe('true');
    cleanup();

    // from a custom range on Live, the tab asks for 7 days, and Live gets the custom range back
    asked = [];
    user = { kind: 'owner' };
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    const dialog = screen.getByRole('dialog', { name: 'Custom date range' });
    fireEvent.change(within(dialog).getByLabelText('From'), { target: { value: '2026-11-02' } });
    fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '2026-11-09' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(asked).toContain('/api/reports/live?from=2026-11-02&to=2026-11-09'));
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('Resolved by the assistant');
    expect(asked).toContain('/api/reports/kpis?range=7d');
    expect(asked.filter((u) => u.startsWith('/api/reports/kpis') && u.includes('from='))).toEqual([]);
    expect(picker().getByRole('button', { name: '7 days' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Custom' })).toBeNull();
    asked = [];
    fireEvent.click(screen.getByRole('button', { name: 'Live operations' }));
    await waitFor(() => expect(asked).toContain('/api/reports/live?from=2026-11-02&to=2026-11-09'));
  });

  it('an unavailable card says why and links to the screen that fixes it', async () => {
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('Open chair time');

    const card = (label: string): HTMLElement => screen.getByRole('heading', { name: label }).closest('article') as HTMLElement;
    // a missing connector: the server's words, and a link to the practice's integrations
    const chair = card('Open chair time');
    expect(within(chair).getByText('Connect Dentrix to see this')).toBeTruthy();
    expect(within(chair).getByRole('link', { name: 'Open Integrations' }).getAttribute('href')).toBe('/settings/integrations#ig-practice');
    expect(chair.className).toContain('rpt-kpi-card--off');
    // a missing report: a link to the report's page
    const ar = card('AR over 30 / 60 / 90 days');
    expect(within(ar).getByText('The AR aging report first runs at 6:00 AM on a weekday')).toBeTruthy();
    expect(within(ar).getByRole('link', { name: 'Open the report' }).getAttribute('href')).toBe('/workflows/ar_aging');
    // a figure that failed says so, and links nowhere
    const failed = card('Share of AI answers');
    expect(within(failed).getByText("Couldn't count this right now")).toBeTruthy();
    expect(within(failed).queryByRole('link')).toBeNull();
    // no figure is shown for any of the three
    for (const c of [chair, ar, failed]) expect(c.querySelector('.rpt-kpi-card__value')).toBeNull();
  });
});

describe('the KPI panel', () => {
  it('shows each figure in words with its window, delta and counts, and the hero band above the groups', async () => {
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('Resolved by the assistant');
    const card = (label: string): HTMLElement => screen.getByRole('heading', { name: label }).closest('article') as HTMLElement;

    const containment = card('Resolved by the assistant');
    expect(within(containment).getByText('76 %')).toBeTruthy();
    expect(within(containment).getByText('7 days')).toBeTruthy();
    expect(within(containment).getByText('▲ 5 pts').className).toContain('rpt-kpi-delta--success');
    expect(within(containment).getByText('312 of 412 conversations')).toBeTruthy();
    expect(within(containment).getByRole('img', { name: /Resolved by the assistant, by week/ })).toBeTruthy();

    // recall population: a figure for now, with no delta and no line, whatever the server sent as previous
    const recall = card('Patients due for recall');
    expect(within(recall).getByText('1,204')).toBeTruthy();
    expect(within(recall).queryByText(/▲|▼/)).toBeNull();
    expect(within(recall).queryByRole('img')).toBeNull();

    // cost per booked: against last month, lower is better, and its parts in their own units
    const cost = card('Cost per booked patient');
    expect(within(cost).getByText('$232')).toBeTruthy();
    expect(within(cost).getByText('▼ $43').className).toContain('rpt-kpi-delta--success');
    expect(within(cost).getByText('Spend').parentElement!.textContent).toContain('$2,550');
    expect(within(cost).queryByRole('img')).toBeNull();

    // a figure with no earlier period shows a dash, not an arrow
    const reply = card('First reply by a person');
    expect(within(reply).getByText('12 min')).toBeTruthy();
    expect(within(reply).getByTitle('No earlier period to compare').textContent).toBe('—');

    // the three hero figures come first, then the groups: the hero figures sit in no group, so no figure shows twice
    const front = screen.getByRole('heading', { level: 2, name: 'Front desk' });
    for (const label of ['Resolved by the assistant', 'Patients due for recall', 'Cost per booked patient']) {
      const hero = screen.getByRole('heading', { name: label });
      expect(hero.compareDocumentPosition(front) & Node.DOCUMENT_POSITION_FOLLOWING, label).toBeTruthy();
      expect(front.closest('section')!.contains(hero), label).toBe(false);
    }
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Front desk', 'Operations', 'Money', 'Growth']);
  });

  it("the count-up plays on the tab's first load, not on a range change", async () => {
    // Motion allowed, and no animation frame ever runs: a figure that is counting up stays at its start, 0.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('Resolved by the assistant');
    const figure = (): string | null => screen.getByRole('heading', { name: 'Resolved by the assistant' }).closest('article')!.querySelector('.rpt-kpi-card__value')!.textContent;
    expect(figure()).toBe('0 %');

    // a new range replaces every card, and its figures show at once
    fireEvent.click(picker().getByRole('button', { name: '30 days' }));
    await waitFor(() => expect(asked).toContain('/api/reports/kpis?range=30d'));
    await screen.findByText('Resolved by the assistant');
    expect(figure()).toBe('76 %');
    expect(screen.getByRole('heading', { name: 'Patients due for recall' }).closest('article')!.querySelector('.rpt-kpi-card__value')!.textContent).toBe('1,204');
  });

  it("the funnel's subtitle names the range, not the server's day count", async () => {
    // The server counts back from today inclusively, so a 30-day range comes with days: 29
    const funnel: NonNullable<KpiReport['charts']['treatment_funnel']> = {
      days: 29,
      priority: null,
      stages: [
        { key: 'presented', count: 40 },
        { key: 'contacted', count: 30 },
        { key: 'replied', count: 20 },
        { key: 'reason', count: 12 },
        { key: 'scheduled', count: 8 },
        { key: 'completed', count: 5 },
      ],
      reasons: { cost: 4 },
    };
    answerKpis = () => json(200, { ...REPORT, range: { from: '2026-10-12', to: '2026-11-10', days: 30 }, charts: { ...CHARTS, treatment_funnel: funnel } });
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('Resolved by the assistant');
    fireEvent.click(picker().getByRole('button', { name: '30 days' }));
    await waitFor(() => expect(asked).toContain('/api/reports/kpis?range=30d'));
    const frame = (await screen.findByRole('heading', { name: 'Treatment acceptance' })).closest('section') as HTMLElement;
    expect(frame.querySelector('.chart-frame__sub')?.textContent).toBe('Plans presented · Last 30 days');
  });

  it('How we count opens its words, and Escape closes it', async () => {
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('First reply by a person');
    const card = screen.getByRole('heading', { name: 'First reply by a person' }).closest('article') as HTMLElement;
    const button = within(card).getByRole('button', { name: 'How we count' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(within(card).queryByText(/Median business minutes/)).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(within(card).getByText("Median business minutes to a person's first reply.")).toBeTruthy();
    expect(within(card).getByText('Conversations')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(within(card).queryByText(/Median business minutes/)).toBeNull();
  });

  it('a chart that is null or empty shows one muted line, and a refused load reads in words with the code alone in the console', async () => {
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('Resolved by the assistant');
    // the funnel and AR charts are null, the outcomes are empty: a frame with a line each, no axes
    expect(screen.getByText('No treatment plans in this window')).toBeTruthy();
    expect(screen.getByText('No AR report yet')).toBeTruthy();
    expect(screen.getByText('No calls in this range')).toBeTruthy();
    expect(screen.getByText('No website visits to show')).toBeTruthy();
    cleanup();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answerKpis = () => json(400, { error: 'invalid_range' });
    render(<ReportsPage />);
    await screen.findByText('Casey Morgan');
    fireEvent.click(screen.getByRole('button', { name: 'KPIs' }));
    await screen.findByText('That range is not valid.');
    expect(warn.mock.calls.flat()).toEqual(['reports kpis failed', 'invalid_range']);
    warn.mockRestore();
  });
});

describe('the KPI panel, a late answer for an earlier range', () => {
  it('still shows the answer for the range on screen when the earlier range answers last', async () => {
    const lateReport = (days: number, label: string): KpiReport => ({
      range: { from: '2026-11-04', to: '2026-11-10', days },
      kpis: [kpi({ key: 'person_reply', label, window_label: `${days} days`, better: 'lower', value: { state: 'ok', value: 12, unit: 'business_min', numerator: null, denominator: null, previous: null } })],
      charts: { containment_weekly: null, treatment_funnel: null, ar_aging: null, calls_by_outcome: null, site_trend: null },
      demo: null,
    });
    const waiting: Record<string, (r: KpiReport) => void> = {};
    const client = { kpis: (sel: { preset: string }) => new Promise<KpiReport>((resolve) => { waiting[sel.preset] = resolve; }) } as unknown as ReportsClient;
    const { rerender } = render(<KpiPanel client={client} range={{ preset: '90d' }} />);
    rerender(<KpiPanel client={client} range={{ preset: '30d' }} />);
    await waitFor(() => expect(Object.keys(waiting).sort()).toEqual(['30d', '90d']));
    waiting['30d']!(lateReport(30, 'Thirty-day figure'));
    await screen.findByText('Thirty-day figure');
    waiting['90d']!(lateReport(90, 'Ninety-day figure'));
    await new Promise((r) => setTimeout(r, 50));
    // the 90-day answer is for a range no longer on screen: it must not hide the 30-day figures
    expect(screen.queryByText('Ninety-day figure')).toBeNull();
    expect(screen.getByText('Thirty-day figure')).toBeTruthy();
  });
});
