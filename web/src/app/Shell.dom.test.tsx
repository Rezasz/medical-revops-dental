// @vitest-environment jsdom
// What the Shell mounts for the phone: the bottom bar once, the offline banner under the top bar, the desk-only wrap by
// the route's treatment, and the `shell--bar` class. jsdom has no matchMedia, so each case stubs one that answers for the
// phone query only; the session comes from a stubbed fetch.
import type { MeResponse } from '@contracts';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PHONE_TREATMENT } from './phone';
import { ADMIN_ROUTES } from './routes';
import { SessionProvider } from './session';
import { Shell } from './Shell';

const STAFF: MeResponse = { user: { kind: 'staff', staff_id: 8, role: 'staff' }, name: 'Sam Tester', must_change: false };
const USER = { name: 'Sam Tester', roleLabel: 'Staff', role: 'staff' as const };
const route = (pattern: string) => ADMIN_ROUTES.find((r) => r.pattern === pattern) ?? null;

function stub(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767.98px)' ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(STAFF), { status: 200, headers: { 'content-type': 'application/json' } })),
  );
}

function mount(pattern: string, path: string) {
  window.history.replaceState(null, '', path);
  const r = route(pattern);
  return render(
    <SessionProvider>
      <Shell title="Page" back={r?.back} route={r} user={USER} badges={{ inbox: 0 }}>
        <p>the page body</p>
      </Shell>
    </SessionProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('the Shell on a phone', () => {
  it('mounts the bottom bar once, and the page pads for it', () => {
    stub(true);
    const { container } = mount('/today', '/today');
    expect(container.querySelectorAll('.bottom-bar')).toHaveLength(1);
    expect(container.querySelector('.shell')?.classList.contains('shell--bar')).toBe(true);
    // The sidebar's nav is in the page (the CSS hides it), so two navs share the name: the bar is the last one.
    expect(screen.getAllByRole('navigation', { name: 'Main', hidden: true }).at(-1)?.className).toBe('bottom-bar');
  });

  it('has no bar and no padding for it on a page with a back arrow or its own back bar', () => {
    stub(true);
    const detail = mount('/patients/:id', '/patients/4');
    expect(detail.container.querySelector('.bottom-bar')).toBeNull();
    expect(detail.container.querySelector('.shell--bar')).toBeNull();
    cleanup();
    const thread = mount('/inbox/:id', '/inbox/9');
    expect(thread.container.querySelector('.bottom-bar')).toBeNull();
    expect(thread.container.querySelector('.shell--bar')).toBeNull();
  });

  it('has no bar from 768px', () => {
    stub(false);
    const { container } = mount('/today', '/today');
    expect(container.querySelector('.bottom-bar')).toBeNull();
    expect(container.querySelector('.shell--bar')).toBeNull();
  });

  it('replaces a desk-only page with its note, and shows a full or review page as it is', () => {
    stub(true);
    const deskOnly = Object.keys(PHONE_TREATMENT).filter((p) => PHONE_TREATMENT[p] === 'desk_only' && route(p));
    expect(deskOnly.length).toBeGreaterThan(0);
    for (const pattern of deskOnly) {
      const { container } = mount(pattern, pattern.replace(':key', 'x'));
      expect(screen.queryByText('the page body'), pattern).toBeNull();
      expect(container.querySelector('main [role="note"]')?.textContent, pattern).toMatch(/^Edit .+ on a computer\.$/);
      cleanup();
    }
    for (const pattern of ['/today', '/staff']) {
      mount(pattern, pattern);
      expect(screen.getByText('the page body'), pattern).not.toBeNull();
      cleanup();
    }
  });

  it('shows a desk-only page as it is from 768px', () => {
    stub(false);
    mount('/settings/inbox', '/settings/inbox');
    expect(screen.getByText('the page body')).not.toBeNull();
  });

  it('shows the offline banner under the top bar while the browser is offline, and drops it on reconnect', () => {
    stub(true);
    const { container } = mount('/today', '/today');
    expect(container.querySelector('.offline-banner')).toBeNull();
    // jsdom's navigator.onLine never changes by itself: the event is the signal, the property is what it is read from.
    const online = vi.spyOn(navigator, 'onLine', 'get');
    online.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(container.querySelectorAll('.offline-banner')).toHaveLength(1);
    const kids = [...(container.querySelector('.shell')?.children ?? [])];
    expect(kids.findIndex((k) => k.classList.contains('offline-banner'))).toBe(kids.findIndex((k) => k.classList.contains('topbar')) + 1);
    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(container.querySelector('.offline-banner')).toBeNull();
  });
});
