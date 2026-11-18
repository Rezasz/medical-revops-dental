// @vitest-environment jsdom
// /settings below 768px is phone Settings (the profile card, the device's switches, Sign out); from 768px it is the
// desktop page, whose admin sections need the settings request. jsdom has no matchMedia: each case stubs one.
import type { MeResponse } from '@contracts';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../app/session';
import { SettingsPage } from './index';

const ADMIN: MeResponse = { user: { kind: 'staff', staff_id: 7, role: 'admin' }, name: 'Ada Tester', must_change: false };

function stub(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767.98px)' ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(url, 'http://localhost').pathname;
      const body =
        path === '/api/auth/me'
          ? ADMIN
          : path === '/api/settings'
            ? { ignore_numbers: [] }
            : path === '/api/demo/time'
              ? { fictional: true }
              : path === '/api/demo/history'
                ? { history: { state: 'none', seed: null, days: null, from: null, to: null, done_through: null, counts: {}, generated_at: null, error_class: null }, available: { ok: true } }
                : path === '/api/demo/reset'
                  ? { reset: { state: 'none', step: null, history: false, started_at: null, finished_at: null, cleared: null, error_code: null } }
            : path === '/api/gate'
              ? { outreach_paused: false, batch_caps: {}, allowlist: [] }
            : path === '/api/survey/settings'
              ? { settings: { enabled: false, delay_minutes: 240 }, preview: { en: 'en', es: 'es' }, answered_30d: 0 }
              : { enabled: false };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Settings route', () => {
  it('is phone Settings below 768px and the desktop page from it', async () => {
    stub(true);
    const phone = render(
      <SessionProvider>
        <SettingsPage />
      </SessionProvider>,
    );
    await waitFor(() => expect(phone.container.querySelector('.pset')).not.toBeNull());
    expect(screen.queryByLabelText('Open integrations')).toBeNull();
    cleanup();
    stub(false);
    const desk = render(
      <SessionProvider>
        <SettingsPage />
      </SessionProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText('Open integrations')).not.toBeNull());
    expect(desk.container.querySelector('.pset')).toBeNull();
  });

  it('puts demo data at the end of the admin page, above Sign out, and reaches it on the phone too', async () => {
    stub(false);
    const desk = render(
      <SessionProvider>
        <SettingsPage />
      </SessionProvider>,
    );
    await screen.findByRole('button', { name: 'Reset demo' });
    await screen.findByLabelText('Add numbers');
    const order = Array.from(desk.container.querySelector('.stack')!.children).map((el) => el.textContent ?? '');
    const at = (needle: string): number => order.findIndex((t) => t.includes(needle));
    expect(at('Satisfaction survey')).toBeGreaterThanOrEqual(0);
    expect(at('Demo data')).toBe(at('Satisfaction survey') + 1);
    expect(at('Reset the demo')).toBe(at('Demo data') + 1);
    // The demo phone numbers sit beside it: their label, their card, then Sign out
    expect(at('Demo phone numbers')).toBe(at('Reset the demo') + 1);
    expect(at('In demo mode the app texts')).toBe(at('Demo phone numbers') + 1);
    expect(at('Sign out')).toBe(at('In demo mode the app texts') + 1);
    cleanup();

    stub(true);
    const phone = render(
      <SessionProvider>
        <SettingsPage />
      </SessionProvider>,
    );
    await screen.findByRole('button', { name: 'Reset demo' });
    await screen.findByLabelText('Add numbers');
    expect(phone.container.querySelector('.pset')).not.toBeNull();
  });
});
