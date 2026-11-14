// @vitest-environment jsdom
// What the Shell mounts for the phone: the bottom bar once, the offline banner under the top bar, the desk-only wrap by
// the route's treatment, and the `shell--bar` class. jsdom has no matchMedia, so each case stubs one that answers for the
// phone query only; the session comes from a stubbed fetch.
import type { MeResponse } from '@contracts';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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

/**
 * A window whose width the case can change: matchMedia answers from `width` each time it is asked and tells every
 * listener of a query whose answer changed, as a browser does on a resize.
 */
function stubWindow(initial: number) {
  const answers: Record<string, (w: number) => boolean> = {
    '(max-width: 767.98px)': (w) => w < 768,
    '(min-width: 1024px)': (w) => w >= 1024,
  };
  const listeners = new Map<string, Set<(e: { matches: boolean }) => void>>();
  let width = initial;
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return answers[query]?.(width) ?? false;
    },
    media: query,
    addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => {
      if (!listeners.has(query)) listeners.set(query, new Set());
      listeners.get(query)?.add(fn);
    },
    removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.get(query)?.delete(fn),
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(STAFF), { status: 200, headers: { 'content-type': 'application/json' } })),
  );
  return {
    resize(next: number) {
      width = next;
      act(() => {
        for (const [query, set] of listeners) for (const fn of [...set]) fn({ matches: answers[query]?.(width) ?? false });
      });
    },
  };
}

const inertOf = (container: HTMLElement) => ({
  header: container.querySelector('header')?.hasAttribute('inert'),
  main: container.querySelector('main')?.hasAttribute('inert'),
});

describe('the drawer', () => {
  it('the menu button opens the drawer, the page behind it goes inert, and Escape closes it with focus back on the button', () => {
    stubWindow(834);
    const { container } = mount('/today', '/today');
    const menu = screen.getByRole('button', { name: 'Open menu' });
    expect(container.querySelector('#sidebar')?.classList.contains('sidebar--open')).toBe(false);
    expect(inertOf(container)).toEqual({ header: false, main: false });

    fireEvent.click(menu);
    expect(container.querySelector('#sidebar')?.classList.contains('sidebar--open')).toBe(true);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    expect(inertOf(container)).toEqual({ header: true, main: true });

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('#sidebar')?.classList.contains('sidebar--open')).toBe(false);
    expect(inertOf(container)).toEqual({ header: false, main: false });
    expect(document.activeElement).toBe(menu);
  });

  it('the drawer closes when the window narrows below 768px, and widening again leaves it closed', () => {
    const win = stubWindow(834);
    const { container } = mount('/today', '/today');
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(inertOf(container)).toEqual({ header: true, main: true });

    // Below 768px the bar replaces the drawer: nothing behind it may stay inert, or the page is dead with no way to close it.
    win.resize(600);
    expect(container.querySelector('.bottom-bar')).not.toBeNull();
    expect(inertOf(container)).toEqual({ header: false, main: false });
    expect(container.querySelector('#sidebar')?.classList.contains('sidebar--open')).toBe(false);

    win.resize(834);
    expect(container.querySelector('.bottom-bar')).toBeNull();
    expect(inertOf(container)).toEqual({ header: false, main: false });
    expect(container.querySelector('#sidebar')?.classList.contains('sidebar--open')).toBe(false);
  });
});
