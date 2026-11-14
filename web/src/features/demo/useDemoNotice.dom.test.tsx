// @vitest-environment jsdom
// The demo-data note's hook and its place on the SMS tab (FD-78's review, m4). The notice route is stubbed with a real
// `Response` in the API's shape; the words under test are literals written here, never read from the module.
import type { DemoNotice, MeResponse } from '@contracts';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../app/session';
import { createSmsStore } from '../campaigns/api-m5a';
import { SmsTab } from '../campaigns/sms/SmsTab';
import { RECALL_SUMMARY } from '../workflows/fixtures';
import { DemoDataNote } from './DemoDataNote';
import type { NoticeRange } from './model';
import { useDemoNotice } from './useDemoNotice';

const NOTICE: DemoNotice = { from: '2026-11-03', to: '2026-11-10', conversations: 40, calls: 20 };
const NOTE = 'Includes demo history · Nov 3 – Nov 10';
const ADMIN: MeResponse = { user: { kind: 'staff', staff_id: 8, role: 'admin' }, name: 'Jordan Casey', must_change: false };

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The hook and the line together, as a page wires them. */
function Probe({ range }: { range: NoticeRange }) {
  const notice = useDemoNotice(range);
  return (
    <>
      <p>page content</p>
      <DemoDataNote notice={notice} />
    </>
  );
}

let fetched: string[] = [];
beforeEach(() => {
  fetched = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the demo-data note on a page', () => {
  it('a failed notice read shows no note', async () => {
    // The first range is refused, the second answered: the failure leaves nothing on the page and does not wedge the hook.
    const first: NoticeRange = { from: '2026-10-11T17:00:00.000Z', to: '2026-11-10T17:00:00.000Z' };
    const second: NoticeRange = { from: '2026-10-12T17:00:00.000Z', to: '2026-11-11T17:00:00.000Z' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url);
        if (url.includes(`from=${encodeURIComponent(first.from)}`)) return json(500, { error: 'internal' });
        return json(200, { notice: NOTICE });
      }),
    );
    const view = render(<Probe range={first} />);
    expect(screen.getByText('page content')).not.toBeNull();
    // The read happened, and it was refused: only then is the absence of a note a result
    await waitFor(() => expect(fetched).toHaveLength(1));
    expect(fetched[0]).toBe(`/api/demo/notice?from=${encodeURIComponent(first.from)}&to=${encodeURIComponent(first.to)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/Includes demo history/)).toBeNull();
    expect(screen.getByText('page content')).not.toBeNull();

    view.rerender(<Probe range={second} />);
    expect(await screen.findByText(NOTE)).not.toBeNull();
  });

  it('the SMS tab shows the note for its range', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url);
        if (url === '/api/auth/me') return json(200, ADMIN);
        if (url.startsWith('/api/demo/notice?')) return json(200, { notice: NOTICE });
        // The cards' sample message asks for the practice's name and falls back when it is refused
        return json(404, { error: 'not_found' });
      }),
    );
    const store = createSmsStore({ read: async () => ({ workflows: [RECALL_SUMMARY], outreach_paused: false }) });
    const before = Date.now();
    render(
      <SessionProvider>
        <SmsTab store={store} />
      </SessionProvider>,
    );
    expect(await screen.findByText(NOTE)).not.toBeNull();
    // The tab's own card is there beside the note: the note sits above the view, not instead of it
    expect(await screen.findByText('Recall')).not.toBeNull();

    // One read of the notice, for the 7 days the tab's strip counts, ending when the tab opened
    const reads = fetched.filter((u) => u.startsWith('/api/demo/notice?'));
    expect(reads).toHaveLength(1);
    const query = new URL(reads[0] ?? '', 'http://localhost').searchParams;
    const from = Date.parse(query.get('from') ?? '');
    const to = Date.parse(query.get('to') ?? '');
    expect(to - from).toBe(7 * 86_400_000);
    expect(to).toBeGreaterThanOrEqual(before);
    expect(to).toBeLessThanOrEqual(Date.now());
  });
});
