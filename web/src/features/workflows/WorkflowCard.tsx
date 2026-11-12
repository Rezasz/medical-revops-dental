import type { WorkflowSummary } from '@contracts';
import { Link } from '../../app/router';
import { Toggle } from '../../ui';
import { workflowPath } from './api';
import { useWorkflows } from './context';
import { firstMessage, resultStats, scheduleLine, WORDS } from './model';

/** On or Off for a person who cannot switch it. */
export function StatusChip({ status }: { status: 'on' | 'off' }) {
  return <span className={`wf-status wf-status--${status}`}>{status === 'on' ? 'On' : 'Off'}</span>;
}

/**
 * A cadence's card (design 05, Campaigns): its name, audience and schedule; a sample of its first message; the week's
 * three results and what waits on a person; and its switch, which only an admin has. The card opens the workflow.
 * The summary has no schedule, template or goal, so those come from the cadence's detail once the page has it.
 */
export function WorkflowCard({ workflow: w }: { workflow: WorkflowSummary }) {
  const { admin, narrow, practice, details, busyKey, onSwitch } = useWorkflows();
  const detail = details[w.key];
  const cadence = detail?.pattern === 'cadence' ? detail : null;
  const stats = resultStats(w.results_7d, cadence?.audience.goal ?? null);
  const message = cadence ? firstMessage(cadence.settings, practice) : null;
  const on = w.status === 'on';

  const sw = admin ? (
    <Toggle checked={on} disabled={busyKey === w.key} onChange={(v) => onSwitch(w, v ? 'on' : 'off')} label={<span className="sr-only">{`${w.name} is ${on ? 'on' : 'off'}`}</span>} />
  ) : (
    <StatusChip status={w.status} />
  );

  if (narrow) {
    return (
      <li className={`wf-card wf-card--narrow${on ? '' : ' wf-card--off'}`}>
        <Link to={workflowPath(w.key)} className="wf-card__main">
          <span className="wf-card__name" dir="auto">{w.name}</span>
          <span className="wf-card__line">
            {stats.map((s, i) => (
              <span key={s.label} className={s.accent ? 'wf-card__line-accent' : undefined}>
                {i > 0 && ' · '}
                {s.value} {s.label}
              </span>
            ))}
          </span>
        </Link>
        <span className="wf-card__switch">{sw}</span>
      </li>
    );
  }

  return (
    <li className={`wf-card${on ? '' : ' wf-card--off'}`}>
      <Link to={workflowPath(w.key)} className="wf-card__main">
        <span className="wf-card__id">
          <span className="wf-card__name" dir="auto">{w.name}</span>
          <span className="wf-card__meta">
            {w.audience_label && (
              <span className="wf-audience">
                <span className="wf-audience__dot" aria-hidden />
                {w.audience_label}
              </span>
            )}
            <span className="wf-card__schedule">{cadence ? scheduleLine(cadence.settings) : `${w.steps} ${w.steps === 1 ? 'step' : 'steps'}`}</span>
          </span>
          {w.banner && <span className="wf-card__banner" dir="auto">{w.banner}</span>}
        </span>
        <span className="wf-card__preview" dir="auto">{message ?? <span className="wf-card__preview-empty" aria-hidden>…</span>}</span>
        <span className="wf-card__results">
          <span className="wf-stats">
            {stats.map((s) => (
              <span key={s.label} className={`wf-stat${s.accent ? ' wf-stat--accent' : ''}`}>
                <span className="wf-stat__value">{s.value}</span>
                <span className="wf-stat__label">{s.label}</span>
              </span>
            ))}
          </span>
          {w.waiting_on_person > 0 && <span className="wf-waiting">{WORDS.waiting(w.waiting_on_person)}</span>}
        </span>
      </Link>
      <span className="wf-card__switch">{sw}</span>
    </li>
  );
}
