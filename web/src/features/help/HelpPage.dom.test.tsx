// @vitest-environment jsdom
// The help centre's two pages through their real components, with `fetch` standing in for the server: the recipe and the
// nine cards, the search (which never makes a request), an article opened in place, the two buttons, and the article page's
// "Related" line for admins only.
import type { SessionUser } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_ROUTES, STAFF_ROUTES } from '../../app/routes';
import { ARTICLES } from './articles';
import { HelpArticlePage } from './Article';
import { HelpPage } from './index';

let user: SessionUser = { kind: 'owner' };
vi.mock('../../app/session', async (orig) => ({
  ...(await orig<typeof import('../../app/session')>()),
  useSession: () => ({ me: { user, name: 'Casey Morgan', must_change: false } }),
}));

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let asked: string[] = [];
let answer: (url: string) => Response;
const CONFIG = { simulator_url: 'http://127.0.0.1:4100/sim', support_email: 'help@example.com' };
// One item of FD-81's checklist, invented: the article page links its fix.
const CHECKLIST = {
  steps: [
    {
      id: 'scenarios',
      n: 3,
      title: 'Build scenarios',
      blurb: 'b',
      done: 0,
      total: 1,
      items: [{ id: 'dentrix', label: 'Connect Dentrix', done: false, detail: '', optional: false, badge: null, fix: { path: '/settings/integrations#ig-practice', label: 'Connect' } }],
    },
  ],
  done: 0,
  total: 1,
  next: null,
};

beforeEach(() => {
  asked = [];
  user = { kind: 'owner' };
  answer = (url) => (url === '/api/help/config' ? json(200, CONFIG) : url === '/api/setup/checklist' ? json(200, CHECKLIST) : json(404, { error: 'not_found' }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      return answer(url);
    }),
  );
  vi.stubGlobal('scrollTo', () => {});
  window.history.replaceState(null, '', '/help');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the help page', () => {
  it('draws the recipe and the nine cards, with the article counts', async () => {
    render(<HelpPage />);
    expect(screen.getByText('HELP CENTRE')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('How do I…');
    expect(screen.getByRole('searchbox', { name: 'Search help' })).toBeTruthy();

    const recipe = within(screen.getByRole('region', { name: 'The recipe' }));
    const moves = recipe.getAllByRole('link');
    expect(moves.map((a) => a.textContent)).toEqual([
      expect.stringContaining('How does it start?'),
      expect.stringContaining('Name the situation'),
      expect.stringContaining('Write the steps'),
      expect.stringContaining('Check the limits'),
      expect.stringContaining('Route the exceptions'),
      expect.stringContaining('Test, then go live'),
    ]);
    expect(moves.map((a) => a.getAttribute('href'))).toEqual([
      '/help/write-a-scenario',
      '/help/write-a-scenario',
      '/help/write-a-scenario',
      '/help/guardrails',
      '/help/teams-and-handoffs',
      '/help/test-suites',
    ]);

    // Written here, in the card order: the six middle titles are FD-81's step titles, each card's tag is its step number.
    const cards = [
      ['Start here', 'START', 5],
      ['Connect channels', '01', 4],
      ['Teach your assistant', '02', 4],
      ['Build scenarios', '03', 5],
      ['Route and track', '04', 6],
      ['Reach out', '05', 7],
      ['Prove it', '06', 3],
      ['Run the day', 'DAILY', 6],
      ['Look things up', 'LOOKUP', 2],
    ] as const;
    for (const [title, tag, count] of cards) {
      const card = within(screen.getByRole('region', { name: title }));
      expect(card.getByText(`${count} articles`), title).toBeTruthy();
      expect(card.getByText(tag), title).toBeTruthy();
      expect(card.getAllByRole('button').length, title).toBe(count);
    }
    await waitFor(() => expect(asked).toEqual(['/api/help/config']));
  });

  it('opens an article in place, with a link to it as a page', async () => {
    render(<HelpPage />);
    const row = screen.getByRole('button', { name: 'Connect Dentrix and the other practice systems' });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/Scenarios can look up and change things in your practice systems/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open as a page' }).getAttribute('href')).toBe('/help/connect-dentrix');
    // An admin's link to an admin page is a link.
    expect(screen.getByRole('link', { name: 'Settings → Integrations' }).getAttribute('href')).toBe('/settings/integrations#ig-practice');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Open as a page' })).toBeNull();
  });

  it('reads the reader\'s own route list at render: staff see an admin page as text with (admins)', () => {
    user = { kind: 'staff', staff_id: 4, role: 'staff' };
    render(<HelpPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect Dentrix and the other practice systems' }));
    expect(screen.queryByRole('link', { name: 'Settings → Integrations' })).toBeNull();
    expect(screen.getByText(/Settings → Integrations \(admins\)/)).toBeTruthy();
    // The article's own page is open to staff.
    expect(screen.getByRole('link', { name: 'Open as a page' }).getAttribute('href')).toBe('/help/connect-dentrix');
  });

  it('searches in the browser: results with the hit marked, no hit says so, and no request carries the query', async () => {
    render(<HelpPage />);
    const box = screen.getByRole('searchbox', { name: 'Search help' }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'dentrix' } });
    const results = screen.getByRole('list', { name: 'Search results' });
    const titles = within(results).getAllByRole('button').map((b) => b.textContent);
    expect(titles[0]).toContain('Connect Dentrix and the other practice systems');
    expect(results.querySelector('mark')?.textContent?.toLowerCase()).toBe('dentrix');
    // The groups give way to the results.
    expect(screen.queryByRole('region', { name: 'Connect channels' })).toBeNull();

    fireEvent.change(box, { target: { value: 'zzzqqq' } });
    expect(screen.getByText("No article mentions 'zzzqqq'. Try fewer words.")).toBeTruthy();
    expect(box.value).toBe('zzzqqq');

    fireEvent.change(box, { target: { value: '' } });
    expect(screen.getByRole('region', { name: 'Connect channels' })).toBeTruthy();
    await waitFor(() => expect(asked).toEqual(['/api/help/config']));
    expect(asked.join(' ')).not.toMatch(/dentrix|zzzqqq/i);
  });

  it('Contact support is a mailto with a subject and no body; Chat as a patient opens the simulator in a new tab', async () => {
    render(<HelpPage />);
    const mail = await screen.findByRole('link', { name: 'Contact support' });
    expect(mail.getAttribute('href')).toBe('mailto:help@example.com?subject=Medical%20RevOps%20help');
    const chat = screen.getByRole('link', { name: 'Chat as a patient' });
    expect(chat.getAttribute('href')).toBe('http://127.0.0.1:4100/sim');
    expect(chat.getAttribute('target')).toBe('_blank');
    expect(chat.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('with nothing set, both buttons are disabled and say why', async () => {
    answer = () => json(200, { simulator_url: null, support_email: null });
    render(<HelpPage />);
    await screen.findByText("Support isn't set up for this install.");
    expect(screen.getByText("The patient simulator isn't reachable from here — see the README.")).toBeTruthy();
    for (const name of ['Contact support', 'Chat as a patient']) {
      expect(screen.queryByRole('link', { name }), name).toBeNull();
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled, name).toBe(true);
    }
  });
});

describe('the article page', () => {
  it('shows the group, the title, the body and, for an admin, the setup item it relates to', async () => {
    render(<HelpArticlePage slug="connect-dentrix" />);
    expect(screen.getByText('BUILD SCENARIOS')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Connect Dentrix and the other practice systems');
    expect(screen.getByText(/Scenarios can look up and change things in your practice systems/)).toBeTruthy();
    // The first of the article's items, linked through its fix with the item's own label.
    const related = await screen.findByRole('link', { name: 'Connect Dentrix' });
    expect(related.getAttribute('href')).toBe('/settings/integrations#ig-practice');
    expect(screen.getByText(/Related/)).toBeTruthy();
    expect(asked).toEqual(['/api/setup/checklist']);
  });

  it('staff get no Related line and no checklist request', async () => {
    user = { kind: 'staff', staff_id: 4, role: 'staff' };
    render(<HelpArticlePage slug="connect-dentrix" />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Connect Dentrix and the other practice systems');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/Related/)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('a failed checklist read hides the line, and an article with no item has none', async () => {
    answer = () => json(500, { error: 'boom' });
    render(<HelpArticlePage slug="connect-dentrix" />);
    await waitFor(() => expect(asked).toEqual(['/api/setup/checklist']));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/Related/)).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    cleanup();
    asked = [];
    answer = (url) => (url === '/api/setup/checklist' ? json(200, CHECKLIST) : json(404, {}));
    render(<HelpArticlePage slug="auto-draft-human" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/Related/)).toBeNull();
    expect(ARTICLES.find((a) => a.slug === 'auto-draft-human')?.items).toEqual([]);
  });

  it('an unknown slug says so and links back to the help page', () => {
    render(<HelpArticlePage slug="no-such-article" />);
    expect(screen.getByText("That article isn't here")).toBeTruthy();
    expect(screen.getByRole('link', { name: /Help/ }).getAttribute('href')).toBe('/help');
  });
});

describe('the help routes', () => {
  it('both lists end with /help and /help/:slug, the second with a back arrow to /help', () => {
    for (const [role, list] of [['admin', ADMIN_ROUTES], ['staff', STAFF_ROUTES]] as const) {
      const last = list.slice(-2);
      expect(last.map((r) => r.pattern), role).toEqual(['/help', '/help/:slug']);
      expect(last.map((r) => r.title), role).toEqual(['Help', 'Help']);
      expect(last[0]?.back, role).toBeUndefined();
      expect(last[1]?.back, role).toBe('/help');
    }
  });
});
