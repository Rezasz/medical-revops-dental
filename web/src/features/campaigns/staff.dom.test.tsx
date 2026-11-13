// @vitest-environment jsdom
// The campaign tabs' header buttons and phone cards draw an admin's controls from `useAdmin`, which reads the session
// (`GET /api/auth/me` through `SessionProvider`, then `navRoleOf`). Each view below takes its store as a prop, with a fake
// client, so the only network is the session's own. FD-72's review, m2.
import type { ChatTrigger, MeResponse, WorkflowSummary } from '@contracts';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, useSession } from '../../app/session';
import { RECALL_SUMMARY } from '../workflows/fixtures';
import { createChatStore, createSmsStore, type ChatStore, type SmsStore } from './api-m5a';
import { ChatCompact } from './chat/ChatCompact';
import { ChatActions } from './chat/LiveChatTab';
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

describe('the campaign tabs for staff and for an admin', () => {
  it("staff see no admin control in the campaign tabs' actions and compact views", async () => {
    for (const probe of views()) {
      await show('staff', probe);
      // A switch, a create button, or anything else to press: none, in whichever form the view would draw it.
      const controls = [...screen.queryAllByRole('switch'), ...screen.queryAllByRole('button'), ...screen.queryAllByRole('checkbox')];
      expect(controls.map((c) => c.getAttribute('aria-label') ?? c.textContent), probe.name).toEqual([]);
      cleanup();
    }
    // Only the session's own read, and the practice's name for the SMS cards' sample message.
    expect(fetched.every((url) => url === '/api/auth/me' || url === '/api/practice/profile')).toBe(true);
  });

  it('an admin sees them', async () => {
    for (const probe of views()) {
      await show('admin', probe);
      for (const c of probe.controls) {
        expect(await screen.findByRole(c.role, { name: c.name }), `${probe.name}: ${c.name}`).not.toBeNull();
      }
      // The switches are the whole of a compact view's controls: one for each campaign or trigger, and no more.
      expect(screen.queryAllByRole('switch')).toHaveLength(probe.controls.filter((c) => c.role === 'switch').length);
      cleanup();
    }
  });
});
