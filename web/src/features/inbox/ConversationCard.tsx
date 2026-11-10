import type { InboxItem } from '@contracts';
import { Link } from '../../app/router';
import { Tag } from '../../ui';
import { cardMeta, cardPreview, listTime, promiseChip, titleInitials } from './model';

/** Most labels a card shows before "+N". */
const LABELS_SHOWN = 3;

/** One conversation in the list: a link to its thread, with the open one marked. */
export function ConversationCard({ item, to, selected, now }: { item: InboxItem; to: string; selected: boolean; now: Date }) {
  const promise = promiseChip(item.promise, now);
  const shown = item.labels.slice(0, LABELS_SHOWN);
  const more = item.labels.length - shown.length;
  const preview = cardPreview(item);
  const hasChips = item.priority === 'urgent' || item.priority === 'high' || promise !== null || item.labels.length > 0;
  return (
    <Link to={to} className="ib-card" aria-current={selected ? 'page' : undefined}>
      <span className="ib-avatar" aria-hidden>
        {titleInitials(item.title)}
      </span>
      <span className="ib-card__body">
        <span className="ib-card__top">
          <span className="ib-card__meta">{cardMeta(item)}</span>
          <time className="ib-card__time" dateTime={item.last_activity_at}>
            {listTime(item.last_activity_at, now)}
          </time>
        </span>
        <strong className="ib-card__title" dir="auto">
          {item.title}
        </strong>
        {preview !== null && (
          <span className="ib-card__preview" dir="auto">
            {preview}
          </span>
        )}
        {hasChips && (
          <span className="tags ib-card__chips">
            {item.priority === 'urgent' && <Tag tone="red">Urgent</Tag>}
            {item.priority === 'high' && <Tag tone="orange">High</Tag>}
            {promise && (
              <span className="ib-promise">
                <Tag tone={promise.tone === 'danger' ? 'red' : 'muted'}>{promise.text}</Tag>
              </span>
            )}
            {shown.map((l) => (
              <Tag key={l.key} outline>
                <span className={`ib-dot ib-dot--${l.color}`} aria-hidden />
                {l.name}
              </Tag>
            ))}
            {more > 0 && <Tag outline>+{more}</Tag>}
          </span>
        )}
      </span>
    </Link>
  );
}
