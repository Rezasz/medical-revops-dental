import { Link } from '../../app/router';
import { QUICK_ACTIONS } from './quick';

/** The phone's quick actions, two by two (the desktop leaves them out). */
export function QuickActions() {
  return (
    <div className="today-quick">
      {QUICK_ACTIONS.map((a) =>
        a.to !== null && a.disabled === null ? (
          <Link key={a.key} to={a.to} className="today-quick__btn">
            {a.label}
          </Link>
        ) : (
          <button key={a.key} type="button" className="today-quick__btn" disabled title={a.disabled ?? undefined}>
            <span>{a.label}</span>
            {a.disabled && <span className="muted small">{a.disabled}</span>}
          </button>
        ),
      )}
    </div>
  );
}
