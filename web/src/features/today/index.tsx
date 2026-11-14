import type { TodayResponse } from '@contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { serverNowMs } from '../../lib/clock';
import { usePolling } from '../../lib/usePolling';
import { Notice, Spinner } from '../../ui';
import { Booked } from './Booked';
import { Callbacks } from './Callbacks';
import { DemoDataNote } from '../demo/DemoDataNote';
import { DemoTime } from './DemoTime';
import { Engines } from './Engines';
import { Exceptions } from './Exceptions';
import { Greeting } from './Greeting';
import { HuddleCard } from '../daily-reports/HuddleCard';
import { InstallBanner } from './InstallBanner';
import { MorningReports } from './MorningReports';
import { needsClock, todayNotice } from './model';
import { NeedsPerson } from './NeedsPerson';
import { OpenTime } from './OpenTime';
import { PausedBar, PauseButton } from './OutreachSwitch';
import { QuickActions } from './QuickActions';
import { SinceYouLeft } from './SinceYouLeft';
import { Tiles } from './Tiles';
import { WorkflowTasks } from './WorkflowTasks';
import './today.css';

/** Today is read on load, every 30 s while the tab is visible, and on focus; the reply clocks tick as often. */
const REFRESH_MS = 30_000;

/** Re-renders every `ms`; the server's time now (lib/clock.ts), so the countdown chips move between refreshes and follow a demo jump. */
function useServerNow(ms: number): number {
  const [now, setNow] = useState(() => serverNowMs());
  useEffect(() => {
    const timer = setInterval(() => setNow(serverNowMs()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/**
 * The page every staff member lands on (plan FD-35, FD-58, spec §6.11). An error keeps the last answer and says so.
 * Phones read the sections in the order of `.today-*` in today.css (one column); desktop has two.
 */
export function TodayPage() {
  const load = useCallback(async (): Promise<TodayResponse> => api('GET /api/today'), []);
  const { data: t, error, refresh } = usePolling(load, [], REFRESH_MS);
  const now = useServerNow(REFRESH_MS);

  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  if (!t) {
    return <div className="today">{error ? <Notice tone="error">Today could not load: {error}</Notice> : <Spinner />}</div>;
  }
  return <TodayView t={t} now={now} error={error} refresh={refresh} />;
}

/** The page's sections for one answer. `now` is the server's time now (lib/clock.ts). */
export function TodayView({ t, now, error, refresh }: { t: TodayResponse; now: number; error: string | null; refresh: () => Promise<void> }) {
  // After an action, a pause or a jump: read again now, not at the next tick.
  const changed = (): Promise<void> => refresh();
  // Every new hand-off, not the six the strip lists.
  const newIds = new Set(t.greeting.new_need_ids);
  const clock = needsClock(t, now);
  return (
    <div className="today">
      <PausedBar outreach={t.outreach} onChanged={changed} />
      <DemoTime demo={t.demo} now={t.now} onChanged={changed} />
      {error && <Notice tone="warn">Today could not refresh ({error}). Showing the last answer.</Notice>}
      <Greeting today={t} extra={<PauseButton outreach={t.outreach} onChanged={changed} />} />
      <InstallBanner />
      <SinceYouLeft greeting={t.greeting} />
      <QuickActions />
      <DemoDataNote notice={todayNotice(t)} />
      <Tiles today={t} />
      <div className="today-grid">
        <div className="today-grid__main">
          <NeedsPerson today={t} nowMs={now} newIds={newIds} />
          <Exceptions exceptions={t.exceptions} clock={clock} onChanged={changed} />
          <WorkflowTasks tasks={t.workflow_tasks} />
        </div>
        <div className="today-grid__side">
          {/* One block, so the phone's order moves the huddle and the reports together. The card shows while the workflow is on. */}
          {(t.huddle_at !== null || t.reports.length > 0) && (
            <div className="today-huddle">
              {t.huddle_at !== null && <HuddleCard report={t.huddle} at={t.huddle_at} />}
              <MorningReports reports={t.reports} />
            </div>
          )}
          <Booked today={t} />
          <Callbacks callbacks={t.callbacks} onChanged={refresh} />
          <OpenTime today={t} />
        </div>
      </div>
      <Engines engines={t.engines} />
    </div>
  );
}
