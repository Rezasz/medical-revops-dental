import type { ContentItem } from '@contracts';
import { statusPill, TAG_LABELS, TYPE_LABELS } from '../content/model';
import { Link } from '../../app/router';
import { queueHref } from './model';

/**
 * FD-75's items tagged for search, as compact cards: the type, the tag chips, the title and the status pill. Each opens
 * its item in the Content page.
 */
export function Queue({ items }: { items: readonly ContentItem[] }) {
  return (
    <ul className="vis-queue" aria-label="Content queue">
      {items.map((i) => {
        const pill = statusPill(i.status);
        return (
          <li key={i.id} className="vis-qcard">
            <Link to={queueHref(i)} className="vis-qcard__link">
              <span className="vis-qcard__top">
                <span className="vis-qcard__type">{TYPE_LABELS[i.type]}</span>
                <span className={`vis-pill vis-pill--${pill.tone}`}>{pill.label}</span>
              </span>
              <span className="vis-qcard__title" dir="auto">
                {i.title}
              </span>
            </Link>
            {i.tags.length > 0 && (
              <ul className="vis-qcard__tags" aria-label="Tags">
                {i.tags.map((t) => (
                  <li key={t} className="vis-tag">
                    {TAG_LABELS[t]}
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
