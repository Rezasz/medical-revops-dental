import type { ArAgingBody, DailyReport } from '@contracts';
import { Chip, Delta, FailedSources, KindHeader, Patient } from './KindParts';
import { DASH, arSegments, moneyShort, oldestRows } from './kinds-model';

/** AR aging of one day: the four buckets as one stacked bar with amounts, accounts and change, then the oldest accounts. */
export function ArAgingView({ report }: { report: DailyReport }) {
  const body = report.body as ArAgingBody;
  const segments = arSegments(body);
  const oldest = oldestRows(body);
  return (
    <article className="rep-view" aria-label={`${report.name}, ${report.day}`}>
      <KindHeader report={report} />
      <FailedSources sources={report.sources} />
      <div className="rep-tiles kv-tiles--one">
        <div className="rep-tile">
          <span className="rep-tile__value">{moneyShort(body.total_cents)}</span>
          <span className="rep-tile__label">Open balances · as of {body.as_of}</span>
        </div>
      </div>
      <section aria-label="Balances by age">
        <h4 className="rep-eyebrow">By age of the balance</h4>
        <div className="kv-stack" role="img" aria-label={`Balances by age: ${segments.map((s) => `${s.label} days ${s.money}`).join(', ')}`}>
          {segments.map((s) => (
            <span key={s.bucket} className={`kv-stack__seg kv-seg--${s.bucket}`} style={{ width: `${s.share}%` }} />
          ))}
        </div>
        <ul className="kv-buckets">
          {segments.map((s) => (
            <li key={s.bucket} className="kv-bucket">
              <span className={`kv-swatch kv-seg--${s.bucket}`} aria-hidden="true" />
              <span className="kv-bucket__label">{s.label} days</span>
              <span className="kv-bucket__money">{s.money}</span>
              <span className="kv-bucket__accounts">{s.accounts}</span>
              <Delta change={s.change} label="Change since last week" />
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Oldest accounts">
        <h4 className="rep-eyebrow">Oldest accounts</h4>
        {oldest.length === 0 ? (
          <p className="rep-none">No open balances.</p>
        ) : (
          <table className="kv-table">
            <thead>
              <tr>
                {['Patient', 'Owed', 'Past 90 days', 'Reminders'].map((h) => (
                  <th key={h} scope="col">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {oldest.map((o) => (
                <tr key={o.patient_id}>
                  <td data-label="Patient" className="kv-table__who"><Patient id={o.patient_id} name={o.who} /></td>
                  <td data-label="Owed">{o.total}</td>
                  <td data-label="Past 90 days">{o.d90_plus}</td>
                  <td data-label="Reminders">{o.in_workflow ? <Chip tone="info">In reminders</Chip> : DASH}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className="rep-footer">Amounts are for staff. No patient is contacted from this report. Change is against the report a week before.</p>
    </article>
  );
}
