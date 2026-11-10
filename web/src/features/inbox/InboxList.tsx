import type { InboxItem, InboxView } from '@contracts';
import { Search, SlidersHorizontal } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { ApiError, api } from '../../lib/api';
import { usePolling } from '../../lib/usePolling';
import { Button, Empty, Notice, Select, Spinner } from '../../ui';
import { ConversationCard } from './ConversationCard';
import {
  activeFilters,
  inboxTabs,
  listAfter,
  listRequest,
  type InboxQuery,
  type ListStep,
  type ListWindow,
} from './model';

const POLL_MS = 10_000;
const SEARCH_PAUSE_MS = 300;
/** A search shorter than this is not sent. */
const SEARCH_MIN = 2;

type Counts = Record<InboxView, number>;
interface Snapshot {
  /** the query this window answers: an answer for an older query is never shown */
  key: string;
  win: ListWindow;
  counts: Counts;
}

export interface InboxListState {
  items: InboxItem[];
  counts: Counts | null;
  /** the first page is on its way */
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  showMore: () => void;
  /** after a change to a conversation: starts again from the first page */
  reload: () => void;
}

const keyOf = (q: InboxQuery) => JSON.stringify([q.view, q.status, q.kind, q.team, q.label, q.q.trim()]);

function fetchList(q: InboxQuery, req: { cursor: string | null; limit: number }) {
  const term = q.q.trim();
  return api('GET /api/inbox', {
    query: {
      view: q.view,
      status: q.status,
      kind: q.kind ?? undefined,
      team: q.team ?? undefined,
      label: q.label ?? undefined,
      q: term.length >= SEARCH_MIN ? term : undefined,
      cursor: req.cursor ?? undefined,
      limit: req.limit,
    },
  });
}

/**
 * The list for a query: the first page, "Load more" after it, and a re-read from the start every 10 s while the tab is
 * visible. Appended pages are de-duplicated by conversation id (the cursor freezes each row's activity and promise,
 * not its priority, status or assignee), and a change to a conversation reloads from the first page (model.ts).
 */
export function useInboxList(query: InboxQuery): InboxListState {
  const key = keyOf(query);
  const keyRef = useRef(key);
  keyRef.current = key;
  const queryRef = useRef(query);
  queryRef.current = query;
  const snapshot = useRef<Snapshot | null>(null);
  const reloadAsked = useRef(false);
  const lastCounts = useRef<Counts | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  const poll = usePolling<Snapshot | null>(
    async () => {
      const step: ListStep = reloadAsked.current ? 'edit' : 'poll';
      reloadAsked.current = false;
      const mine = snapshot.current?.key === key ? snapshot.current.win : null;
      const req = listRequest(mine, step);
      const res = await fetchList(queryRef.current, req);
      // The query moved on while this was in flight: its answer is not for the list on screen.
      if (keyRef.current !== key) return snapshot.current;
      // "Load more" may have added pages meanwhile: the answer merges into what is there now.
      const now = snapshot.current?.key === key ? snapshot.current.win : null;
      return { key, win: listAfter(now, step, res, req.limit), counts: res.counts };
    },
    [key],
    POLL_MS,
  );
  const current = poll.data?.key === key ? poll.data : null;
  snapshot.current = poll.data;
  if (current) lastCounts.current = current.counts;

  const reload = () => {
    reloadAsked.current = true;
    void poll.refresh();
  };

  const showMore = () => {
    if (!current?.win.next || loadingMore) return;
    const req = listRequest(current.win, 'more');
    setLoadingMore(true);
    setMoreError(null);
    fetchList(query, req).then(
      (res) => {
        poll.set((prev) => (prev && prev.key === key ? { key, win: listAfter(prev.win, 'more', res, req.limit), counts: res.counts } : prev));
        setLoadingMore(false);
      },
      (err: unknown) => {
        setLoadingMore(false);
        // The cursor no longer names a row (it left the list): start over from the first page.
        if (err instanceof ApiError && err.status === 400) {
          reload();
          return;
        }
        setMoreError(err instanceof ApiError ? err.code.replace(/_/g, ' ') : 'The list could not be loaded.');
      },
    );
  };

  return {
    items: current?.win.items ?? [],
    counts: current?.counts ?? lastCounts.current,
    loading: current === null && poll.error === null,
    loadingMore,
    hasMore: current?.win.next != null,
    error: poll.error ?? moreError,
    showMore,
    reload,
  };
}

const KIND_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'patient', label: 'Patients' },
  { value: 'operations', label: 'Operations' },
] as const;

interface Choice {
  key: string;
  name: string;
}

/** Teams and labels for the filter menus, read once; a failure leaves the menu out. */
function useChoices(): { teams: Choice[]; labels: Choice[] } {
  const [teams, setTeams] = useState<Choice[]>([]);
  const [labels, setLabels] = useState<Choice[]>([]);
  useEffect(() => {
    let alive = true;
    api('GET /api/teams').then(
      (r) => alive && setTeams(r.teams.map((t) => ({ key: t.key, name: t.name }))),
      () => {},
    );
    api('GET /api/labels').then(
      (r) => alive && setLabels(r.labels.map((l) => ({ key: l.key, name: l.name }))),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, []);
  return { teams, labels };
}

const EMPTY_TEXT: Record<InboxView, string> = {
  mine: 'Nothing assigned to you',
  unassigned: 'No unassigned conversations',
  all: 'No conversations',
};

/** The conversation list: header, status, search, view tabs, filters and the cards. The route owns the data and the URL. */
export function InboxList({ query, readOnly, list, selectedId, now, linkSearch, onQuery, scrollMemo }: {
  query: InboxQuery;
  readOnly: boolean;
  list: InboxListState;
  selectedId: string | null;
  now: Date;
  /** the list's own query string, carried by every card link */
  linkSearch: string;
  /** a new query for this screen; `replace` for typing, which should not fill the history */
  onQuery: (next: InboxQuery, replace?: boolean) => void;
  /** where the list's scroll position is kept while the thread covers it (phones) */
  scrollMemo: MutableRefObject<number>;
}) {
  const choices = useChoices();
  const [filtersOpen, setFiltersOpen] = useState(() => activeFilters(query) > 0);
  const filters = activeFilters(query);
  const tabs = inboxTabs(readOnly);

  // The box keeps its own text so typing is instant; the URL (and the request) follow after a pause.
  const [text, setText] = useState(query.q);
  const sent = useRef(query.q);
  const latest = useRef(query);
  latest.current = query;
  useEffect(() => {
    // The URL changed by itself (back, a shared link, "Clear filters"): the box follows. Our own pushes are skipped.
    if (query.q === sent.current) return;
    sent.current = query.q;
    setText(query.q);
  }, [query.q]);
  useEffect(() => {
    const term = text.trim().length >= SEARCH_MIN ? text : '';
    if (term === sent.current) return;
    const t = setTimeout(() => {
      sent.current = term;
      onQuery({ ...latest.current, q: term }, true);
    }, SEARCH_PAUSE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scrollMemo.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = query.q.trim() !== '' || filters > 0;
  const clear = () => {
    setText('');
    sent.current = '';
    onQuery({ ...query, q: '', kind: null, team: null, label: null });
  };
  const teamOptions = [{ value: '', label: 'All teams' }, ...choices.teams.map((t) => ({ value: t.key, label: t.name }))];
  const labelOptions = [{ value: '', label: 'All labels' }, ...choices.labels.map((l) => ({ value: l.key, label: l.name }))];

  let body;
  if (list.error && list.items.length === 0) {
    body = (
      <Notice tone="error">
        <span>{list.error}</span>{' '}
        <Button small variant="secondary" onClick={list.reload}>
          Retry
        </Button>
      </Notice>
    );
  } else if (list.loading) {
    body = <Spinner />;
  } else if (list.items.length === 0) {
    body = (
      <Empty>
        <p>{filtered ? 'No conversations match' : EMPTY_TEXT[query.view]}</p>
        {filtered && (
          <Button variant="secondary" onClick={clear}>
            Clear filters
          </Button>
        )}
      </Empty>
    );
  } else {
    body = (
      <>
        {list.items.map((item) => (
          <ConversationCard key={item.id} item={item} to={`/inbox/${item.id}${linkSearch}`} selected={String(item.id) === selectedId} now={now} />
        ))}
        {list.error && (
          <Notice tone="error">
            <span>{list.error}</span>
          </Notice>
        )}
        {list.hasMore && (
          <div className="ib-more">
            <Button variant="secondary" busy={list.loadingMore} onClick={list.showMore}>
              Load more
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <section className="ib-list" aria-label="Conversations">
      <div className="ib-list__head">
        <h2>Conversations</h2>
        <select className="ib-status" aria-label="Status" value={query.status} onChange={(e) => onQuery({ ...query, status: e.target.value as InboxQuery['status'] })}>
          <option value="open">Open</option>
          <option value="snoozed">Snoozed</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>

      <div className="ib-searchbar">
        <div className="ib-search">
          <Search size={16} aria-hidden />
          <input
            type="search"
            placeholder="Search name or phone"
            aria-label="Search conversations by name or phone"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && text !== '') {
                e.preventDefault();
                setText('');
                sent.current = '';
                onQuery({ ...latest.current, q: '' }, true);
              }
            }}
          />
        </div>
        <button type="button" className="ib-filters-btn" aria-expanded={filtersOpen} aria-controls="ib-filters" onClick={() => setFiltersOpen((o) => !o)}>
          <SlidersHorizontal size={14} aria-hidden />
          {filters > 0 ? `Filters · ${filters}` : 'Filters'}
        </button>
      </div>

      <div className="ib-tabs" role="tablist" aria-label="Conversation views">
        {tabs.map((t) => (
          <button
            key={t.view}
            type="button"
            role="tab"
            id={`ib-tab-${t.view}`}
            aria-selected={query.view === t.view}
            aria-controls="ib-cards"
            className="ib-tab"
            onClick={() => onQuery({ ...query, view: t.view })}
          >
            {t.label}
            {list.counts && <span className="ib-tab__count">{list.counts[t.view]}</span>}
          </button>
        ))}
      </div>

      {filtersOpen && (
        <div className="ib-filters" id="ib-filters">
          <Select label="Kind" value={query.kind ?? ''} options={[...KIND_OPTIONS]} onChange={(v) => onQuery({ ...query, kind: v === '' ? null : v })} />
          {choices.teams.length > 0 && <Select label="Team" value={query.team ?? ''} options={teamOptions} onChange={(v) => onQuery({ ...query, team: v === '' ? null : v })} />}
          {choices.labels.length > 0 && <Select label="Label" value={query.label ?? ''} options={labelOptions} onChange={(v) => onQuery({ ...query, label: v === '' ? null : v })} />}
        </div>
      )}

      <div
        className="ib-cards"
        id="ib-cards"
        role="tabpanel"
        aria-labelledby={`ib-tab-${query.view}`}
        aria-busy={list.loading}
        ref={scroller}
        onScroll={(e) => {
          scrollMemo.current = e.currentTarget.scrollTop;
        }}
      >
        {body}
      </div>
    </section>
  );
}
