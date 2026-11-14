// @vitest-environment jsdom
// usePolling: the load on mount and on its interval, the hidden-tab pause, and an answer that lands only when it is the newest one
// asked under the deps now on screen. Loads are held by the test and answered by hand; invented values.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { usePolling } from './usePolling';

let visibility: DocumentVisibilityState = 'visible';
beforeEach(() => {
  visibility = 'visible';
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A load the test answers or refuses when it chooses. */
interface Held {
  key: string;
  answer: (value: string) => void;
  refuse: (err: unknown) => void;
}
function holder(): { load: (key: string) => Promise<string>; held: Held[] } {
  const held: Held[] = [];
  return {
    held,
    load: (key) => new Promise<string>((resolve, reject) => held.push({ key, answer: resolve, refuse: reject })),
  };
}
/** Lets a settled load's continuation run. */
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('usePolling', () => {
  it('loads on mount, then every ms while the tab is visible', async () => {
    let n = 0;
    const load = vi.fn(async () => `answer ${++n}`);
    const { result } = renderHook(() => usePolling(load, [], 1000));
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBe('answer 1');

    await advance(999);
    expect(load).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe('answer 2');
    await advance(2000);
    expect(load).toHaveBeenCalledTimes(4);
    expect(result.current.data).toBe('answer 4');
  });

  it('no load while the tab is hidden, and one when it shows again', async () => {
    let n = 0;
    const load = vi.fn(async () => `answer ${++n}`);
    const { result } = renderHook(() => usePolling(load, [], 1000));
    await flush();
    expect(load).toHaveBeenCalledTimes(1);

    visibility = 'hidden';
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await advance(5000);
    expect(load, 'no load while hidden').toHaveBeenCalledTimes(1);
    expect(result.current.data).toBe('answer 1');

    visibility = 'visible';
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await flush();
    expect(load, 'one load when it shows').toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe('answer 2');
  });

  it('an answer for earlier deps never lands after the newer one', async () => {
    const { load, held } = holder();
    const { result, rerender } = renderHook(({ dep }) => usePolling(() => load(dep), [dep], 60_000), { initialProps: { dep: 'a' } });
    rerender({ dep: 'b' });
    expect(held.map((h) => h.key)).toEqual(['a', 'b']);

    // the newer answer lands, then the earlier one arrives late and is dropped
    await act(async () => held[1]!.answer('answer for b'));
    expect(result.current.data).toBe('answer for b');
    await act(async () => held[0]!.answer('answer for a'));
    expect(result.current.data).toBe('answer for b');

    // an earlier answer does not land before the newer one either, as the screen is on other deps now
    rerender({ dep: 'c' });
    rerender({ dep: 'd' });
    expect(held.map((h) => h.key)).toEqual(['a', 'b', 'c', 'd']);
    await act(async () => held[2]!.answer('answer for c'));
    expect(result.current.data).toBe('answer for b');
    await act(async () => held[3]!.answer('answer for d'));
    expect(result.current.data).toBe('answer for d');
  });

  it('an older answer never replaces a newer one', async () => {
    const { load, held } = holder();
    const { result } = renderHook(() => usePolling(() => load('same'), [], 1000));
    await advance(1000);
    expect(held).toHaveLength(2);

    // the second load answers first; the first, slower, arrives after it
    await act(async () => held[1]!.answer('second'));
    expect(result.current.data).toBe('second');
    await act(async () => held[0]!.answer('first'));
    expect(result.current.data).toBe('second');

    // a refusal of an older load does not show over a newer answer either
    await advance(1000);
    expect(held).toHaveLength(3);
    await advance(1000);
    expect(held).toHaveLength(4);
    await act(async () => held[3]!.answer('fourth'));
    await act(async () => held[2]!.refuse(new Error('late failure')));
    expect(result.current.data).toBe('fourth');
    expect(result.current.error).toBeNull();
  });

  it('a load slower than the interval still lands when nothing newer has answered', async () => {
    const { load, held } = holder();
    const { result } = renderHook(() => usePolling(() => load('same'), [], 1000));
    await advance(1000);
    expect(held).toHaveLength(2);

    // the first load is still out when the second starts; it answers first, and nothing newer has landed, so it shows
    await act(async () => held[0]!.answer('slow first'));
    expect(result.current.data).toBe('slow first');
    await act(async () => held[1]!.answer('second'));
    expect(result.current.data).toBe('second');
  });

  it('an error shows, and the next good answer clears it', async () => {
    let n = 0;
    const load = vi.fn(async () => {
      n += 1;
      if (n === 1) throw new ApiError(503, 'unavailable');
      return `answer ${n}`;
    });
    const { result } = renderHook(() => usePolling(load, [], 1000));
    await flush();
    expect(result.current.error).toBe('unavailable');
    expect(result.current.data).toBeNull();

    await advance(1000);
    expect(result.current.data).toBe('answer 2');
    expect(result.current.error).toBeNull();
  });
});
