import type { PresenceRow } from '@contracts';
import { Avatar } from '../../ui';
import { onlineHeading, stateLabel } from './model';

const subLine = (r: PresenceRow): string => [r.title, ...r.teams].filter((p): p is string => p !== null && p !== '').join(' · ');

/** Active staff with a presence ring (success, warning or muted), their title and teams, and their state. The owner is never listed. */
export function WhoOnline({ rows }: { rows: readonly PresenceRow[] }) {
  return (
    <section className="rpt-card rpt-online">
      <header className="rpt-card__head">
        <h3 className="rpt-card__title">Who's online</h3>
        <span className="rpt-card__meta">{onlineHeading(rows)}</span>
      </header>
      {rows.length === 0 ? (
        <p className="rpt-muted">No staff are set up yet.</p>
      ) : (
        <ul className="rpt-people">
          {rows.map((r) => (
            <li key={r.staff_id} className="rpt-person">
              <span className={`rpt-ring rpt-ring--${r.state}`}>
                <Avatar name={r.name} size={34} />
              </span>
              <span className="rpt-person__text">
                <b className="rpt-person__name">{r.name}</b>
                <span className="rpt-person__sub" title={subLine(r)}>
                  {subLine(r)}
                </span>
              </span>
              <span className={`rpt-state rpt-state--${r.state}`}>{stateLabel(r.state)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
