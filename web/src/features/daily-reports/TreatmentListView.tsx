import type { DailyReport, TreatmentListBody } from '@contracts';
import { serverNowMs } from '../../lib/clock';
import { Chip, FailedSources, KindHeader, Patient } from './KindParts';
import { DASH, funnelCells, priorityTiles, shownNote, treatmentRows } from './kinds-model';

/** The treatment list of one day: three priority tiles, the 90-day funnel, then a row per plan (cards on a phone). */
export function TreatmentListView({ report }: { report: DailyReport }) {
  const body = report.body as TreatmentListBody;
  const rows = treatmentRows(body, serverNowMs());
  const note = shownNote(body);
  return (
    <article className="rep-view" aria-label={`${report.name}, ${report.day}`}>
      <KindHeader report={report} />
      <FailedSources sources={report.sources} />
      <div className="rep-tiles">
        {priorityTiles(body).map((t) => (
          <div key={t.priority} className="rep-tile">
            <span className="rep-tile__value">{t.plans}</span>
            <span className="rep-tile__label">
              <Chip tone={t.priority}>{t.priority}</Chip> plans · {t.value}
            </span>
          </div>
        ))}
      </div>
      <section aria-label="Acceptance funnel, last 90 days">
        <h4 className="rep-eyebrow">Acceptance funnel · 90 days</h4>
        <ol className="kv-funnel">
          {funnelCells(body.funnel).map((c) => (
            <li key={c.key} className="kv-funnel__cell">
              <span className="kv-funnel__count">{c.count}</span>
              <span className="kv-funnel__bar" aria-hidden="true">
                <span style={{ width: `${c.width}%` }} />
              </span>
              <span className="kv-funnel__label">{c.label}</span>
            </li>
          ))}
        </ol>
      </section>
      {rows.length === 0 ? (
        <p className="rep-none">No open treatment plans.</p>
      ) : (
        <table className="kv-table">
          <thead>
            <tr>
              {['Priority', 'Patient', 'Items', 'Value', 'Plan age', 'Next visit', 'Reason', 'Follow-up', 'Last contact'].map((h) => (
                <th key={h} scope="col">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.plan_id}>
                <td data-label="Priority"><Chip tone={r.priority}>{r.priority}</Chip></td>
                <td data-label="Patient" className="kv-table__who"><Patient id={r.patient_id} name={r.who} /></td>
                <td data-label="Items">{r.items}</td>
                <td data-label="Value">{r.value}</td>
                <td data-label="Plan age">{r.age}</td>
                <td data-label="Next visit">{r.next_visit}</td>
                <td data-label="Reason">{r.reason}</td>
                <td data-label="Follow-up">{r.in_workflow ? <Chip tone="info">In follow-up</Chip> : DASH}</td>
                <td data-label="Last contact">{r.last_contact}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {note && <p className="rep-more">{note}</p>}
      <p className="rep-footer">No patient is contacted from this list. {report.team?.name ?? 'The front office'} decides who to call.</p>
    </article>
  );
}
