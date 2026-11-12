import type { TodayResponse } from '@contracts';
import { Link } from '../../app/router';
import { Card } from '../../ui';
import { clockTime } from '../../lib/format';

/** The other reports prepared this morning: the name, the counts-only line and the time in practice time. Nothing when there are none. */
export function MorningReports({ reports }: { reports: TodayResponse['reports'] }) {
  if (reports.length === 0) return null;
  return (
    <Card className="today-card today-reports" title={<h2>Reports this morning</h2>}>
      <ul className="today-list">
        {reports.map((r) => (
          <li key={r.key}>
            <Link to={`/workflows/${r.key}`} className="today-report">
              <span className="today-report__text">
                <strong dir="auto">{r.name}</strong>
                <span className="muted small" dir="auto">
                  {r.line}
                </span>
              </span>
              <span className="today-mono muted">{clockTime(r.prepared_at)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
