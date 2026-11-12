import type { CadenceKind, WorkflowDetail } from '@contracts';
import type { ComponentType } from 'react';

/** A panel under a cadence's diagram, for the workflows of one kind (FD-49 adds the first). */
export interface WorkflowPanel {
  kind: CadenceKind;
  title: string;
  Panel: ComponentType<{ workflow: WorkflowDetail }>;
}

// One entry per line, trailing commas. None yet.
export const WORKFLOW_PANELS: WorkflowPanel[] = [
];
