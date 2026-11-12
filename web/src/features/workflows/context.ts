import type { CadenceLive, PatternLive, WorkflowDetail, WorkflowSummary } from '@contracts';
import { createContext, useContext } from 'react';

/** What the list's cards need beyond their own workflow: who is looking, how wide, the practice and each cadence's detail. */
export interface WorkflowsCtx {
  admin: boolean;
  /** below 768 px: cards collapse to a row */
  narrow: boolean;
  practice: string;
  /** each cadence's settings by key: the summary has no templates, no schedule and no goal */
  details: Record<string, WorkflowDetail | undefined>;
  busyKey: string | null;
  onSwitch: (workflow: WorkflowSummary, to: 'on' | 'off') => void;
}

export const WorkflowsContext = createContext<WorkflowsCtx>({
  admin: false,
  narrow: false,
  practice: 'the practice',
  details: {},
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
