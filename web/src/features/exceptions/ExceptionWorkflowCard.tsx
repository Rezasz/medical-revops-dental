import type { WorkflowSummary } from '@contracts';
import { Link } from '../../app/router';
import { useWorkflows } from '../workflows/context';
import { workflowPath } from '../workflows/api';
import { StatusChip } from '../workflows/WorkflowCard';
import './exceptions.css';

/**
 * An exception workflow's card on the Workflows list: its name, its status and the engine's figures (`figures`, FD-54:
 * "4 open · 5 cleared this week · 6 of 40 failed"), as the cadence card shows its results. It draws no numbers of its own,
 * so a check added later has a card without web code. The card opens the workflow. Switching is the workflow page's.
 */
export function ExceptionWorkflowCard({ workflow: w }: { workflow: WorkflowSummary }) {
  const { narrow } = useWorkflows();
  const off = w.status === 'off' ? ' wf-card--off' : '';
  if (narrow) {
    return (
      <li className={`wf-card wf-card--narrow${off}`}>
        <Link to={workflowPath(w.key)} className="wf-card__main">
          <span className="wf-card__name" dir="auto">{w.name}</span>
          <span className="wf-card__line">{w.figures.map((f) => `${f.value} ${f.label}`).join(' · ')}</span>
        </Link>
        <span className="wf-card__switch">
          <StatusChip status={w.status} />
        </span>
      </li>
    );
  }
  return (
    <li className={`wf-card${off}`}>
      <Link to={workflowPath(w.key)} className="wf-card__main ex-wf__main">
        <span className="wf-card__id">
          <span className="wf-card__name" dir="auto">{w.name}</span>
          {w.banner && <span className="wf-card__banner" dir="auto">{w.banner}</span>}
        </span>
        <span className="wf-stats">
          {w.figures.map((f, i) => (
            <span key={i} className="wf-stat">
              <span className="wf-stat__value">{f.value}</span>
              <span className="wf-stat__label">{f.label}</span>
            </span>
          ))}
        </span>
      </Link>
      <span className="wf-card__switch">
        <StatusChip status={w.status} />
      </span>
    </li>
  );
}
