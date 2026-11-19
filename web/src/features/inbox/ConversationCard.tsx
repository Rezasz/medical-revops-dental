import type { InboxItem } from '@contracts';
import { Link } from '../../app/router';
import { Tag } from '../../ui';
import { cardMeta, cardPreview, listTime, promiseChip, socialThread, titleInitials } from './model';

/** Most labels a card shows before "+N". */
const LABELS_SHOWN = 3;

/**
 * One conversation in the list: a link to its thread, with the open one marked. A social thread (FD-77) is titled by its
 * author, with the network and kind ("INSTAGRAM COMMENT") above in place of the channel.
 */
export function ConversationCard({ item, to, selected, now }: { item: InboxItem; to: string; selected: boolean; now: Date }) {
  const promise = promiseChip(item.promise, now);
  const shown = item.labels.slice(0, LABELS_SHOWN);
  const more = item.labels.length - shown.length;
  const preview = cardPreview(item);
  const social = socialThread(item);
  const title = social?.who ?? item.title;
  const meta = social ? [social.where, item.team?.name].filter(Boolean).join(' · ').toUpperCase() : cardMeta(item);
  const hasChips = item.priority === 'urgent' || item.priority === 'high' || promise !== null || item.labels.length > 0;
  return (
    <Link to={to} className="ib-card" aria-current={selected ? 'page' : undefined}>
      <span className="ib-avatar" aria-hidden>
        {titleInitials(title)}
      </span>
      <span className="ib-card__body">
        <span className="ib-card__top">
          <span className="ib-card__meta">{meta}</span>
          <time className="ib-card__time" dateTime={item.last_activity_at}>
            {listTime(item.last_activity_at, now)}
          </time>
        </span>
        <strong className="ib-card__title" dir="auto">
          {title}
        </strong>
        {preview !== null && (
          <span className="ib-card__preview" dir="auto">
            {preview}
          </span>
        )}
        {hasChips && (
          <span className="tags ib-card__chips">
            {item.priority === 'urgent' && <Tag tone="attention">Urgent</Tag>}
            {item.priority === 'high' && <Tag tone="orange">High</Tag>}
            {promise && (
              <span className="ib-promise">
                <Tag tone={promise.tone === 'danger' ? 'attention' : 'muted'}>{promise.text}</Tag>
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
