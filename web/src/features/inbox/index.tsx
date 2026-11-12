import { useEffect, useRef, useState } from 'react';
import { navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { serverNow } from '../../lib/clock';
import { INBOX_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Empty, Notice } from '../../ui';
import { InboxList, useInboxList } from './InboxList';
import { inboxQueryFromSearch, inboxReadOnly, searchFromInboxQuery, type InboxQuery } from './model';
import { Thread } from './Thread';
import './inbox.css';

const CLOCK_MS = 30_000;
const RECORD_KEY = 'revops.inbox.record';

/** Whether the record pane is open, remembered per browser. Storage can throw (private windows, blocked site data). */
function useRecordPane(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(RECORD_KEY) === 'open';
    } catch {
      return false;
    }
  });
  const set = (next: boolean) => {
    setOpen(next);
    try {
      window.localStorage.setItem(RECORD_KEY, next ? 'open' : 'closed');
    } catch {
      // The choice then lasts until the page closes.
    }
  };
  return [open, set];
}

/** The time the screen reads "9m" and "Today" against, moved on every half minute. */
function useNow(ms: number): Date {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const t = setInterval(() => setNow(serverNow()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * The inbox (spec G1, §6.13). From 768px the list and the open thread sit side by side; below it `/inbox` is the list
 * and `/inbox/:id` the thread alone. The list's query lives in the URL and every link between the two carries it.
 */
export function InboxRoute({ id }: { id?: string }) {
  const { me } = useSession();
  // The break-glass owner reads and never writes (consultant Q2).
  const readOnly = me ? inboxReadOnly(me.user) : false;
  const query = inboxQueryFromSearch(useSearch(), readOnly);
  const split = useMediaQuery(INBOX_SPLIT_QUERY);
  const now = useNow(CLOCK_MS);
  const list = useInboxList(query);
  // Kept here, not in the list, so it survives the list leaving the screen while a thread is open (phones).
  const scrollMemo = useRef(0);
  const [recordPane, setRecordPane] = useRecordPane();
  const meId = me?.user.kind === 'staff' ? me.user.staff_id : null;

  const linkSearch = searchFromInboxQuery(query, readOnly);
  const go = (next: InboxQuery, replace = false) => navigate(`${id ? `/inbox/${id}` : '/inbox'}${searchFromInboxQuery(next, readOnly)}`, { replace, keepScroll: true });

  return (
    <div className={`inbox ${split ? 'inbox--split' : ''}`}>
      {readOnly && (
        <div className="inbox__notice">
          <Notice>Break-glass access: read only. Each conversation you open is recorded in the audit log.</Notice>
        </div>
      )}
      <div className="inbox__panes">
        {(split || !id) && <InboxList query={query} readOnly={readOnly} list={list} selectedId={id ?? null} now={now} linkSearch={linkSearch} onQuery={go} scrollMemo={scrollMemo} />}
        {id ? (
          <Thread
            key={id}
            id={id}
            backTo={`/inbox${linkSearch}`}
            split={split}
            readOnly={readOnly}
            meId={meId}
            now={now}
            onChanged={list.reload}
            recordPane={recordPane}
            onRecordPane={setRecordPane}
          />
        ) : (
          split && (
            <section className="ib-thread ib-thread--empty">
              <Empty>
                <p>Pick a conversation</p>
              </Empty>
            </section>
          )
        )}
      </div>
    </div>
  );
}
