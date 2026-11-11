import type { PlaygroundTurn } from '@contracts';
import { Clock } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Link } from '../../app/router';
import { Tag } from '../../ui';
import { OUTCOME_LABELS, STEP_LABELS } from './labels';
import { detailText, isDryAction, knowledgeDocs, summarize, timeline, traceHeader } from './trace';

export const TRACE_EMPTY = 'Send a message to see which scenario matched, which guardrail fired and which practice-system actions ran.';

/**
 * One turn's trace: the header (outcome, the matched scenario with its confidence and reason, policy and language,
 * latency and tokens), then the steps in order, each with its bar on the turn's timeline and its detail as returned.
 */
export function Trace({ turn, patientName, titles = {} }: { turn: PlaygroundTurn | null; patientName: string | null; titles?: Record<string, string> }) {
  if (!turn) return <p className="pg-trace__empty">{TRACE_EMPTY}</p>;
  const head = traceHeader(turn, titles);
  const outcome = OUTCOME_LABELS[head.outcome];
  return (
    <div className="pg-trace">
      <div className="pg-trace__head">
        <div className="pg-trace__badges">
          <Tag tone={outcome.tone}>{outcome.label}</Tag>
          {head.policy && <Tag tone="navy">Policy: {head.policy}</Tag>}
          {head.language && <Tag tone="muted">{head.language.toUpperCase()}</Tag>}
        </div>
        <p className="pg-trace__scenario">
          <strong>{head.scenario ?? 'No scenario matched'}</strong>
          {head.confidence && <span className="muted"> · {head.confidence} confidence</span>}
        </p>
        {head.reason && (
          <p className="pg-trace__reason" dir="auto">
            {head.reason}
          </p>
        )}
        <p className="pg-trace__facts">
          <Clock size={13} aria-hidden />
          {head.latency}
          {head.tokens && <span> · {head.tokens} tokens</span>}
        </p>
      </div>
      <ol className="pg-steps">
        {timeline(turn).map((row) => {
          const { label, icon: Icon } = STEP_LABELS[row.step.kind];
          const docs = knowledgeDocs(row.step);
          return (
            <li key={row.index} className={`pg-step pg-step--${row.step.kind}`} style={{ '--i': row.index } as CSSProperties}>
              <span className="pg-step__icon" aria-hidden>
                <Icon size={14} />
              </span>
              <details className="pg-step__body">
                <summary>
                  <span className="pg-step__label">{label}</span>
                  <span className="pg-step__line" dir="auto">
                    {summarize(row.step, { patientName })}
                  </span>
                  {isDryAction(row.step) && <Tag tone="teal">dry run</Tag>}
                  <span className="pg-step__ms">{row.from_ms} ms</span>
                </summary>
                <pre className="pg-step__detail">{detailText(row.step)}</pre>
                {docs.length > 0 && (
                  <p className="small muted">
                    Read from:{' '}
                    {docs.map((d, i) => (
                      <span key={d.id}>
                        {i > 0 && ', '}
                        <Link to={`/assistant/knowledge/${d.id}`} dir="auto">
                          {d.title}
                        </Link>
                      </span>
                    ))}
                  </p>
                )}
              </details>
              <span className="pg-step__bar" aria-hidden>
                <span style={{ left: `${row.start_pct}%`, width: `${row.width_pct}%` }} />
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
