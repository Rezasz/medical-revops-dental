import type { WorkflowSummary } from '@contracts';
import { ExceptionWorkflowCard } from '../exceptions/ExceptionWorkflowCard';

/**
 * A report workflow's card on the Workflows list: its name and status and the engine's figures (`figures`: the schedule,
 * "Last prepared Tue 07:00" and the report's own numbers). It draws none of its own, so a report added later has a card
 * without web code; the layout is the exception card's, which draws figures the same way.
 */
export function ReportWorkflowCard({ workflow }: { workflow: WorkflowSummary }) {
  return <ExceptionWorkflowCard workflow={workflow} />;
}
