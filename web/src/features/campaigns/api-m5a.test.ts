import type { ChatTrigger, SitePageSummary, SiteTheme, WorkflowSummary } from '@contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECALL_SUMMARY } from '../workflows/fixtures';
import { createChatStore, createSmsStore, type ChatClient, type ChatData, type SmsClient } from './api-m5a';

// Invented data. The stores read `document.visibilityState` and listen for `visibilitychange`, so a small stub stands in for
// the browser tab (the web tests run in node), and the test fires the event by hand.
let state: 'visible' | 'hidden';
let listeners: Map<string, Set<() => void>>;
const fire = (type: string) => listeners.get(type)?.forEach((fn) => fn());
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  state = 'visible';
  listeners = new Map();
  vi.stubGlobal('document', {
    get visibilityState() {
      return state;
    },
    addEventListener: (type: string, fn: () => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: () => void) => void listeners.get(type)?.delete(fn),
  });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const answer = (outreach_paused = false): { workflows: WorkflowSummary[]; outreach_paused: boolean } => ({ workflows: [RECALL_SUMMARY], outreach_paused });
const theme: SiteTheme = { primary: '#1a3c6e', accent: '#2f9e8f', font: 'sans', mark: 'tooth' };
const page = { id: 4, key: 'emergency', path: '/emergency', nav_label: 'Emergency', state: 'published' } as SitePageSummary;
const trig = (id: number, over: Partial<ChatTrigger> = {}): ChatTrigger => ({
  id,
  name: `Trigger ${id}`,
  page: null,
  message: 'Hello',
  delay_seconds: 5,
  hours: 'any',
  enabled: true,
  started_month: 0,
  booked_month: 0,
  ...over,
});

/** A client whose reads stay pending until the test settles them by hand, oldest first. */
function pendingSms() {
  const pending: { resolve: (v: ReturnType<typeof answer>) => void; reject: (e: unknown) => void }[] = [];
  const client: SmsClient = { read: () => new Promise((resolve, reject) => void pending.push({ resolve, reject })) };
  return { client, pending };
}

describe('the SMS store and the chat store', () => {
  it('each store loads once for its tab, its actions and its compact view, and again when the page becomes visible', async () => {
    let smsReads = 0;
    let chatReads = 0;
    const sms = createSmsStore({ read: async () => (smsReads += 1, answer()) });
    const chat = createChatStore({
      read: async () => (chatReads += 1, { triggers: [trig(1)], pages: [page], theme }),
      create: () => Promise.reject(new Error('unused')),
      update: () => Promise.reject(new Error('unused')),
      setEnabled: () => Promise.reject(new Error('unused')),
      remove: () => Promise.reject(new Error('unused')),
    });

    // The tab, its actions and its compact view: three viewers of each store, one load.
    const stops = [sms, chat].flatMap((s) => [s.subscribe(() => undefined), s.subscribe(() => undefined), s.subscribe(() => undefined)]);
    await settle();
    expect([smsReads, chatReads]).toEqual([1, 1]);
    expect(sms.get().data?.workflows).toHaveLength(1);
    expect(chat.get().data?.triggers).toHaveLength(1);

    // A page that is hidden does not read; one that becomes visible does, once for all its viewers.
    state = 'hidden';
    fire('visibilitychange');
    await settle();
    expect([smsReads, chatReads]).toEqual([1, 1]);
    state = 'visible';
    fire('visibilitychange');
    await settle();
    expect([smsReads, chatReads]).toEqual([2, 2]);

    // No interval: ten minutes of waiting reads nothing.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect([smsReads, chatReads]).toEqual([2, 2]);

    // The last viewer leaving stops listening.
    stops.forEach((stop) => stop());
    fire('visibilitychange');
    await settle();
    expect([smsReads, chatReads]).toEqual([2, 2]);
  });

  it('a read that began before a change lands after it and is dropped', async () => {
    const { client, pending } = pendingSms();
    const store = createSmsStore(client);
    const stop = store.subscribe(() => undefined);
    expect(pending).toHaveLength(1);
    // A switch is done: the page reads again, and the read already out must not overwrite what comes after.
    const again = store.refresh();
    expect(pending).toHaveLength(2);
    pending[1]!.resolve(answer(true)); // the newer read lands first
    await again;
    pending[0]!.resolve(answer(false)); // the older one lands late
    await settle();
    expect(store.get().data?.outreach_paused).toBe(true);
    stop();
  });

  it('a failed read keeps the last answer and says so, with the error code only in the console', async () => {
    let n = 0;
    const store = createSmsStore({ read: async () => (n += 1) === 1 ? answer() : Promise.reject(new Error('patient Ada Lovelace')) });
    const stop = store.subscribe(() => undefined);
    await settle();
    fire('visibilitychange');
    await settle();
    expect(store.get().failed).toBe(true);
    expect(store.get().data?.workflows).toHaveLength(1);
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(logged).not.toContain('Ada');
    stop();
  });
});

describe('the chat store\'s changes', () => {
  const rig = (client: Partial<ChatClient>) =>
    createChatStore({
      read: async () => ({ triggers: [trig(1), trig(2, { enabled: false })], pages: [page], theme }),
      create: () => Promise.reject(new Error('unused')),
      update: () => Promise.reject(new Error('unused')),
      setEnabled: () => Promise.reject(new Error('unused')),
      remove: () => Promise.reject(new Error('unused')),
      ...client,
    });

  it('puts each answer into the list the viewers read', async () => {
    const store = rig({
      create: async (i) => trig(3, { name: i.name }),
      update: async (id, i) => trig(id, { name: i.name }),
      setEnabled: async (id, enabled) => trig(id, { enabled }),
      remove: async () => undefined,
    });
    const stop = store.subscribe(() => undefined);
    await settle();
    const body = { name: 'New', page_id: null, message: 'Hi', delay_seconds: 5, hours: 'any' as const, enabled: true };
    await store.create(body);
    expect(store.get().data?.triggers.map((t) => t.id)).toEqual([1, 2, 3]);
    await store.update(2, { ...body, name: 'Renamed' });
    expect(store.get().data?.triggers.map((t) => t.name)).toEqual(['Trigger 1', 'Renamed', 'New']);
    await store.setEnabled(2, true);
    expect(store.get().data?.triggers[1]!.enabled).toBe(true);
    await store.remove(1);
    expect(store.get().data?.triggers.map((t) => t.id)).toEqual([2, 3]);
    stop();
  });

  it('a refused change leaves the list as it was, and the error reaches the caller', async () => {
    const store = rig({ remove: () => Promise.reject(new Error('refused')) });
    const stop = store.subscribe(() => undefined);
    await settle();
    await expect(store.remove(1)).rejects.toThrow('refused');
    expect(store.get().data?.triggers).toHaveLength(2);
    stop();
  });

  it("a read that began before a chat change's answer lands after it and is dropped", async () => {
    // A client whose reads stay pending until the test settles them by hand, oldest first; the change answers at once.
    const pending: ((v: ChatData) => void)[] = [];
    const store = rig({
      read: () => new Promise<ChatData>((resolve) => void pending.push(resolve)),
      setEnabled: async (id, enabled) => trig(id, { enabled }),
    });
    const stop = store.subscribe(() => undefined);
    expect(pending).toHaveLength(1);
    pending[0]!({ triggers: [trig(1)], pages: [page], theme }); // the first read lands: trigger 1 is on
    await settle();
    expect(store.get().data?.triggers[0]!.enabled).toBe(true);

    // The page comes back to the front: a second read is out and still pending.
    fire('visibilitychange');
    await settle();
    expect(pending).toHaveLength(2);

    // The switch is done: its answer says trigger 1 is off, and the store puts that in.
    await store.setEnabled(1, false);
    expect(store.get().data?.triggers[0]!.enabled).toBe(false);

    // The read that began before the answer lands late, with the old list where trigger 1 is on. It is dropped.
    pending[1]!({ triggers: [trig(1)], pages: [page], theme });
    await settle();
    expect(store.get().data?.triggers[0]!.enabled).toBe(false);
    stop();
  });

  it('a read of the pages that fails leaves the triggers, with no pages and no theme', async () => {
    const store = createChatStore({
      read: async () => ({ triggers: [trig(1)], pages: [], theme: null }),
      create: () => Promise.reject(new Error('unused')),
      update: () => Promise.reject(new Error('unused')),
      setEnabled: () => Promise.reject(new Error('unused')),
      remove: () => Promise.reject(new Error('unused')),
    });
    const stop = store.subscribe(() => undefined);
    await settle();
    expect(store.get().data).toEqual({ triggers: [trig(1)], pages: [], theme: null });
    stop();
  });
});
