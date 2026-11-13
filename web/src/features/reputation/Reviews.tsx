import type { ReputationSummary, ReviewView } from '@contracts';
import { useCallback, useEffect, useState } from 'react';
import { navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { serverNowMs } from '../../lib/clock';
import { INBOX_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { usePolling } from '../../lib/usePolling';
import { Button, Chip, Empty, Notice, Segmented, Select, Spinner, StatTile } from '../../ui';
import { useTween } from '../today/useTween';
import { reputationClient, type ReputationClient } from './api';
import { FollowUpSheet } from './FollowUpSheet';
import { Mentions, ReplyRules } from './Mentions';
import {
  filterOptions,
  heroLine,
  kpiTiles,
  mobileSummaryLine,
  NO_CONNECTOR_COPY,
  platformLetter,
  queryFromSearch,
  searchFromQuery,
  tileText,
  type KpiTile,
  type ReviewQuery,
} from './model';
import { ReviewCard } from './ReviewCard';

const SUMMARY_REFRESH_MS = 60_000;
const PAGE = 20;
const ALL_PLATFORMS = 'all';

/** A tile's number, run up from 0 when it lands (at once under prefers-reduced-motion); a null is "—". */
function TileValue({ tile }: { tile: KpiTile }) {
  const v = useTween(tile.value ?? 0, 0);
  return <>{tileText(tile, v)}</>;
}

function Hero({ summary, phone }: { summary: ReputationSummary; phone: boolean }) {
  return (
    <section className="repu-hero" aria-label="Rating across platforms">
      <p className="repu-hero__line">{phone ? mobileSummaryLine(summary) : heroLine(summary)}</p>
      {summary.platforms.length > 0 && (
        <ul className="repu-hero__chips">
          {summary.platforms.map((p) => (
            <li key={p.key} className="repu-hero__chip">
              <span className={`repu-plat repu-plat--${p.key} repu-plat--small`} aria-hidden>
                {platformLetter(p.name)}
              </span>
              {p.name} {p.rating === null ? '—' : p.rating.toFixed(1)}★
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The Reviews tab (plan FD-70 "Web"): the hero, the four tiles, the filters (on the URL, so Today's
 * `?filter=needs_reply` opens on them), the feed of review cards and the right column. Below 768px the hero is one line,
 * the filters scroll as chips and each card's reply box folds under **Reply**.
 */
export function Reviews({ client = reputationClient }: { client?: ReputationClient }) {
  const { me } = useSession();
  const canAct = me !== null && me.user.kind === 'staff';
  const phone = !useMediaQuery(INBOX_SPLIT_QUERY);
  const query = queryFromSearch(useSearch());
  const { filter, platform } = query;

  const { data: summary, error: summaryError, refresh: refreshSummary } = usePolling(useCallback(() => client.summary(), [client]), [], SUMMARY_REFRESH_MS);
  const [rows, setRows] = useState<ReviewView[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sheet, setSheet] = useState<ReviewView | null>(null);

  const listQuery = useCallback(
    (cursor?: string) => client.list({ filter: filter === 'all' ? undefined : filter, platform: platform ?? undefined, cursor, limit: String(PAGE) }),
    [client, filter, platform],
  );
  useEffect(() => {
    let alive = true;
    setRows(null);
    setFailed(false);
    listQuery().then(
      (page) => {
        if (!alive) return;
        setRows(page.reviews);
        setNext(page.next);
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [listQuery]);

  const more = async (): Promise<void> => {
    if (next === null) return;
    setLoadingMore(true);
    try {
      const page = await listQuery(next);
      setRows((r) => [...(r ?? []), ...page.reviews.filter((x) => !(r ?? []).some((y) => y.id === x.id))]);
      setNext(page.next);
    } catch {
      // The button stays: another press tries again.
    } finally {
      setLoadingMore(false);
    }
  };

  const setQuery = (q: ReviewQuery): void => navigate(`${window.location.pathname}${searchFromQuery(q)}`, { replace: true, keepScroll: true });
  const replace = (r: ReviewView): void => {
    setRows((list) => list?.map((x) => (x.id === r.id ? r : x)) ?? list);
    void refreshSummary();
  };
  const followUpOpened = (reviewId: number, conversationId: number): void => {
    setRows((list) => list?.map((x) => (x.id === reviewId ? { ...x, follow_up_id: conversationId } : x)) ?? list);
  };

  if (summary === null) return summaryError ? <Notice tone="error">Reviews could not load.</Notice> : <Spinner />;
  if (!summary.connector) return <Empty>{NO_CONNECTOR_COPY}</Empty>;

  const options = filterOptions(summary.needs_reply);
  const platformOptions = [{ value: ALL_PLATFORMS, label: 'All platforms' }, ...summary.platforms.map((p) => ({ value: p.key as string, label: p.name }))];
  const nowMs = serverNowMs();

  return (
    <div className="rep">
      <Hero summary={summary} phone={phone} />
      <div className="repu-tiles">
        {kpiTiles(summary).map((t) => (
          <StatTile key={t.key} label={t.label} value={<TileValue tile={t} />} />
        ))}
      </div>
      {summaryError && <Notice tone="warn">Reviews could not refresh. Showing the last answer.</Notice>}

      <div className="repu-grid">
        <div className="repu-main">
          <div className="repu-filters">
            {phone ? (
              <div className="repu-chips" role="group" aria-label="Filter reviews">
                {options.map((o) => (
                  <Chip key={o.value} selected={o.value === filter} onClick={() => setQuery({ ...query, filter: o.value })}>
                    {o.label}
                  </Chip>
                ))}
              </div>
            ) : (
              <Segmented label="Filter reviews" value={filter} onChange={(v) => setQuery({ ...query, filter: v })} options={options} />
            )}
            <div className="repu-filters__platform">
              <Select
                label="Platform"
                value={platform ?? ALL_PLATFORMS}
                onChange={(v) => setQuery({ ...query, platform: v === ALL_PLATFORMS ? null : (v as ReviewView['platform']) })}
                options={platformOptions}
              />
            </div>
          </div>

          {rows === null ? (
            failed ? <Notice tone="error">Reviews could not load.</Notice> : <Spinner />
          ) : rows.length === 0 ? (
            <Empty>No reviews match these filters.</Empty>
          ) : (
            <div className="repu-feed">
              {rows.map((r) => (
                <ReviewCard key={r.id} review={r} client={client} canAct={canAct} phone={phone} topics={summary.topics} nowMs={nowMs} onChange={replace} onFollowUp={setSheet} />
              ))}
              {next !== null && (
                <Button variant="secondary" busy={loadingMore} onClick={() => void more()}>
                  Show more
                </Button>
              )}
            </div>
          )}
        </div>
        <aside className="repu-side" aria-label="Topics and rules">
          <Mentions topics={summary.topics} />
          <ReplyRules />
        </aside>
      </div>

      <FollowUpSheet review={sheet} client={client} onClose={() => setSheet(null)} onOpened={followUpOpened} />
    </div>
  );
}
