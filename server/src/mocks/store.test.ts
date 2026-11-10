import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setClockForTests } from '../lib/clock.js';
import { openMocksStore, type MocksStore } from './store.js';

let dir: string;
let file: string;
let store: MocksStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mocks-store-'));
  file = join(dir, 'mocks.sqlite');
  store = openMocksStore(file);
});

afterEach(() => {
  store.close();
  setClockForTests(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('mocks store', () => {
  it('put, get and list round-trip and log changes', () => {
    setClockForTests(() => Date.UTC(2026, 10, 10, 15, 0, 0));
    expect(store.get('patient', 'p2')).toBeNull();

    store.put('patient', 'p2', { id: 'p2', name: 'Beta' });
    store.put('patient', 'p1', { id: 'p1', name: 'Alpha' });
    store.put('patient', 'p2', { id: 'p2', name: 'Beta v2' });
    store.put('appointment', 'a1', { id: 'a1' });

    expect(store.get<{ name: string }>('patient', 'p2')).toEqual({ id: 'p2', name: 'Beta v2' });
    // Ordered by id, and only the asked kind.
    expect(store.list<{ id: string }>('patient').map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(store.list('appointment')).toEqual([{ id: 'a1' }]);
    expect(store.list('nothing')).toEqual([]);

    store.remove('patient', 'p1');
    expect(store.get('patient', 'p1')).toBeNull();

    expect(store.changesSince(0)).toEqual([
      { seq: 1, kind: 'patient', id: 'p2', op: 'create', at: '2026-11-10T15:00:00.000Z' },
      { seq: 2, kind: 'patient', id: 'p1', op: 'create', at: '2026-11-10T15:00:00.000Z' },
      { seq: 3, kind: 'patient', id: 'p2', op: 'update', at: '2026-11-10T15:00:00.000Z' },
      { seq: 4, kind: 'appointment', id: 'a1', op: 'create', at: '2026-11-10T15:00:00.000Z' },
      { seq: 5, kind: 'patient', id: 'p1', op: 'delete', at: '2026-11-10T15:00:00.000Z' },
    ]);
  });

  it('removing a document that is not there logs nothing', () => {
    store.remove('patient', 'ghost');
    expect(store.changesSince(0)).toEqual([]);
  });

  it('changes are timed by the clock module, so a demo jump moves them', () => {
    setClockForTests(() => Date.UTC(2026, 10, 10, 15, 0, 0));
    store.put('k', 'a', {});
    setClockForTests(() => Date.UTC(2026, 10, 11, 9, 30, 0));
    store.put('k', 'b', {});
    expect(store.changesSince(0).map((c) => c.at)).toEqual(['2026-11-10T15:00:00.000Z', '2026-11-11T09:30:00.000Z']);
  });

  it('keeps its documents when the file is opened again', () => {
    store.put('patient', 'p1', { id: 'p1' });
    store.close();
    store = openMocksStore(file);
    expect(store.get('patient', 'p1')).toEqual({ id: 'p1' });
    expect(store.changesSince(0)).toHaveLength(1);
  });

  it('changesSince filters by sequence and kind', () => {
    store.put('patient', 'p1', {}); // 1
    store.put('appointment', 'a1', {}); // 2
    store.put('patient', 'p2', {}); // 3
    store.put('balance', 'b1', {}); // 4

    expect(store.changesSince(2).map((c) => c.seq)).toEqual([3, 4]);
    expect(store.changesSince(4)).toEqual([]);
    expect(store.changesSince(0, ['patient']).map((c) => c.id)).toEqual(['p1', 'p2']);
    expect(store.changesSince(1, ['patient', 'balance']).map((c) => c.id)).toEqual(['p2', 'b1']);
    // An empty kind list asks for no kind at all.
    expect(store.changesSince(0, [])).toEqual([]);
  });

  it('a transaction that throws leaves nothing behind', () => {
    store.put('patient', 'keep', { v: 1 });
    expect(() =>
      store.transaction(() => {
        store.put('patient', 'new', { v: 2 });
        store.put('patient', 'keep', { v: 3 });
        store.remove('patient', 'keep');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(store.get('patient', 'new')).toBeNull();
    expect(store.get('patient', 'keep')).toEqual({ v: 1 });
    expect(store.changesSince(0)).toHaveLength(1);
    // The sequence did not move either: the next change is number 2.
    store.put('patient', 'next', {});
    expect(store.changesSince(1).map((c) => c.seq)).toEqual([2]);
  });

  it('a transaction returns its value and commits, also when nested', () => {
    const out = store.transaction(() => {
      store.put('k', 'a', 1);
      return store.transaction(() => {
        store.put('k', 'b', 2);
        return 'done';
      });
    });
    expect(out).toBe('done');
    expect(store.list('k')).toEqual([1, 2]);
  });

  it('reset clears documents and changes', () => {
    store.put('patient', 'p1', {});
    store.put('appointment', 'a1', {});
    store.reset();
    expect(store.list('patient')).toEqual([]);
    expect(store.get('appointment', 'a1')).toBeNull();
    expect(store.changesSince(0)).toEqual([]);
    // Sequences keep rising across a reset, so a consumer holding an old cursor never misses a new change.
    store.put('patient', 'p9', {});
    expect(store.changesSince(0).map((c) => c.seq)).toEqual([3]);
  });

  it(':memory: is allowed', () => {
    const mem = openMocksStore(':memory:');
    mem.put('k', 'a', { x: 1 });
    expect(mem.get('k', 'a')).toEqual({ x: 1 });
    mem.close();
  });
});
