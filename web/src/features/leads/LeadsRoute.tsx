import { TopbarInline } from '../../app/Shell';
import { DESK_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Empty } from '../../ui';
import { LeadDetailPage } from './LeadDetailPage';
import { LeadsPage } from './LeadsPage';

/** Phone: the list and a lead are separate pages. Desktop: the list stays on the left and the lead opens beside it. */
export function LeadsRoute({ id }: { id?: number }) {
  const split = useMediaQuery(DESK_SPLIT_QUERY);
  if (!split) return id ? <LeadDetailPage id={id} /> : <LeadsPage />;
  return (
    <div className="leads-desk">
      <div className="leads-desk__list">
        <LeadsPage selectedId={id} />
      </div>
      <div className="leads-desk__detail">
        {id ? (
          <TopbarInline>
            <LeadDetailPage key={id} id={id} />
          </TopbarInline>
        ) : (
          <Empty>Choose a lead on the left to open the conversation.</Empty>
        )}
      </div>
    </div>
  );
}
