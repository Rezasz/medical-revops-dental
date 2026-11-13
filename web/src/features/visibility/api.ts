import type { VisibilityView } from '@contracts';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../../lib/api';
import { failureCode } from './model';

// The tab's server calls (plan FD-74): Part 1's `/api/visibility` routes. `VisibilityClient` is the one place a test stands
// in for the server. Every route answers the whole view, which replaces what the tab shows.

export interface VisibilityClient {
  view(): Promise<VisibilityView>;
  /** admins only; the sync runs before it answers */
  refresh(): Promise<VisibilityView>;
  /** admins only; the provider's id for the question is the server's, and the answer has already re-synced */
  add(query: string): Promise<VisibilityView>;
  remove(id: string): Promise<VisibilityView>;
}

export const visibilityClient: VisibilityClient = {
  view: () => api('GET /api/visibility'),
  refresh: () => api('POST /api/visibility/refresh'),
  add: (query) => api('POST /api/visibility/questions', { body: { query } }),
  remove: (id) => api('DELETE /api/visibility/questions/:id', { params: { id } }),
};

interface Snapshot {
  view: VisibilityView | null;
  /** the last read failed; `view` is then the last answer, or null */
  failed: boolean;
}

const POLL_MS = 60_000;

/**
 * One copy of the view for the page: the header's Refresh now, the tiles and the phone card all read it, and an action's
 * answer reaches all of them. It polls while something is showing it and the browser tab is visible.
 */
export function createVisibilityStore(client: VisibilityClient) {
  let snap: Snapshot = { view: null, failed: false };
  const listeners = new Set<() => void>();
  const emit = (next: Snapshot): void => {
    snap = next;
    listeners.forEach((fn) => fn());
  };
  let users = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  // One read at a time: the interval and a tab coming back to the front must not start two. `applied` counts the answers an
  // action has put in, so a read that began before one is stale when it lands and is dropped.
  let reading = false;
  let applied = 0;

  const load = async (): Promise<void> => {
    if (reading) return;
    reading = true;
    const began = applied;
    try {
      const next = await client.view();
      if (applied === began) emit({ view: next, failed: false });
    } catch (err) {
      console.warn('visibility load failed', failureCode(err));
      if (applied === began) emit({ ...snap, failed: true });
    } finally {
      reading = false;
    }
  };
  const tick = (): void => {
    if (document.visibilityState === 'visible') void load();
  };

  return {
    get: (): Snapshot => snap,
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Begin showing the view: load now, then poll. Returns the stop. */
    start(): () => void {
      users += 1;
      if (users === 1) {
        void load();
        timer = setInterval(tick, POLL_MS);
        document.addEventListener('visibilitychange', tick);
      }
      return () => {
        users -= 1;
        if (users === 0) {
          if (timer !== null) clearInterval(timer);
          timer = null;
          document.removeEventListener('visibilitychange', tick);
        }
      };
    },
    /** An action's answer: the whole view. */
    apply(view: VisibilityView): void {
      applied += 1;
      emit({ view, failed: false });
    },
    client,
  };
}

export type VisibilityStore = ReturnType<typeof createVisibilityStore>;

export const visibilityStore: VisibilityStore = createVisibilityStore(visibilityClient);

/** The view, kept fresh while the component is mounted. */
export function useVisibility(store: VisibilityStore = visibilityStore): Snapshot {
  useEffect(() => store.start(), [store]);
  return useSyncExternalStore(store.subscribe, store.get);
}
