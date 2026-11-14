import { Link } from '../../app/router';
import { QUICK_ACTIONS, type QuickAction } from './quick';

function Face({ a }: { a: QuickAction }) {
  return (
    <>
      <span className="today-quick__label">{a.label}</span>
      <span className="today-quick__sub muted small" title={a.sub}>{a.sub}</span>
    </>
  );
}

/** The phone's quick actions, two by two (the desktop leaves them out). */
export function QuickActions() {
  return (
    <div className="today-quick">
      {QUICK_ACTIONS.map((a) =>
        a.to !== null && a.disabled === null ? (
          <Link key={a.key} to={a.to} className="today-quick__btn">
            <Face a={a} />
          </Link>
        ) : (
          <button key={a.key} type="button" className="today-quick__btn" disabled title={a.disabled ?? undefined}>
            <Face a={a} />
            {a.disabled && <span className="muted small">{a.disabled}</span>}
          </button>
        ),
      )}
    </div>
  );
}
