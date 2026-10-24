import type { AgentCardData } from '@contracts';
import { Link } from '../../app/router';
import { duration } from '../../lib/format';
import { Avatar, Card } from '../../ui';
import { AssignedColumns, CloseRing } from './charts';
import { useLoadAnimation } from './motion';

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'orange' }) {
  return (
    <div className="rep-stat">
      <span className="rep-stat__label">{label}</span>
      <span className={`rep-stat__value ${tone === 'orange' ? 'rep-stat__value--orange' : ''}`}>{value}</span>
    </div>
  );
}

/** The agent's performance card. `animate` lets a parent that already played its load animation turn it off. */
export function AgentCard({ data, leadsLink, animate }: { data: AgentCardData; leadsLink?: string; animate?: boolean }) {
  const own = useLoadAnimation(true);
  const play = animate ?? own;
  return (
    <Card className="rep-agent">
      <div className="rep-agent__head">
        <Avatar name={data.name} />
        <div>
          <h3>{data.name}</h3>
          <span className="muted small">
            {data.assigned} assigned · {data.open} open
          </span>
        </div>
      </div>

      <div className="rep-agent__body">
        <CloseRing rate={data.close_rate} animate={play} />
        <div className="rep-agent__stats">
          <Stat label="Time to first call" value={duration(data.median_handover_to_contacted_s)} />
          <Stat
            label="Oldest waiting"
            value={data.oldest_uncontacted_age_s === null ? 'None' : duration(data.oldest_uncontacted_age_s)}
            tone={data.oldest_uncontacted_age_s !== null && data.oldest_uncontacted_age_s > 3600 ? 'orange' : undefined}
          />
        </div>
      </div>

      <dl className="rep-counts">
        <div><dt>Contacted</dt><dd>{data.contacted}</dd></div>
        <div><dt>Viewing</dt><dd>{data.viewing}</dd></div>
        <div><dt>Won</dt><dd>{data.won}</dd></div>
        <div><dt>Lost</dt><dd>{data.lost}</dd></div>
      </dl>

      <div>
        <span className="rep-stat__label">Leads per day</span>
        <AssignedColumns data={data.per_day} animate={play} />
      </div>

      {leadsLink && (
        <Link to={leadsLink} className="rep-agent__link">
          View leads
        </Link>
      )}
    </Card>
  );
}
