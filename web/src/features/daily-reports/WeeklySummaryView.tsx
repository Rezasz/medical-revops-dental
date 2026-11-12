import type { DailyReport, WeeklyBody } from '@contracts';
import { Delta, FailedSources, KindHeader } from './KindParts';
import { DASH, alsoLines, viaBars, weekWords, weeklyTiles, workflowRows } from './kinds-model';

/** The weekly summary: six tiles with an arrow each against the week before, bookings by source, then each workflow's results. */
export function WeeklySummaryView({ report }: { report: DailyReport }) {
  const body = report.body as WeeklyBody;
  const bars = viaBars(body);
  const workflows = workflowRows(body);
  return (
    <article className="rep-view" aria-label={`${report.name}, ${report.day}`}>
      <KindHeader report={report} extra={weekWords(body.from, body.to)} />
      <FailedSources sources={report.sources} />
      <div className="rep-tiles">
        {weeklyTiles(body).map((t) => (
          <div key={t.id} className="rep-tile">
            <span className="rep-tile__value">{t.value}</span>
            <span className="rep-tile__label">{t.label}</span>
            <span className="kv-vs">
              <Delta change={t.delta} label="Against the week before" /> {t.delta.arrow !== DASH && 'vs the week before'}
            </span>
          </div>
        ))}
      </div>
      <section aria-label="Bookings by source">
        <h4 className="rep-eyebrow">Booked by the assistant, by source</h4>
        {bars.length === 0 ? (
          <p className="rep-none">Nothing booked by the assistant.</p>
        ) : (
          <ul className="kv-bars">
            {bars.map((b) => (
              <li key={b.label} className="kv-bar">
                <span className="kv-bar__label" dir="auto">{b.label}</span>
                <span className="kv-bar__track" aria-hidden="true">
                  <span style={{ width: `${b.width}%` }} />
                </span>
                <span className="kv-bar__count">{b.count}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Workflows">
        <h4 className="rep-eyebrow">Workflows</h4>
        {workflows.length === 0 ? (
          <p className="rep-none">No workflows.</p>
        ) : (
          <table className="kv-table">
            <thead>
              <tr>
                {['Workflow', 'Sent', 'Replied', 'Booked'].map((h) => (
                  <th key={h} scope="col">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {workflows.map((w) => (
                <tr key={w.key}>
                  <td data-label="Workflow" className="kv-table__who" dir="auto">{w.name}</td>
                  <td data-label="Sent">{w.sent}</td>
                  <td data-label="Replied">{w.replied}</td>
                  <td data-label="Booked">{w.booked}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <dl className="rep-lines">
        {alsoLines(body).map((l) => (
          <div key={l.label} className="rep-line">
            <dt>{l.label}</dt>
            <dd>
              {l.text} {l.change && <Delta change={l.change} label="Change over the week" />}
            </dd>
          </div>
        ))}
      </dl>
      <p className="rep-footer">Counts cover Monday to Sunday in practice time. Nothing here contacts a patient.</p>
    </article>
  );
}
