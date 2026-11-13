import type { ChatTrigger, ChatTriggerInput, SitePageSummary, SiteTheme, WorkflowSummary } from '@contracts';
import { useSyncExternalStore } from 'react';
import { api, ApiError } from '../../lib/api';
import { websiteClient } from '../website/api';
import { fetchWorkflows } from '../workflows/api';

// The two tabs' data (plan FD-72, PM consult 51): one store for each, made as the visibility store is, with its client
// injectable. A tab's panel, actions and compact view read the same store, so one load serves all three. A store loads
// when its first viewer subscribes, and again when the browser tab becomes visible, and after a change of its own. It sets
// no interval: there is no polling. A read that began before a change's answer is dropped when it lands.

/** A failure's code, or `network`: all the console may carry. */
export const failureCode = (err: unknown): string => (err instanceof ApiError ? err.code : 'network');

export interface Snapshot<T> {
  data: T | null;
  /** the last read failed; `data` is then the last answer, or null */
  failed: boolean;
}

function createStore<T>(read: () => Promise<T>, label: string) {
  let snap: Snapshot<T> = { data: null, failed: false };
  const listeners = new Set<() => void>();
  const emit = (next: Snapshot<T>): void => {
    snap = next;
    listeners.forEach((fn) => fn());
  };

  // `current` numbers the reads and the changes: a read lands only if nothing began after it. One read at a time for the
  // page coming back to the front; a change or Refresh starts its own.
  let current = 0;
  let reading = false;

  const load = async (force = false): Promise<void> => {
    if (reading && !force) return;
    const mine = ++current;
    reading = true;
    try {
      const next = await read();
      if (mine === current) emit({ data: next, failed: false });
    } catch (err) {
      console.warn(`${label} load failed`, failureCode(err));
      if (mine === current) emit({ ...snap, failed: true });
    } finally {
      if (mine === current) reading = false;
    }
  };
  const onVisible = (): void => {
    if (document.visibilityState === 'visible') void load();
  };

  return {
    get: (): Snapshot<T> => snap,
    /** The first viewer starts the store (a read now, and one each time the page becomes visible); the last stops it. */
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      if (listeners.size === 1) {
        void load();
        document.addEventListener('visibilitychange', onVisible);
      }
      return () => {
        listeners.delete(fn);
        if (listeners.size === 0) document.removeEventListener('visibilitychange', onVisible);
      };
    },
    /** Read again now, whatever read is out: after a change someone else made (a switch). */
    refresh: (): Promise<void> => load(true),
    /** A change's own answer, put into the data; a read already out is stale and is dropped when it lands. */
    apply(change: (data: T) => T): void {
      current += 1;
      reading = false;
      if (snap.data !== null) emit({ data: change(snap.data), failed: false });
    },
  };
}

// ───────── SMS: FD-44's workflows ─────────

export interface SmsAnswer {
  workflows: WorkflowSummary[];
  outreach_paused: boolean;
}

/** The one place a test stands in for the server. Changes are FD-45's `SwitchDialog`'s own calls; `refresh` follows them. */
export interface SmsClient {
  read(): Promise<SmsAnswer>;
}

export const smsClient: SmsClient = { read: () => fetchWorkflows() };

export const createSmsStore = (client: SmsClient) => createStore(() => client.read(), 'sms campaigns');
export type SmsStore = ReturnType<typeof createSmsStore>;
export const smsStore: SmsStore = createSmsStore(smsClient);

// ───────── Live chat: FD-69's triggers ─────────

export interface ChatData {
  triggers: ChatTrigger[];
  pages: SitePageSummary[];
  /** null when the site's pages could not be read: the cards then draw in the app's own colours */
  theme: SiteTheme | null;
}

export interface ChatClient {
  read(): Promise<ChatData>;
  create(input: ChatTriggerInput): Promise<ChatTrigger>;
  update(id: number, input: ChatTriggerInput): Promise<ChatTrigger>;
  setEnabled(id: number, enabled: boolean): Promise<ChatTrigger>;
  remove(id: number): Promise<void>;
}

export const chatClient: ChatClient = {
  async read() {
    // The triggers are the tab; the pages only name its cards' paths and colour its bubbles, so their failing degrades it.
    const [triggers, site] = await Promise.all([api('GET /api/chat-triggers'), websiteClient.pages().catch((err: unknown) => {
      console.warn('site pages load failed', failureCode(err));
      return null;
    })]);
    return { triggers: triggers.triggers, pages: site?.pages ?? [], theme: site?.theme ?? null };
  },
  create: async (body) => (await api('POST /api/chat-triggers', { body })).trigger,
  update: async (id, body) => (await api('PUT /api/chat-triggers/:id', { params: { id: String(id) }, body })).trigger,
  setEnabled: async (id, enabled) => (await api('POST /api/chat-triggers/:id/status', { params: { id: String(id) }, body: { enabled } })).trigger,
  remove: async (id) => void (await api('DELETE /api/chat-triggers/:id', { params: { id: String(id) } })),
};

export function createChatStore(client: ChatClient) {
  const store = createStore(() => client.read(), 'chat triggers');
  /** A change, then its answer into the list. A refusal reaches the caller with the console holding its code only. */
  const change = async <R>(call: () => Promise<R>, put: (data: ChatData, answer: R) => ChatData): Promise<R> => {
    let answer: R;
    try {
      answer = await call();
    } catch (err) {
      console.warn('chat trigger change failed', failureCode(err));
      throw err;
    }
    store.apply((data) => put(data, answer));
    return answer;
  };
  const replace = (data: ChatData, t: ChatTrigger): ChatData => ({ ...data, triggers: data.triggers.map((x) => (x.id === t.id ? t : x)) });
  return {
    ...store,
    create: (input: ChatTriggerInput) => change(() => client.create(input), (d, t) => ({ ...d, triggers: [...d.triggers, t] })),
    update: (id: number, input: ChatTriggerInput) => change(() => client.update(id, input), replace),
    setEnabled: (id: number, enabled: boolean) => change(() => client.setEnabled(id, enabled), replace),
    remove: (id: number) => change(() => client.remove(id), (d) => ({ ...d, triggers: d.triggers.filter((x) => x.id !== id) })),
  };
}
export type ChatStore = ReturnType<typeof createChatStore>;
export const chatStore: ChatStore = createChatStore(chatClient);

/** The store's snapshot, kept fresh while the component is mounted. */
export function useStore<T>(store: { get(): Snapshot<T>; subscribe(fn: () => void): () => void }): Snapshot<T> {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
