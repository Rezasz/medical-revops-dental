import type { WorkflowDetail, WorkflowSummary, PatternLive } from '@contracts';
import type { ComponentType } from 'react';
import { ReportDiagram } from '../daily-reports/ReportDiagram';
import { ReportWorkflowCard } from '../daily-reports/ReportWorkflowCard';
import { ExceptionDiagram } from '../exceptions/ExceptionDiagram';
import { ExceptionWorkflowCard } from '../exceptions/ExceptionWorkflowCard';
import { LiveDiagram } from './LiveDiagram';
import { PatternSettingsForm } from './PatternSettingsForm';
import { WorkflowCard } from './WorkflowCard';

/** What a pattern draws: its list card, its Diagram tab and, for patterns 3-4, its Settings form. */
export interface PatternView {
  pattern: WorkflowSummary['pattern'];
  Card: ComponentType<{ workflow: WorkflowSummary }>;
  Diagram: ComponentType<{ workflow: WorkflowDetail; live: PatternLive | null }>;
  Settings?: ComponentType<{ workflow: WorkflowDetail }>;
}

// One entry per line, trailing commas: this list merges with git's union driver. FD-54 adds `exception`, FD-51 `report`.
export const PATTERN_VIEWS: PatternView[] = [
  { pattern: 'cadence', Card: WorkflowCard, Diagram: LiveDiagram },
  { pattern: 'exception', Card: ExceptionWorkflowCard, Diagram: ExceptionDiagram, Settings: PatternSettingsForm },
  { pattern: 'report', Card: ReportWorkflowCard, Diagram: ReportDiagram, Settings: PatternSettingsForm },
];
