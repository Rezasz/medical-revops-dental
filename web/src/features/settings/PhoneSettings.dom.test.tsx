// @vitest-environment jsdom
// Phone Settings: the profile card, the dark-mode switch and its System choice, the push row, the install row by state,
// the admin's desktop row and Sign out. The install module is replaced by a controllable one (it needs a browser's
// beforeinstallprompt); the session and the logout come from a stubbed fetch.
import type { MeResponse } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../app/session';
import { PhoneSettings } from './PhoneSettings';

const inst = vi.hoisted(() => ({
  state: 'available' as 'installed' | 'available' | 'ios' | 'unsupported',
  prompt: vi.fn(async () => 'accepted' as const),
}));
vi.mock('../../lib/install', () => ({
  installState: () => inst.state,
  promptInstall: () => inst.prompt(),
  subscribeInstall: () => () => {},
}));

const ADMIN: MeResponse = { user: { kind: 'staff', staff_id: 7, role: 'admin' }, name: 'Ada Tester', must_change: false };
const STAFF: MeResponse = { user: { kind: 'staff', staff_id: 8, role: 'staff' }, name: 'Sam Tester', must_change: false };

function stubMedia(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function stubApi(me: MeResponse): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://localhost');
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
      const body = u.pathname === '/api/auth/me' ? me : { ok: true };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

function mount(me: MeResponse): string[] {
  const calls = stubApi(me);
  render(
    <SessionProvider>
      <PhoneSettings />
    </SessionProvider>,
  );
  return calls;
}

beforeEach(() => {
  inst.state = 'available';
  inst.prompt.mockClear();
  stubMedia();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('phone Settings', () => {
  it('opens with a profile card: initials, name, role and the practice', async () => {
    mount(ADMIN);
    expect(await screen.findByText('Ada Tester')).not.toBeNull();
    expect(screen.getByText('AT')).not.toBeNull();
    expect(screen.getByText('Admin')).not.toBeNull();
    expect(screen.getByText('Atlantic Dental')).not.toBeNull();
  });

  it('dark mode turns on to dark and off to light, and "Match this device" clears the stored choice', async () => {
    mount(STAFF);
    const dark = (await screen.findByRole('switch', { name: 'Dark mode' })) as HTMLInputElement;
    const system = screen.getByRole('switch', { name: 'Match this device' }) as HTMLInputElement;
    expect(dark.checked).toBe(false);
    expect(system.checked).toBe(true);
    fireEvent.click(dark);
    expect(window.localStorage.getItem('revops.theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(dark.checked).toBe(true);
    expect(system.checked).toBe(false);
    fireEvent.click(dark);
    expect(window.localStorage.getItem('revops.theme')).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.click(system);
    expect(window.localStorage.getItem('revops.theme')).toBeNull();
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(system.checked).toBe(true);
  });

  it('keeps the notifications row the Settings page has', async () => {
    mount(STAFF);
    expect(await screen.findByText('Notifications on this device')).not.toBeNull();
  });

  it('shows the install row by state: a button, the iOS steps, Installed, or nothing', async () => {
    mount(STAFF);
    fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
    expect(inst.prompt).toHaveBeenCalledTimes(1);
    cleanup();

    inst.state = 'ios';
    mount(STAFF);
    expect(await screen.findByText('Share → Add to Home Screen')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    cleanup();

    inst.state = 'installed';
    mount(STAFF);
    expect(await screen.findByText('Installed')).not.toBeNull();
    cleanup();

    inst.state = 'unsupported';
    mount(STAFF);
    await screen.findByText('Sam Tester');
    expect(screen.queryByText('Install the app')).toBeNull();
    expect(screen.queryByText('Installed')).toBeNull();
  });

  it('tells an admin that practice settings live on the desktop, and tells staff nothing of it', async () => {
    mount(ADMIN);
    expect(await screen.findByText('Practice settings live on the desktop')).not.toBeNull();
    cleanup();
    mount(STAFF);
    await screen.findByText('Sam Tester');
    expect(screen.queryByText('Practice settings live on the desktop')).toBeNull();
  });

  it('puts the demo data card after the install row for an admin on fictional data, and asks staff for nothing', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = new URL(url, 'http://localhost').pathname;
        calls.push(`${init?.method ?? 'GET'} ${path}`);
        const body =
          path === '/api/auth/me'
            ? ADMIN
            : path === '/api/demo/time'
              ? { fictional: true }
              : path === '/api/gate'
                ? { outreach_paused: false, batch_caps: {}, allowlist: [] }
              : path === '/api/demo/history'
                ? { history: { state: 'none', seed: null, days: null, from: null, to: null, done_through: null, counts: {}, generated_at: null, error_class: null }, available: { ok: true } }
                : path === '/api/demo/reset'
                  ? { reset: { state: 'none', step: null, history: false, started_at: null, finished_at: null, cleared: null, error_code: null } }
                  : { ok: true };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    render(
      <SessionProvider>
        <PhoneSettings />
      </SessionProvider>,
    );
    await screen.findByRole('button', { name: 'Reset demo' });
    await screen.findByLabelText('Add numbers');
    const page = screen.getByText('Install the app').closest('.pset') as HTMLElement;
    const order = Array.from(page.children).map((el) => el.textContent ?? '');
    const at = (needle: string): number => order.findIndex((t) => t.includes(needle));
    expect(at('Install the app')).toBeGreaterThanOrEqual(0);
    expect(at('Demo data')).toBe(at('Install the app') + 1);
    expect(at('Reset the demo')).toBe(at('Demo data') + 1);
    // The demo phone numbers follow the demo data card
    expect(at('Demo phone numbers')).toBe(at('Reset the demo') + 1);
    expect(at('In demo mode the app texts')).toBe(at('Demo phone numbers') + 1);
    cleanup();

    calls.length = 0;
    const staff = mount(STAFF);
    await screen.findByText('Sam Tester');
    await waitFor(() => expect(staff).toContain('GET /api/auth/me'));
    expect(staff.filter((c) => c.includes('/api/demo/') || c.includes('/api/gate'))).toEqual([]);
    expect(screen.queryByText('Demo data')).toBeNull();
    expect(screen.queryByText('Demo phone numbers')).toBeNull();
  });

  it('signs out', async () => {
    const calls = mount(STAFF);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(calls).toContain('POST /api/auth/logout'));
  });
});
