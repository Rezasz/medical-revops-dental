import type { CadenceLive, PatternLive, WorkflowSummary } from '@contracts';
import { createContext, useContext } from 'react';

/** What the list's cards need beyond their own workflow: who is looking, how wide and the practice. The summary carries the rest. */
export interface WorkflowsCtx {
  admin: boolean;
  /** below 768 px: cards collapse to a row */
  narrow: boolean;
  practice: string;
  busyKey: string | null;
  onSwitch: (workflow: WorkflowSummary, to: 'on' | 'off') => void;
}

export const WorkflowsContext = createContext<WorkflowsCtx>({
  admin: false,
  narrow: false,
  practice: 'the practice',
  busyKey: null,
  onSwitch: () => undefined,
});

export const useWorkflows = (): WorkflowsCtx => useContext(WorkflowsContext);

/** The page's live counts, shared by its header strip and its Diagram tab (a tab gets only its workflow). */
export interface LiveCtx {
  live: PatternLive | null;
  /** when this browser last got them, in ms */
  fetchedAt: number | null;
  failed: boolean;
  admin: boolean;
}

export const LiveContext = createContext<LiveCtx>({ live: null, fetchedAt: null, failed: false, admin: false });

export const useLive = (): LiveCtx => useContext(LiveContext);

/** The cadence part of a live answer, or null. */
export const cadenceLive = (live: PatternLive | null): CadenceLive | null => (live?.pattern === 'cadence' ? live.cadence : null);

/** The page's leave guard: the Settings tab tells the page when it holds unsaved changes, so a tab switch can ask first. */
export interface GuardCtx {
  setDirty: (dirty: boolean) => void;
}
export const GuardContext = createContext<GuardCtx>({ setDirty: () => undefined });
export const useGuard = (): GuardCtx => useContext(GuardContext);
