import type { AuditAction, AuditEntryView, AuditPage } from '@contracts';
import { errorMessage } from '../../lib/api';

export type AuditFilter = '' | AuditAction;
export type FetchAuditPage = (action: AuditFilter, before: number | null) => Promise<AuditPage>;

export interface AuditView {
  filter: AuditFilter;
  entries: AuditEntryView[] | null;
  nextBefore: number | null;
  loadingOlder: boolean;
  error: string | null;
}

export const INITIAL_AUDIT_VIEW: AuditView = { filter: '', entries: null, nextBefore: null, loadingOlder: false, error: null };

export interface AuditPager {
  view(): AuditView;
  /** Shows the newest entries for a filter. */
  select(filter: AuditFilter): Promise<void>;
  /** Appends the next older page of the current filter. */
  older(): Promise<void>;
}

/** The audit page's loading state, outside React so it can be tested without a DOM. */
export function createAuditPager(fetchPage: FetchAuditPage, onChange: (view: AuditView) => void): AuditPager {
  let view = INITIAL_AUDIT_VIEW;
  // Bumped on every filter change: an answer that arrives for an earlier one is dropped, whatever order the
  // network returns them in.
  let generation = 0;
  const set = (patch: Partial<AuditView>) => {
    view = { ...view, ...patch };
    onChange(view);
  };

  return {
    view: () => view,
    async select(filter) {
      const mine = ++generation;
      // The old filter's cursor goes with it, so Load older cannot page the new filter from it.
      set({ filter, entries: null, nextBefore: null, loadingOlder: false, error: null });
      try {
        const page = await fetchPage(filter, null);
        if (mine !== generation) return;
        set({ entries: page.entries, nextBefore: page.next_before, error: null });
      } catch (err) {
        if (mine === generation) set({ error: errorMessage(err) });
      }
    },
    async older() {
      const { filter, nextBefore, loadingOlder } = view;
      if (nextBefore === null || loadingOlder) return;
      const mine = generation;
      set({ loadingOlder: true });
      try {
        const page = await fetchPage(filter, nextBefore);
        if (mine !== generation) return;
        set({ entries: [...(view.entries ?? []), ...page.entries], nextBefore: page.next_before, error: null });
      } catch (err) {
        if (mine === generation) set({ error: errorMessage(err) });
      } finally {
        if (mine === generation) set({ loadingOlder: false });
      }
    },
  };
}
