import type { TodayGreeting } from '@contracts';
import { Link } from '../../app/router';
import { chipLine, olderLine } from './model';

/** The items that began since the office closed, in time order, each opening its conversation; they slide in 120 ms apart. */
export function SinceYouLeft({ greeting }: { greeting: TodayGreeting }) {
  if (greeting.new_total === 0) return null;
  const older = olderLine(greeting.older_open);
  const unseen = greeting.new_total - greeting.new_items.length;
  return (
    <nav className="today-since" aria-label="Since you left">
      {greeting.new_items.map((item, i) => (
        <Link key={`${item.kind}:${item.conversation_id}`} to={`/inbox/${item.conversation_id}`} className="today-since__chip" style={{ animationDelay: `${i * 120}ms` }} dir="auto">
          {chipLine(item, i)}
        </Link>
      ))}
      {unseen > 0 && <span className="today-since__more muted small">+ {unseen} more</span>}
      {older && (
        <Link to="/inbox" className="today-since__older">
          {older}
        </Link>
      )}
    </nav>
  );
}
