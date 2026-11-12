import type { TodayResponse } from '@contracts';
import { Link } from '../../app/router';
import { Card, Empty } from '../../ui';
import { bookingLine, sinceLabel } from './model';

/** What the assistant and the workflows booked since the last closing, newest first; a row opens its conversation. */
export function Booked({ today }: { today: TodayResponse }) {
  return (
    <Card className="today-card today-booked" title={<h2>Booked by your assistant</h2>}>
      {today.booked.items.length === 0 ? (
        <Empty>Nothing booked since {sinceLabel(today.since, today.now)}.</Empty>
      ) : (
        <ul className="today-list">
          {today.booked.items.map((b, i) => {
            const line = bookingLine(b);
            return (
              <li key={`${b.conversation_id}:${b.at}:${i}`}>
                <Link to={`/inbox/${b.conversation_id}`} className="today-booking">
                  <span className="today-booking__text">
                    <strong dir="auto">{line.who}</strong> · {line.what}
                  </span>
                  {line.meta && <span className="today-mono muted">{line.meta}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
