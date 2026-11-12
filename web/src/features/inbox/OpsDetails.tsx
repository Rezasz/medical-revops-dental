import { fullTime } from '../../lib/format';
import { ExceptionCard } from '../exceptions/ExceptionCard';
import { isExceptionItem } from '../exceptions/model';
import { payloadRows } from './actions-model';

/**
 * An operations item's details: its title, what it is, when it was created, then its payload as rows (`payloadRows`), or
 * the payload's JSON in a <pre> when its shape is too deep for rows. Every value renders as text. An item of an exception
 * check (an `ops_type` that starts `exc_`, FD-54) shows that check's card in place of the payload's rows.
 */
export function OpsDetails({ item, createdAt }: {
  item: { id: number; ops_type: string | null; title: string; team: { name: string } | null; payload: unknown };
  /** the thread's first entry, once the whole thread is loaded; null before */
  createdAt: string | null;
}) {
  const rows = payloadRows(item.payload);
  return (
    <div className="ib-ops">
      <h3 className="ib-ops__title" dir="auto">
        {item.title}
      </h3>
      <dl className="panel-list">
        <div className="panel-row">
          <dt>Type</dt>
          <dd>{['Operations', item.team?.name].filter(Boolean).join(' · ')}</dd>
        </div>
        {createdAt && (
          <div className="panel-row">
            <dt>Created</dt>
            <dd>{fullTime(createdAt)}</dd>
          </div>
        )}
      </dl>
      {isExceptionItem(item.ops_type) ? (
        <ExceptionCard key={item.id} id={item.id} />
      ) : (
        <>
          <h4 className="section-label">Details</h4>
          {rows === null ? (
            <pre className="ib-ops__json">{JSON.stringify(item.payload, null, 2)}</pre>
          ) : rows.length === 0 ? (
            <p className="small muted">No details.</p>
          ) : (
            <dl className="panel-list">
              {rows.map((r) => (
                <div key={r.label} className="panel-row">
                  <dt>{r.label}</dt>
                  <dd dir="auto">
                    {Array.isArray(r.value) ? (
                      <ul className="ib-ops__list">
                        {r.value.map((v, i) => (
                          <li key={i}>{v}</li>
                        ))}
                      </ul>
                    ) : (
                      r.value
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </>
      )}
    </div>
  );
}
