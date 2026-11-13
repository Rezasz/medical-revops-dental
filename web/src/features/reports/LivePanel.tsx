import { useCallback, useEffect, useState } from 'react';
import type { LiveNow, LiveReport } from '@contracts';
import { Link } from '../../app/router';
import { serverNowMs } from '../../lib/clock';
import { practiceToday } from '../../lib/format';
import { usePolling } from '../../lib/usePolling';
import { Empty, Notice, Spinner } from '../../ui';
import { DemoDataNote } from '../demo/DemoDataNote';
import { failureCode, type ReportsClient } from './api';
import { HandledTable } from './HandledTable';
import { failureMessage, isEmptyReport, rangeKey, rangeSub, tileViews, updatedText, type RangeSel, type TileView } from './model';
import { TrafficChart } from './TrafficChart';
import { WhoOnline } from './WhoOnline';

// The tiles and who is online refresh every 15 s, the range report every 60 s, both only while the tab is visible.
const NOW_MS = 15_000;
const REPORT_MS = 60_000;

/** Reads through `load`; a refusal leaves its code, and only the code, in the console and its words on the page. */
function logged<T>(what: string, load: () => Promise<T>): () => Promise<T> {
  return () =>
    load().catch((err: unknown) => {
      const code = failureCode(err);
      console.warn(`reports ${what} failed`, code);
      throw new Error(failureMessage(code));
    });
}

/** The server's clock, ticking once a second, so "Updated 12 s ago" counts up between refreshes. */
function useServerTick(): number {
  const [at, setAt] = useState(() => serverNowMs());
  useEffect(() => {
    const timer = setInterval(() => setAt(serverNowMs()), 1000);
    return () => clearInterval(timer);
  }, []);
  return at;
}

/** The live dot: it pulses, and holds still under prefers-reduced-motion (reports.css). */
export function LiveDot() {
  return <span className="rpt-livedot" aria-hidden />;
}

function Tile({ tile, hero }: { tile: TileView; hero: boolean }) {
  return (
    <Link to={tile.href} className={`rpt-tile ${hero ? 'rpt-tile--hero' : ''}`}>
      <span className="rpt-tile__label">{tile.label}</span>
      <span className="rpt-tile__value">{tile.value}</span>
      {tile.chip !== null && <span className="rpt-tile__chip">{tile.chip}</span>}
    </Link>
  );
}

/** Live operations: the four tiles, traffic by hour, who is online, and Handled by, over the picked range. */
export function LivePanel({ client, range }: { client: ReportsClient; range: RangeSel }) {
  const key = rangeKey(range);
  const nowPoll = usePolling<{ at: number; now: LiveNow }>(
    useCallback(logged('now', async () => ({ now: await client.now(), at: serverNowMs() })), [client]),
    [],
    NOW_MS,
  );
  const reportPoll = usePolling<{ key: string; report: LiveReport }>(
    useCallback(logged('range', async () => ({ key, report: await client.live(range) })), [client, key]), // eslint-disable-line react-hooks/exhaustive-deps
    [key],
    REPORT_MS,
  );
  const tickMs = useServerTick();
  // The last answer is kept while the next range loads, but is shown only for the range it answered.
  const report = reportPoll.data?.key === key ? reportPoll.data.report : null;
  const tiles = nowPoll.data === null ? null : tileViews(nowPoll.data.now.tiles);
  const empty = report !== null && isEmptyReport(report);

  return (
    <div className="rpt-live">
      <div className="rpt-status">
        <LiveDot />
        <span>{nowPoll.data === null ? 'Loading' : updatedText(nowPoll.data.at, tickMs)}</span>
      </div>
      <DemoDataNote notice={report?.demo ?? null} />

      {nowPoll.error !== null && nowPoll.data === null && <Notice tone="error">{nowPoll.error}</Notice>}
      {tiles !== null && (
        <div className="rpt-tiles">
          {tiles.map((t) => (
            <Tile key={t.key} tile={t} hero={t.key === 'open'} />
          ))}
        </div>
      )}

      {reportPoll.error !== null && <Notice tone={report === null ? 'error' : 'warn'}>{reportPoll.error}</Notice>}
      {report === null && reportPoll.error === null && <Spinner />}

      {report !== null && (
        <>
          <div className="rpt-grid">
            {empty ? (
              <section className="rpt-card">
                <Empty>No conversations in this range.</Empty>
              </section>
            ) : (
              <TrafficChart report={report} sub={rangeSub(range, practiceToday())} />
            )}
            <WhoOnline rows={nowPoll.data?.now.online ?? []} />
          </div>
          {!empty && <HandledTable rows={report.handled} />}
        </>
      )}
    </div>
  );
}
