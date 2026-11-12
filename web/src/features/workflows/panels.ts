import type { CadenceKind, WorkflowDetail } from '@contracts';
import type { ComponentType } from 'react';
import { NightPanel } from '../demo/NightPanel';

/** A panel under a cadence's diagram, for the workflows of one kind (FD-49 adds the first). */
export interface WorkflowPanel {
  kind: CadenceKind;
  title: string;
  /** shown to admins only; absent: everyone */
  adminOnly?: boolean;
  Panel: ComponentType<{ workflow: WorkflowDetail }>;
}

// One entry per line, trailing commas.
export const WORKFLOW_PANELS: WorkflowPanel[] = [
  { kind: 'recall', title: 'Play the night', adminOnly: true, Panel: NightPanel },
];

/** The panels this person sees for a workflow of this kind: the admin-only ones only for an admin. */
export function visiblePanels(panels: readonly WorkflowPanel[], admin: boolean, kind: CadenceKind | null): WorkflowPanel[] {
  return panels.filter((p) => p.kind === kind && (admin || !p.adminOnly));
}
