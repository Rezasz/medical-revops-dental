import type { VisibilityView } from '@contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVisibilityStore, type VisibilityClient } from './api';

// Invented data. The store reads `document.visibilityState` and listens for `visibilitychange`, so a small stub stands in
// for the browser tab (the web tests run in node).
const view = (as_of: string): VisibilityView => ({ connector: true, as_of, synced_at: null, error: null, scores: [], questions: [], queue: [] });

interface Pending {
  resolve: (v: VisibilityView) => void;
  reject: (e: unknown) => void;
}

/** A client whose GETs stay pending until the test settles them by hand, oldest first. */
function rig() {
  const pending: Pending[] = [];
  const client: VisibilityClient = {
    view: () => new Promise<VisibilityView>((resolve, reject) => void pending.push({ resolve, reject })),
    refresh: () => Promise.reject(new Error('unused')),
    add: () => Promise.reject(new Error('unused')),
    remove: () => Promise.reject(new Error('unused')),
  };
  const store = createVisibilityStore(client);
  return { store, pending };
}

const POLL_MS = 60_000;
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('the visibility store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('two ticks while a read is pending make one request, and the next tick after it lands makes another', async () => {
    const { store, pending } = rig();
    const stop = store.start();
    expect(pending).toHaveLength(1); // the start's own read
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(pending).toHaveLength(1);
    pending[0]!.resolve(view('2026-11-13'));
    await settle();
    expect(store.get().view?.as_of).toBe('2026-11-13');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(pending).toHaveLength(2);
    stop();
  });

  it('a read that began before an applied answer, and lands after it, leaves the applied view in place', async () => {
    const { store, pending } = rig();
    const stop = store.start();
    expect(pending).toHaveLength(1);
    store.apply(view('2026-11-14')); // a Track, Remove or Refresh answer arrives while the poll is out
    pending[0]!.resolve(view('2026-11-13')); // the older poll lands late
    await settle();
    expect(store.get().view?.as_of).toBe('2026-11-14');
    // A read that begins after the answer is current again.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(pending).toHaveLength(2);
    pending[1]!.resolve(view('2026-11-15'));
    await settle();
    expect(store.get().view?.as_of).toBe('2026-11-15');
    stop();
  });
});
