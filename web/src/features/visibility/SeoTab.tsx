import { FileText, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { Link } from '../../app/router';
import { useSession } from '../../app/session';
import { practiceToday } from '../../lib/format';
import { Button, Empty, Notice, Spinner } from '../../ui';
import { visibilityStore, useVisibility, type VisibilityStore } from './api';
import { compactItems, failureCode, footerText, NEW_ARTICLE_HREF, NO_CONNECTOR_COPY, NOT_SYNCED_COPY, tileOrder, visibilityErrorText } from './model';
import { Queue } from './Queue';
import { Questions } from './Questions';
import { Delta, ScoreTile } from './ScoreTile';
import '../campaigns/campaigns.css';

const useAdmin = (): boolean => {
  const { me } = useSession();
  return me !== null && navRoleOf(me.user) === 'admin';
};

/**
 * The SEO·GEO·AEO·AIO tab (plan FD-74, spec §6.9): the four scores, the tracked patient questions and the content queue.
 * With no provider connected it is an Empty; before the first sync it says so.
 */
export function SeoTab({ store = visibilityStore }: { store?: VisibilityStore }) {
  const admin = useAdmin();
  const { view, failed } = useVisibility(store);

  if (view === null) return failed ? <Notice tone="error">Search visibility could not load.</Notice> : <Spinner />;
  if (!view.connector && view.as_of === null) return <Empty>{NO_CONNECTOR_COPY}</Empty>;

  return (
    <div className="vis">
      {!view.connector && <Notice tone="warn">No search-visibility provider is connected. These figures are from the last sync.</Notice>}
      {failed && <Notice tone="warn">Search visibility could not refresh. Showing the last answer.</Notice>}
      {view.error !== null && <Notice tone="warn">The last refresh failed ({view.error}). Showing the data from the last good read.</Notice>}
      {view.as_of === null ? (
        <Empty>{NOT_SYNCED_COPY}</Empty>
      ) : (
        <>
          <div className="vis-tiles">
            {tileOrder(view.scores).map((s) => (
              <ScoreTile key={s.key} score={s} featured={s.key === 'answers_owned'} />
            ))}
          </div>
          <Questions
            questions={view.questions}
            admin={admin}
            onAdd={async (query) => store.apply(await store.client.add(query))}
            onRemove={async (id) => store.apply(await store.client.remove(id))}
          />
          <section className="vis-section" aria-labelledby="vis-c-title">
            <div className="vis-section__head">
              <h2 className="section-label" id="vis-c-title">
                Content queue
              </h2>
              <Link to={NEW_ARTICLE_HREF} className="btn btn--secondary btn--small">
                <FileText size={14} aria-hidden />
                New article
              </Link>
            </div>
            {view.queue.length === 0 ? <p className="muted">Nothing is waiting. Write an article for the questions above.</p> : <Queue items={view.queue} />}
          </section>
          <p className="vis-foot small muted">{footerText(view.as_of, practiceToday())}</p>
        </>
      )}
    </div>
  );
}

/** The header's button, for admins: read the provider now. It answers the whole view, which the tab then shows. */
export function SeoActions({ store = visibilityStore }: { store?: VisibilityStore }) {
  const admin = useAdmin();
  const { view } = useVisibility(store);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!admin) return null;

  const refresh = async (): Promise<void> => {
    setBusy(true);
    setNote(null);
    try {
      store.apply(await store.client.refresh());
    } catch (err) {
      console.warn('visibility refresh failed', failureCode(err));
      setNote(visibilityErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vis-actions">
      <Button variant="secondary" busy={busy} disabled={view !== null && !view.connector} onClick={() => void refresh()}>
        <RefreshCw size={16} aria-hidden />
        Refresh now
      </Button>
      {note && (
        <p className="vis-actions__note small muted" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** The phone overview card: the four values with their arrows. */
export function SeoCompact({ store = visibilityStore }: { store?: VisibilityStore }) {
  const { view } = useVisibility(store);
  if (view === null) return <Spinner />;
  if (!view.connector && view.as_of === null) return <p className="muted">{NO_CONNECTOR_COPY}</p>;
  if (view.as_of === null) return <p className="muted">Not synced yet.</p>;
  return (
    <dl className="vis-compact">
      {compactItems(tileOrder(view.scores)).map((c) => (
        <div key={c.key} className="vis-compact__item">
          <dt>{c.label}</dt>
          <dd>
            <span className="vis-compact__value">{c.value}</span>
            <Delta view={c.delta} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
