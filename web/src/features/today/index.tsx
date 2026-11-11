import type { TodayResponse } from '@contracts';
import { useCallback, useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { api } from '../../lib/api';
import { usePolling } from '../../lib/usePolling';
import { Notice, Spinner } from '../../ui';
import { Booked } from './Booked';
import { Callbacks } from './Callbacks';
import { eyebrow, greeting, summaryLine } from './model';
import { NeedsPerson } from './NeedsPerson';
import { OpenTime } from './OpenTime';
import { Tiles } from './Tiles';
import './today.css';

/** Today is read on load, every 30 s while the tab is visible, and on focus; the reply clocks tick as often. */
const REFRESH_MS = 30_000;

interface Loaded {
  today: TodayResponse;
  /** the browser's clock when the answer arrived: the countdowns run from it */
  at: number;
}

/** Re-renders every `ms`, so the countdown chips move between refreshes. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** The page every staff member lands on (plan FD-35, spec §6.11). An error keeps the last answer and says so. */
export function TodayPage() {
  const load = useCallback(async (): Promise<Loaded> => ({ today: await api('GET /api/today'), at: Date.now() }), []);
  const { data, error, refresh } = usePolling(load, [], REFRESH_MS);
  const now = useNow(REFRESH_MS);

  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  if (!data) {
    return <div className="today">{error ? <Notice tone="error">Today could not load: {error}</Notice> : <Spinner />}</div>;
  }
  const t = data.today;
  const hello = greeting(t.now, t.viewer_first_name);
  return (
    <div className="today">
      {error && <Notice tone="warn">Today could not refresh ({error}). Showing the last answer.</Notice>}
      <header className="today-head">
        <div className="today-head__text">
          <p className="today-eyebrow">{eyebrow(t.now, t.office)}</p>
          <h1 className="today-greeting">
            {hello.salutation}
            {hello.name && (
              <>
                , <span className="today-greeting__name">{hello.name}</span>
              </>
            )}
            .
          </h1>
          <p className="today-summary">{summaryLine(t)}</p>
        </div>
        <div className="today-head__actions">
          <Link to="/playground" className="btn btn--secondary">
            Test the assistant
          </Link>
          <Link to="/inbox" className="btn">
            Open inbox
          </Link>
        </div>
      </header>
      <Tiles today={t} />
      <div className="today-grid">
        <div className="today-grid__main">
          <NeedsPerson today={t} elapsedMs={Math.max(0, now - data.at)} />
        </div>
        <div className="today-grid__side">
          <Callbacks callbacks={t.callbacks} onChanged={refresh} />
          <Booked today={t} />
          <OpenTime today={t} />
        </div>
      </div>
    </div>
  );
}
