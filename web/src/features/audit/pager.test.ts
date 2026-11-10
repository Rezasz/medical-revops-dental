import type { AuditAction, AuditEntryView, AuditPage } from '@contracts';
import { describe, expect, it } from 'vitest';
import { createAuditPager, type AuditFilter, type FetchAuditPage } from './pager';

const entry = (id: number, action: AuditAction): AuditEntryView => ({
  id,
  at: '2026-11-10T14:00:00.000Z',
  actor_kind: 'system',
  actor_id: null,
  actor_name: 'System',
  action,
  target_kind: null,
  target_id: null,
  detail: {},
});

/** A fetch whose answers the test hands out one by one, in any order. */
function controlledFetch() {
  const calls: { action: AuditFilter; before: number | null; answer: (page: AuditPage) => Promise<void> }[] = [];
  const fetchPage: FetchAuditPage = (action, before) =>
    new Promise<AuditPage>((resolve) => {
      calls.push({
        action,
        before,
        // Resolves, then lets the pager's continuation run before the test looks.
        answer: async (page) => {
          resolve(page);
          await new Promise((r) => setTimeout(r, 0));
        },
      });
    });
  return { calls, fetchPage };
}

describe('audit pager', () => {
  it("an answer for a filter that is no longer current never replaces the current filter's rows", async () => {
    const { calls, fetchPage } = controlledFetch();
    const pager = createAuditPager(fetchPage, () => {});
    void pager.select('');
    void pager.select('staff.create');
    expect(calls.map((c) => c.action)).toEqual(['', 'staff.create']);

    // The newer filter answers first, the older request last.
    await calls[1]!.answer({ entries: [entry(5, 'staff.create')], next_before: null });
    await calls[0]!.answer({ entries: [entry(9, 'session.sign_in'), entry(8, 'session.sign_out')], next_before: 8 });

    expect(pager.view().filter).toBe('staff.create');
    expect(pager.view().entries?.map((e) => e.id)).toEqual([5]);
    expect(pager.view().nextBefore).toBeNull();
  });

  it("Load older pages with the current filter's cursor", async () => {
    const { calls, fetchPage } = controlledFetch();
    const pager = createAuditPager(fetchPage, () => {});
    void pager.select('');
    await calls[0]!.answer({ entries: [entry(10, 'session.sign_in'), entry(9, 'session.sign_out')], next_before: 9 });

    // An older page of all actions is in flight when the filter changes.
    void pager.older();
    expect(calls[1]).toMatchObject({ action: '', before: 9 });
    void pager.select('settings.change');
    // While the new filter loads, there is no cursor: Load older cannot fire with the old one.
    void pager.older();
    expect(calls).toHaveLength(3);
    expect(calls[2]).toMatchObject({ action: 'settings.change', before: null });

    await calls[2]!.answer({ entries: [entry(7, 'settings.change')], next_before: 7 });
    // The older request for all actions answers last and is ignored.
    await calls[1]!.answer({ entries: [entry(8, 'session.sign_out')], next_before: null });
    expect(pager.view().entries?.map((e) => e.id)).toEqual([7]);
    expect(pager.view()).toMatchObject({ filter: 'settings.change', nextBefore: 7, loadingOlder: false });

    void pager.older();
    expect(calls[3]).toMatchObject({ action: 'settings.change', before: 7 });
    await calls[3]!.answer({ entries: [entry(4, 'settings.change')], next_before: null });
    expect(pager.view().entries?.map((e) => e.id)).toEqual([7, 4]);
    expect(pager.view().nextBefore).toBeNull();
  });

  it("a filter change clears the previous filter's error", async () => {
    let fail = true;
    const fetchPage: FetchAuditPage = () => (fail ? Promise.reject(new Error('offline')) : new Promise<AuditPage>(() => {}));
    const pager = createAuditPager(fetchPage, () => {});
    await pager.select('');
    expect(pager.view().error).not.toBeNull();

    // The new filter's answer is still on its way: the old filter's error is not shown meanwhile.
    fail = false;
    void pager.select('staff.create');
    expect(pager.view()).toMatchObject({ filter: 'staff.create', entries: null, error: null });
  });
});
