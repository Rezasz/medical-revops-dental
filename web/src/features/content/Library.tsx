import type { ContentItem, ContentStatus } from '@contracts';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { serverNowMs } from '../../lib/clock';
import { INBOX_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Chip, Empty, Notice, Select, Spinner, Toast } from '../../ui';
import { DemoDataNote } from '../demo/DemoDataNote';
import { useDemoNotice } from '../demo/useDemoNotice';
import { contentClient, failureCode, type ContentClient } from './api';
import { ApproveList } from './ApproveList';
import { GenerateSheet } from './GenerateSheet';
import { ItemCard } from './ItemCard';
import { ItemSheet } from './ItemSheet';
import { contentNoticeRange, contentQuery, contentSearch, statusOptions, TYPE_FILTERS, type ContentQuery } from './model';

const PAGE = 30;
type Counts = Record<ContentStatus, number>;

/** What a move reads as, for the toast; null when the status did not change. */
function moved(from: ContentStatus | undefined, to: ContentItem): string | null {
  if (from === undefined || from === to.status) return null;
  if (to.status === 'approved') return 'Approved.';
  if (to.status === 'drafting' && from === 'in_review') return 'Sent back to drafting.';
  if (to.status === 'scheduled') return 'Scheduled.';
  if (to.status === 'published') return 'Marked published.';
  return null;
}

/**
 * The Library tab (plan FD-75 "Web"): the type chips and the status select (on the URL, so Today's
 * `?status=in_review` opens on it), a grid of cards (3 columns, 2 at tablet width, 1 on a phone), the item sheet on
 * `?item=<id>` and Generate on `?generate=<type>`. On a phone the in-review filter is the approve list.
 */
export function Library({ client = contentClient }: { client?: ContentClient }) {
  const { me } = useSession();
  const canAct = me !== null && me.user.kind === 'staff';
  const phone = !useMediaQuery(INBOX_SPLIT_QUERY);
  const query = contentQuery(useSearch());
  const { type, status } = query;

  const [rows, setRows] = useState<ContentItem[] | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [opened] = useState(() => serverNowMs());
  const notice = useDemoNotice(contentNoticeRange(opened));

  const listQuery = useCallback(
    (cursor?: string) => client.list({ type: type ?? undefined, status: status ?? undefined, cursor, limit: String(PAGE) }),
    [client, type, status],
  );
  // New filters start from a spinner; a refresh after a change keeps the cards in place until the answer lands.
  useEffect(() => setRows(null), [listQuery]);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    listQuery().then(
      (page) => {
        if (!alive) return;
        setRows(page.items);
        setCounts(page.counts);
        setNext(page.next);
      },
      (err: unknown) => {
        console.warn('content list failed', failureCode(err));
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [listQuery, round]);

  const more = async (): Promise<void> => {
    if (next === null) return;
    setLoadingMore(true);
    try {
      const page = await listQuery(next);
      setRows((r) => [...(r ?? []), ...page.items.filter((x) => !(r ?? []).some((y) => y.id === x.id))]);
      setNext(page.next);
    } catch (err) {
      // The button stays: another press tries again.
      console.warn('content list failed', failureCode(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const setQuery = (q: ContentQuery): void => navigate(`${window.location.pathname}${contentSearch(q)}`, { replace: true, keepScroll: true });
  const open = (id: number): void => setQuery({ ...query, item: id, generate: null });
  /** An item the server answered with: in place on the page, then the counts and order fresh from the server. */
  const changed = (item: ContentItem): void => {
    const before = rows?.find((r) => r.id === item.id)?.status;
    setRows((list) => list?.map((x) => (x.id === item.id ? item : x)) ?? list);
    const words = moved(before, item);
    if (words) setToast(words);
    setRound((n) => n + 1);
  };
  const created = (item: ContentItem): void => {
    setCreating(false);
    setRound((n) => n + 1);
    setQuery({ ...query, item: item.id, generate: null });
  };
  const deleted = (): void => {
    setToast('Deleted.');
    setRound((n) => n + 1);
    setQuery({ ...query, item: null });
  };

  const approveList = phone && status === 'in_review';
  return (
    <div className="ct-library">
      <DemoDataNote notice={notice} />
      <div className="ct-filters">
        <div className="ct-chips ct-chips--scroll" role="group" aria-label="Filter by type">
          {TYPE_FILTERS.map((f) => (
            <Chip key={f.value} selected={(type ?? 'all') === f.value} onClick={() => setQuery({ ...query, type: f.value === 'all' ? null : f.value })}>
              {f.label}
            </Chip>
          ))}
        </div>
        <div className="ct-filters__right">
          {counts !== null && (
            <div className="ct-filters__status">
              <Select label="Status" value={status ?? 'all'} onChange={(v) => setQuery({ ...query, status: v === 'all' ? null : v })} options={statusOptions(counts)} />
            </div>
          )}
          <Button variant="secondary" onClick={() => setCreating(true)}>
            <Plus size={16} aria-hidden /> New item
          </Button>
        </div>
      </div>

      {rows === null ? (
        failed ? <Notice tone="error">The library could not load.</Notice> : <Spinner />
      ) : approveList ? (
        <ApproveList items={rows} client={client} canAct={canAct} onChange={changed} />
      ) : rows.length === 0 ? (
        <Empty>{type === null && status === null ? 'Nothing here yet. Generate content, or write it yourself with New item.' : 'No content matches these filters.'}</Empty>
      ) : (
        <div className="ct-grid">
          {rows.map((r) => (
            <ItemCard key={`${r.id}:${r.version}`} item={r} client={client} canAct={canAct} onChange={changed} onOpen={open} />
          ))}
        </div>
      )}
      {rows !== null && failed && <Notice tone="warn">The library could not refresh. Showing the last answer.</Notice>}
      {rows !== null && next !== null && (
        <Button variant="secondary" busy={loadingMore} onClick={() => void more()}>
          Show more
        </Button>
      )}

      <ItemSheet
        id={creating ? 'new' : query.item}
        client={client}
        canAct={canAct}
        onClose={() => (creating ? setCreating(false) : setQuery({ ...query, item: null }))}
        onChange={changed}
        onCreated={created}
        onDeleted={deleted}
      />
      <GenerateSheet prefill={query.generate} client={client} onClose={() => setQuery({ ...query, generate: null })} onGenerated={created} />
      {toast && <Toast onClose={() => setToast(null)}>{toast}</Toast>}
    </div>
  );
}
