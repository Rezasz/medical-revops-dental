// @vitest-environment jsdom
// The campaign tabs' header buttons and phone cards draw an admin's controls from `useAdmin`, which reads the session
// (`GET /api/auth/me` through `SessionProvider`, then `navRoleOf`). Each view below takes its store as a prop, with a fake
// client, so the only network is the session's own. FD-72's review, m2.
import type { AdCampaignRow, AdsOverview, ChatTrigger, MeResponse, WorkflowSummary } from '@contracts';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, useSession } from '../../app/session';
import { RECALL_SUMMARY } from '../workflows/fixtures';
import { createChatStore, createSmsStore, type ChatStore, type SmsStore } from './api-m5a';
import { AdsCompactCard } from './ads/AdsCompact';
import { AdsActions, AdsTab } from './ads/AdsTab';
import { createAdsStore, type AdsStore } from './ads/api';
import { ChatCompact } from './chat/ChatCompact';
import { ChatActions, LiveChatTab } from './chat/LiveChatTab';
import { SmsCompact } from './sms/SmsCompact';
import { SmsActions } from './sms/SmsTab';

// Invented people. `navRoleOf` makes a staff member with the role `admin` an admin, and one with the role `staff` staff.
const ME: Record<'staff' | 'admin', MeResponse> = {
  staff: { user: { kind: 'staff', staff_id: 7, role: 'staff' }, name: 'Sam Rivera', must_change: false },
  admin: { user: { kind: 'staff', staff_id: 8, role: 'admin' }, name: 'Jordan Casey', must_change: false },
};

const workflows: WorkflowSummary[] = [RECALL_SUMMARY, { ...RECALL_SUMMARY, key: 'reactivation', name: 'Reactivation', status: 'off' }];
const trig = (id: number, name: string, enabled: boolean): ChatTrigger => ({
  id,
  name,
  page: null,
  message: 'Hello',
  delay_seconds: 5,
  hours: 'any',
  enabled,
  started_month: 0,
  booked_month: 0,
});
const triggers = [trig(1, 'Welcome chat', true), trig(2, 'Emergency chat', false)];

const smsStore = (): SmsStore => createSmsStore({ read: async () => ({ workflows, outreach_paused: false }) });
const chatStore = (): ChatStore =>
  createChatStore({
    read: async () => ({ triggers, pages: [], theme: null }),
    create: () => Promise.reject(new Error('unused')),
    update: () => Promise.reject(new Error('unused')),
    setEnabled: () => Promise.reject(new Error('unused')),
    remove: () => Promise.reject(new Error('unused')),
  });

/** Shows once the session has answered, so a view that draws nothing for staff is not judged before `me` is known. */
function SessionLoaded() {
  const { loading } = useSession();
  return loading ? null : <p>session loaded</p>;
}

let fetched: string[] = [];
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  fetched = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const stubSession = (role: 'staff' | 'admin'): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetched.push(url);
      if (url === '/api/auth/me') return json(200, ME[role]);
      // The SMS cards' sample message asks for the practice's name and falls back to "the practice" when it is refused.
      return json(404, { error: 'not_found' });
    }),
  );
};

/**
 * Every URL a case fetched is one of `allowed`, each a literal written beside the view that asks for it, and the session's
 * own read is among them, so the check is never empty. A read whose query carries the run's own clock (the demo note's
 * range) is allowed by its path prefix instead, and the case pins how many times it was read. A stray fetch would
 * otherwise be answered 404 and go unseen.
 */
function expectFetchedOnly(allowed: string[], allowedPrefixes: string[] = []): void {
  expect(allowed).toContain('/api/auth/me');
  expect(fetched).toContain('/api/auth/me');
  expect(fetched.filter((url) => !allowed.includes(url) && !allowedPrefixes.some((p) => url.startsWith(p)))).toEqual([]);
}

interface Probe {
  name: string;
  view: ReactElement;
  store: SmsStore | ChatStore;
  /** text every role sees in the view, or null for a view that draws nothing for staff */
  everyone: string | null;
  /** what an admin has in it: the control's role and accessible name, each as the view draws it */
  controls: { role: 'button' | 'switch'; name: string }[];
}

const views = (): Probe[] => {
  const sms = smsStore();
  const chat = chatStore();
  return [
    { name: 'SmsActions', view: <SmsActions store={sms} />, store: sms, everyone: null, controls: [{ role: 'button', name: 'Create campaign' }] },
    {
      name: 'SmsCompact',
      view: <SmsCompact store={sms} />,
      store: sms,
      everyone: 'Reactivation',
      controls: [
        { role: 'switch', name: 'Recall is on' },
        { role: 'switch', name: 'Reactivation is off' },
      ],
    },
    { name: 'ChatActions', view: <ChatActions store={chat} />, store: chat, everyone: null, controls: [{ role: 'button', name: 'New chat trigger' }] },
    {
      name: 'ChatCompact',
      view: <ChatCompact store={chat} />,
      store: chat,
      everyone: 'Emergency chat',
      controls: [
        { role: 'switch', name: 'Welcome chat is on' },
        { role: 'switch', name: 'Emergency chat is off' },
      ],
    },
  ];
};

/** Renders one view in a session for `role`, and returns once the session has loaded and the store's data shows. */
async function show(role: 'staff' | 'admin', probe: Probe): Promise<void> {
  stubSession(role);
  render(
    <SessionProvider>
      <SessionLoaded />
      {probe.view}
    </SessionProvider>,
  );
  expect(await screen.findByText('session loaded')).not.toBeNull();
  await waitFor(() => expect(probe.store.get().data).not.toBeNull());
  if (probe.everyone !== null) expect(await screen.findByText(probe.everyone)).not.toBeNull();
}

/**
 * Runs `check` on every view and asserts the failures once, at the end, so a view that fails does not hide the next:
 * a defect that breaks two views names both. FD-141's review, m1. A failure is shown as its view and its first line.
 */
async function eachView(role: 'staff' | 'admin', check: (probe: Probe) => Promise<void>): Promise<void> {
  const failures: string[] = [];
  for (const probe of views()) {
    try {
      await show(role, probe);
      await check(probe);
    } catch (err) {
      failures.push(`${probe.name}: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`);
    } finally {
      cleanup();
    }
  }
  expect(failures).toEqual([]);
}

describe('the campaign tabs for staff and for an admin', () => {
  it("staff see no admin control in the campaign tabs' actions and compact views", async () => {
    await eachView('staff', async (probe) => {
      // A switch, a create button, or anything else to press: none, in whichever form the view would draw it.
      const controls = [...screen.queryAllByRole('switch'), ...screen.queryAllByRole('button'), ...screen.queryAllByRole('checkbox')];
      expect(controls.map((c) => c.getAttribute('aria-label') ?? c.textContent), probe.name).toEqual([]);
    });
    expectFetchedOnly([
      '/api/auth/me', // SessionProvider (session.tsx:41), for every view: useAdmin reads the session
      '/api/practice/profile', // SmsCompact's useSwitching (SmsCompact.tsx:11), through usePracticeName: the cards' sample message
    ]);
  });

  it('an admin sees them', async () => {
    await eachView('admin', async (probe) => {
      for (const c of probe.controls) {
        expect(await screen.findByRole(c.role, { name: c.name }), `${probe.name}: ${c.name}`).not.toBeNull();
      }
      // The switches are the whole of a compact view's controls: one for each campaign or trigger, and no more.
      expect(screen.queryAllByRole('switch'), probe.name).toHaveLength(probe.controls.filter((c) => c.role === 'switch').length);
    });
    expectFetchedOnly([
      '/api/auth/me', // SessionProvider (session.tsx:41), for every view: useAdmin reads the session
      '/api/practice/profile', // SmsCompact's useSwitching (SmsCompact.tsx:11), through usePracticeName: the cards' sample message
    ]);
  });

  it("staff see no Edit or Delete on the live chat tab's trigger cards, and an admin does", async () => {
    // The cards' buttons are drawn by `LiveChatTab`, not by `ChatActions` or `ChatCompact`, so the cases above never see them.
    const chat = chatStore();
    const tab: Probe = { name: 'LiveChatTab', view: <LiveChatTab store={chat} />, store: chat, everyone: 'Emergency chat', controls: [] };

    await show('staff', tab);
    // Each card's status as a chip (Welcome chat is on, Emergency chat is off), and nothing to press or switch.
    expect([screen.getAllByText('On').length, screen.getAllByText('Off').length]).toEqual([1, 1]);
    expect(screen.queryAllByRole('button', { name: 'Edit' })).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: 'Delete' })).toHaveLength(0);
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    cleanup();

    await show('admin', tab);
    // One of each for each of the two cards: the names repeat, so they are counted.
    expect(await screen.findAllByRole('button', { name: 'Edit' })).toHaveLength(2);
    expect(await screen.findAllByRole('button', { name: 'Delete' })).toHaveLength(2);
    expect(await screen.findByRole('switch', { name: 'Welcome chat is on' })).not.toBeNull();
    expect(await screen.findByRole('switch', { name: 'Emergency chat is off' })).not.toBeNull();
    expect(screen.queryAllByRole('switch')).toHaveLength(2);
    // The chip is the staff's stand-in for the switch.
    expect([screen.queryAllByText('On').length, screen.queryAllByText('Off').length]).toEqual([0, 0]);
    expectFetchedOnly([
      '/api/auth/me', // SessionProvider (session.tsx:41): the only network, since the tab's store has a fake client
    ]);
  });
});

// Invented campaigns. One on and one off, so an admin has two switches and staff two chips.
const adRow = (id: string, name: string, status: 'on' | 'off'): AdCampaignRow => ({
  id,
  platform: 'google',
  type: 'search',
  name,
  status,
  daily_budget_cents: 2500,
  final_url: 'https://www.example.test/emergency?utm_campaign=mr_abcdefghij',
  created_at: '2026-11-01T17:00:00.000Z',
  code: 'mr_abcdefghij',
  spend_cents: 1000,
  leads: 2,
  booked: 1,
  cost_per_booked_cents: 1000,
});
const AD_OVERVIEW: AdsOverview = {
  connected: true,
  error: null,
  month: '2026-11',
  tiles: { cost_per_booked_cents: 1000, spend_cents: 2000, leads: 4, booked: 2 },
  platforms: [{ platform: 'google', campaigns: 2 }],
  campaigns: [adRow('ad_0001', 'Emergency search', 'on'), adRow('ad_0002', 'Spring smiles search', 'off')],
  speed: { leads: 2, median_s: 8, p90_s: 12, over_60: 0 },
};
const adsStoreOf = (): AdsStore =>
  createAdsStore({
    overview: async () => AD_OVERVIEW,
    create: () => Promise.reject(new Error('unused')),
    status: () => Promise.reject(new Error('unused')),
    pages: async () => [],
  });

describe('the Paid ads tab for staff and for an admin', () => {
  it('staff see a chip, never a switch or Create campaign, in the paid ads tab, its actions and its phone card', async () => {
    for (const wide of [true, false]) {
      for (const role of ['staff', 'admin'] as const) {
        stubSession(role);
        // The table from 768px, the compact rows below it.
        vi.stubGlobal('matchMedia', (media: string) => ({ matches: wide, media, addEventListener() {}, removeEventListener() {} }));
        const store = adsStoreOf();
        render(
          <SessionProvider>
            <SessionLoaded />
            <AdsActions store={store} />
            <AdsTab store={store} />
            <AdsCompactCard store={store} />
          </SessionProvider>,
        );
        expect(await screen.findByText('session loaded')).not.toBeNull();
        expect(await screen.findByText('Spring smiles search')).not.toBeNull();
        const at = `${role}, ${wide ? 'table' : 'compact rows'}`;
        const switches = screen.queryAllByRole('switch').length;
        const create = screen.queryAllByRole('button', { name: 'Create campaign' }).length;
        if (role === 'staff') {
          expect([switches, create], at).toEqual([0, 0]);
          // Each campaign's status as a chip instead.
          expect([screen.getAllByText('On').length, screen.getAllByText('Off').length], at).toEqual([1, 1]);
        } else {
          expect([switches, create], at).toEqual([2, 1]);
        }
        cleanup();
        vi.unstubAllGlobals();
      }
    }
    expectFetchedOnly(
      [
        '/api/auth/me', // SessionProvider (session.tsx:41): the only network, since the store has a fake client
      ],
      // AdsTab's demo-data note (FD-102) reads the notice for the month's range once per render of the tab, which carries
      // the time: a prefix. The four renders above make four reads, and nothing else is let through.
      ['/api/demo/notice?'],
    );
    // The case's four mounts, one notice read each
    expect(fetched.filter((url) => url.startsWith('/api/demo/notice?'))).toHaveLength(4);
  });
});
