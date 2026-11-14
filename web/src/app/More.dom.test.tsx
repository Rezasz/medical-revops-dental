// @vitest-environment jsdom
// The More page (phone only): "Needs a decision" from two exception counts, then the nav's sections without the bar's
// items and the desk-only pages, then Sign out. The session and the counts come from a stubbed fetch that answers with
// the API's shapes.
import type { MeResponse } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MorePage } from './More';
import { SessionProvider } from './session';

const ADMIN: MeResponse = { user: { kind: 'staff', staff_id: 7, role: 'admin' }, name: 'Test Admin', must_change: false };
const STAFF: MeResponse = { user: { kind: 'staff', staff_id: 8, role: 'staff' }, name: 'Test Staff', must_change: false };

function stubMedia(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767.98px)' ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

interface Counts {
  review_reply_approval: number | 'fail';
  content_approval: number | 'fail';
}

/** Answers /me, the two exception counts, and logout; every call is kept for the assertions. */
function stubApi(me: MeResponse, counts: Counts): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://localhost');
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}`);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (u.pathname === '/api/auth/me') return json(me);
      if (u.pathname === '/api/auth/logout') return json({ ok: true });
      if (u.pathname === '/api/exceptions') {
        const v = counts[u.searchParams.get('check') as keyof Counts];
        return v === 'fail' ? json({ error: 'server_error' }, 500) : json({ items: [], total: v, next: null });
      }
      return json({ error: 'not_found' }, 404);
    }),
  );
  return calls;
}

function mount(): void {
  render(
    <SessionProvider>
      <MorePage />
    </SessionProvider>,
  );
}

const hrefs = (): string[] => [...document.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('the More page', () => {
  it('lists the nav sections with the sidebar\'s labels, without the bar\'s items or the desk-only pages, Settings last', async () => {
    stubMedia(true);
    stubApi(ADMIN, { review_reply_approval: 0, content_approval: 0 });
    window.history.replaceState(null, '', '/more');
    mount();
    await screen.findByText('Patients');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Workspace', 'Growth', 'AI assistant', 'Practice']);
    const all = hrefs();
    for (const gone of ['/today', '/inbox', '/calls', '/assistant', '/settings/inbox', '/settings/integrations']) expect(all, gone).not.toContain(gone);
    for (const shown of ['/patients', '/workflows', '/website', '/assistant/scenarios', '/staff', '/audit']) expect(all, shown).toContain(shown);
    expect(all.slice(-2)).toEqual(['/settings', '/help']);
    expect(screen.getByText('Scenarios, website editing, ads and setup live on the desktop dashboard.')).not.toBeNull();
  });

  it('shows Needs a decision for kinds with open items, linking to their surfaces', async () => {
    stubMedia(true);
    const calls = stubApi(ADMIN, { review_reply_approval: 3, content_approval: 0 });
    window.history.replaceState(null, '', '/more');
    mount();
    const reviews = await screen.findByRole('link', { name: /Reviews/ });
    expect(reviews.getAttribute('href')).toBe('/reputation?filter=needs_reply');
    expect(reviews.textContent).toContain('3');
    expect(screen.getByRole('heading', { level: 2, name: 'Needs a decision' })).not.toBeNull();
    // Zero hides the row; two calls, one per kind, on mount.
    expect(screen.queryByRole('link', { name: /Approve content/ })).toBeNull();
    expect(calls.filter((c) => c.startsWith('GET /api/exceptions'))).toEqual([
      'GET /api/exceptions?check=review_reply_approval&state=open',
      'GET /api/exceptions?check=content_approval&state=open',
    ]);
  });

  it('shows Approve content on its own count, and hides the section when both are zero', async () => {
    stubMedia(true);
    stubApi(STAFF, { review_reply_approval: 0, content_approval: 12 });
    window.history.replaceState(null, '', '/more');
    mount();
    const content = await screen.findByRole('link', { name: /Approve content/ });
    expect(content.getAttribute('href')).toBe('/content?status=in_review');
    expect(content.textContent).toContain('12');
    cleanup();

    const calls = stubApi(STAFF, { review_reply_approval: 0, content_approval: 0 });
    mount();
    await screen.findByText('Patients');
    await waitFor(() => expect(calls.filter((c) => c.startsWith('GET /api/exceptions'))).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('heading', { name: 'Needs a decision' })).toBeNull();
  });

  it('hides a row whose count failed, and never shows an error for it', async () => {
    stubMedia(true);
    stubApi(ADMIN, { review_reply_approval: 'fail', content_approval: 5 });
    window.history.replaceState(null, '', '/more');
    mount();
    await screen.findByRole('link', { name: /Approve content/ });
    expect(screen.queryByRole('link', { name: /Reviews/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/error|failed|could not/i);
  });

  it('signs out', async () => {
    stubMedia(true);
    const calls = stubApi(ADMIN, { review_reply_approval: 0, content_approval: 0 });
    window.history.replaceState(null, '', '/more');
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(calls).toContain('POST /api/auth/logout'));
  });

  it('from 768px it replaces the URL with /today', async () => {
    stubMedia(false);
    stubApi(ADMIN, { review_reply_approval: 0, content_approval: 0 });
    window.history.replaceState(null, '', '/more');
    mount();
    await waitFor(() => expect(window.location.pathname).toBe('/today'));
  });
});
