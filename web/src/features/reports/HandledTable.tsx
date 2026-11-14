import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { sessionView, useSession } from '../../app/session';
import { api } from '../../lib/api';
import { satisfactionTitle, surveyHint } from '../settings/survey-model';
import { handledRows, type HandledView } from './model';
import type { HandledRow } from '@contracts';

const C = 2 * Math.PI * 9;

/** A small ring with the kept share inside the arc; "—" shows no ring. */
function KeptRing({ percent }: { percent: number | null }) {
  if (percent === null) return null;
  return (
    <svg className="rpt-kept__ring" viewBox="0 0 24 24" width="22" height="22" aria-hidden>
      <circle cx="12" cy="12" r="9" fill="none" strokeWidth="3" className="rpt-kept__track" />
      <circle cx="12" cy="12" r="9" fill="none" strokeWidth="3" className="rpt-kept__arc" strokeDasharray={`${(percent / 100) * C} ${C}`} transform="rotate(-90 12 12)" strokeLinecap="round" />
    </svg>
  );
}

function Mark({ row }: { row: HandledView }) {
  if (row.kind === 'assistant') return <Sparkles size={14} strokeWidth={2.4} className="rpt-mark rpt-mark--assistant" aria-hidden />;
  return <span className="rpt-mark rpt-dotmark" style={row.color === null ? undefined : { background: row.color }} aria-hidden />;
}

/** The Assistant, each team and Unrouted: conversations with a proportion bar, first reply, promise kept and satisfaction. Cards below 768 px. */
export function HandledTable({ rows }: { rows: readonly HandledRow[] }) {
  const views = handledRows(rows);
  const { me } = useSession();
  const role = me === null ? null : sessionView(me).role;
  // Whether the survey is on, read once for an admin: staff would get 403, and a failed read shows no link.
  const [surveyOn, setSurveyOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (role !== 'admin') return;
    let alive = true;
    api('GET /api/survey/settings').then(
      (res) => {
        if (alive) setSurveyOn(res.settings.enabled);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [role]);
  return (
    <section className="rpt-card rpt-handled">
      <header className="rpt-card__head">
        <h3 className="rpt-card__title">Handled by</h3>
      </header>
      <table className="rpt-table">
        <thead>
          <tr>
            <th scope="col">Handled by</th>
            <th scope="col">Conversations</th>
            <th scope="col">First reply</th>
            <th scope="col">Promise kept</th>
            <th scope="col">Satisfaction</th>
          </tr>
        </thead>
        <tbody>
          {views.map((v, i) => (
            <tr key={v.key}>
              <th scope="row" className="rpt-table__who">
                <span className="rpt-who">
                  <Mark row={v} />
                  {v.label}
                </span>
              </th>
              <td data-label="Conversations">
                <span className="rpt-conv">
                  <span className="rpt-conv__n">{v.conversations}</span>
                  <span className="rpt-bar" aria-hidden>
                    <span className="rpt-bar__fill" style={{ width: `${v.barPct}%` }} />
                  </span>
                </span>
              </td>
              <td data-label="First reply">{v.reply}</td>
              <td data-label="Promise kept">
                <span className="rpt-kept">
                  <KeptRing percent={v.kept} />
                  {v.keptText}
                </span>
              </td>
              <td data-label="Satisfaction" title={satisfactionTitle(rows[i]?.satisfaction ?? null)}>
                {v.satisfaction}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {role !== null && surveyHint({ role, enabled: surveyOn }) && (
        <p className="small">
          <Link to="/settings">Turn on the survey</Link>
        </p>
      )}
    </section>
  );
}
