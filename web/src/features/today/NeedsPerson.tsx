import type { TodayResponse } from '@contracts';
import { Link } from '../../app/router';
import { Avatar, Card, Empty } from '../../ui';
import { countdown, needsClock, needsHeading } from './model';

/** A title with no letters (a number shown as the title) reads '#', as in the inbox (titleInitials), not '(6'. */
const avatarName = (title: string): string => (/\p{L}/u.test(title) ? title : '#');

/** "{reason} → {team}"; either part may be missing. */
const routeLine = (reason: string | null, team: string | null): string | null =>
  reason && team ? `${reason} → ${team}` : (reason ?? team);

/**
 * The hand-offs waiting on staff, each with its reply-time clock. `nowMs` is the server's time now (lib/clock.ts); a row
 * the greeting counted as new (`newIds`) carries a dot.
 */
export function NeedsPerson({ today, nowMs, newIds }: { today: TodayResponse; nowMs: number; newIds: ReadonlySet<number> }) {
  const clock = needsClock(today, nowMs);
  const more = today.needs.total - today.needs.items.length;
  return (
    <Card
      className="today-card today-needs"
      title={
        <div className="today-card__head">
          <h2>Needs a person</h2>
          <p className="muted small">{needsHeading(today.office.state)}</p>
        </div>
      }
      action={
        <Link to="/inbox" className="today-card__more">
          View all
        </Link>
      }
    >
      {today.needs.items.length === 0 ? (
        <Empty>Nothing needs a person right now.</Empty>
      ) : (
        <ul className="today-list">
          {today.needs.items.map((n) => {
            const chip = countdown(n.promise, clock);
            const route = routeLine(n.reason, n.team?.name ?? null);
            return (
              <li key={n.conversation_id}>
                <Link to={`/inbox/${n.conversation_id}`} className="today-need">
                  <Avatar name={avatarName(n.title)} size={34} />
                  <span className="today-need__text">
                    <span className="today-need__top">
                      {newIds.has(n.conversation_id) && <span className="today-dot" role="img" aria-label="New since the office closed" />}
                      <strong dir="auto">{n.title}</strong>
                      {route && <span className="muted small">{route}</span>}
                    </span>
                    <span className="today-need__preview" dir="auto" title={n.preview}>
                      {n.preview}
                    </span>
                  </span>
                  <span className={`today-chip today-chip--${chip.tone}`}>{chip.text}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {more > 0 && <p className="muted small today-card__foot">And {more} more in the inbox.</p>}
    </Card>
  );
}
