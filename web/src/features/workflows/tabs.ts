import type { WorkflowDetail, WorkflowSummary } from '@contracts';
import type { ComponentType } from 'react';
import { DiagramTab } from './DiagramTab';

/** A tab on a workflow's page; each is a `?tab=` value. FD-46 adds Settings and Runs. */
export interface WorkflowTab {
  id: string;
  label: string;
  adminOnly: boolean;
  /** the patterns it shows for; absent: every pattern */
  patterns?: WorkflowSummary['pattern'][];
  Tab: ComponentType<{ workflow: WorkflowDetail }>;
}

// One entry per line, trailing commas.
export const WORKFLOW_TABS: WorkflowTab[] = [
  { id: 'diagram', label: 'Diagram', adminOnly: false, Tab: DiagramTab },
];

/** The tabs this person sees for a workflow of this pattern: the admin-only ones only for an admin. */
export function visibleTabs(tabs: readonly WorkflowTab[], admin: boolean, pattern: WorkflowSummary['pattern']): WorkflowTab[] {
  return tabs.filter((t) => (admin || !t.adminOnly) && (t.patterns === undefined || t.patterns.includes(pattern)));
}
