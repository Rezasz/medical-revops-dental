// @vitest-environment jsdom
// The survey card through its real client, with `fetch` standing in for the server: what it loads, what Save sends, a
// refused read, and where the Settings page puts it (admins only, under "Patients", after the WhatsApp cards).
import type { SessionUser } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './index';
import { SurveyCard } from './SurveyCard';

let user: SessionUser = { kind: 'owner' };
vi.mock('../../app/session', async (orig) => ({
  ...(await orig<typeof import('../../app/session')>()),
  useSession: () => ({ me: { user, name: 'Casey Morgan', must_change: false }, signOut: async () => {} }),
}));
// The page's other cards have their own requests; here they are markers, so the order is what is read.
vi.mock('./MyWhatsApp', () => ({ MyWhatsApp: () => <div data-testid="whatsapp">WhatsApp card</div> }));
vi.mock('./Notifications', () => ({ NotificationsRow: () => <div>Notifications card</div> }));

const SURVEY = {
  settings: { enabled: true, delay_minutes: 240 },
  preview: { en: 'How was your visit? Reply 1 to 5.', es: 'Como fue su visita? Responda de 1 a 5.' },
  answered_30d: 38,
};
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Sent {
  url: string;
  method: string;
  body: unknown;
}
let sent: Sent[] = [];
let answer: (req: Sent) => Response;

beforeEach(() => {
  // Below 768px /settings is phone Settings (FD-85); this file reads the desktop page, so no width query matches.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  sent = [];
  user = { kind: 'owner' };
  answer = (req) => {
    if (req.url === '/api/survey/settings') return req.method === 'PUT' ? json(200, { settings: req.body }) : json(200, SURVEY);
    if (req.url === '/api/settings') return json(200, { ignore_numbers: [] });
    return json(404, { error: 'not_found' });
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const req: Sent = { url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      sent.push(req);
      return answer(req);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the survey card', () => {
  it('loads its own settings, shows the count and the two texts, and Save sends the switch and the delay', async () => {
    render(<SurveyCard />);
    await screen.findByText('On · 38 answers in the last 30 days');
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /api/survey/settings']);
    expect(screen.getByText(SURVEY.preview.en)).toBeTruthy();
    expect(screen.getByText(SURVEY.preview.es)).toBeTruthy();
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('240');
    expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole('switch'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1440' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(sent.at(-1)).toEqual({ url: '/api/survey/settings', method: 'PUT', body: { enabled: false, delay_minutes: 1440 } });
    // the line under the title follows the saved state
    expect(screen.getByText('Off · 38 answers in the last 30 days')).toBeTruthy();
  });

  it('a refused read shows its error and no form', async () => {
    answer = () => json(500, { error: 'server_error', message: 'The survey could not be read.' });
    render(<SurveyCard />);
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('the Settings page', () => {
  it('shows an admin the card under Patients, after the WhatsApp card; staff never read the survey', async () => {
    render(<SettingsPage />);
    await screen.findByText('On · 38 answers in the last 30 days');
    const page = screen.getByTestId('whatsapp').parentElement as HTMLElement;
    const order = Array.from(page.children).map((el) => el.textContent ?? '');
    const at = (needle: string) => order.findIndex((t) => t.includes(needle));
    expect(at('WhatsApp card')).toBeLessThan(at('Never answer'));
    expect(at('Never answer')).toBeLessThan(at('Patients'));
    expect(at('Patients')).toBe(at('Satisfaction survey') - 1);
    expect(within(page).getAllByText('Patients')).toHaveLength(1);

    cleanup();
    sent = [];
    user = { kind: 'staff', staff_id: 3, role: 'staff' };
    render(<SettingsPage />);
    await screen.findByText('Notifications card');
    expect(sent.filter((r) => r.url.startsWith('/api/survey'))).toEqual([]);
  });
});
