import type { CallListItem } from '@contracts';
import { Phone } from 'lucide-react';
import { Link } from '../../app/router';
import { clockTime, initials } from '../../lib/format';
import { Button, Tag } from '../../ui';
import { callName, isLive, outcomeLabel, outcomeTone, rowMeta } from './model';

const TAG_TONE = { success: 'green', accent: 'navy', warn: 'gold', danger: 'red', muted: 'muted' } as const;

/** The outcome pill; Urgent handoff and Missed read in the danger colour (outcomeTone). */
export function OutcomePill({ call }: { call: Pick<CallListItem, 'outcome' | 'state'> }) {
  if (isLive(call)) return <LivePill />;
  return <Tag tone={TAG_TONE[outcomeTone(call.outcome)]}>{outcomeLabel(call.outcome)}</Tag>;
}

/** "Live" with a five-bar waveform; the bars stop under prefers-reduced-motion. */
export function LivePill() {
  return (
    <span className="calls-live" role="status">
      <span className="calls-wave" aria-hidden>
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      Live
    </span>
  );
}

/** A phone row's meta: "In · after hours · Voice agent → Billing · 1:48" (the desk's is the same, without the tag's caps). */
function compactMeta(c: CallListItem): string {
  const m = rowMeta(c);
  const parts = [c.direction === 'inbound' ? 'In' : 'Out', ...(m.tag.includes('AFTER HOURS') ? ['after hours'] : []), m.handler, ...(m.duration ? [m.duration] : [])];
  return parts.join(' · ');
}

function Row({ call, selected }: { call: CallListItem; selected: boolean }) {
  const m = rowMeta(call);
  const known = call.patient_name !== null;
  return (
    <li>
      <Link to={`/calls?id=${call.id}`} className={`calls-row ${selected ? 'calls-row--on' : ''}`} aria-current={selected ? 'true' : undefined}>
        <span className="calls-avatar" aria-hidden>
          {known ? initials(call.patient_name) : <Phone size={15} />}
        </span>
        <span className="calls-row__main">
          <span className="calls-row__top">
            <strong className="calls-row__name">{callName(call)}</strong>
            <span className="calls-dir">{m.tag}</span>
          </span>
          <span className="calls-row__summary" title={call.summary}>{call.summary}</span>
          <span className="calls-row__meta calls-row__meta--full">
            {m.handler}
            {m.duration ? ` · ${m.duration}` : ''}
          </span>
          <span className="calls-row__meta calls-row__meta--compact">{compactMeta(call)}</span>
        </span>
        <span className="calls-row__side">
          <OutcomePill call={call} />
          <time className="calls-row__time" dateTime={call.started_at}>
            {clockTime(call.started_at).toLowerCase()}
          </time>
        </span>
      </Link>
    </li>
  );
}

/** The day's calls, a live one pinned to the top; "Show more" reads the next page. */
export function CallList({ calls, selectedId, hasMore, loadingMore, onMore }: { calls: CallListItem[]; selectedId: number | null; hasMore: boolean; loadingMore: boolean; onMore: () => void }) {
  const ordered = [...calls.filter(isLive), ...calls.filter((c) => !isLive(c))];
  return (
    <div className="calls-list">
      <ul className="calls-list__rows">
        {ordered.map((c) => (
          <Row key={c.id} call={c} selected={c.id === selectedId} />
        ))}
      </ul>
      {hasMore && (
        <div className="calls-list__more">
          <Button variant="secondary" small busy={loadingMore} onClick={onMore}>
            Show more
          </Button>
        </div>
      )}
    </div>
  );
}
