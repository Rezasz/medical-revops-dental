import { useCallback, useEffect, useRef } from 'react';
import { practiceToday } from '../../lib/format';
import { usePolling } from '../../lib/usePolling';
import { Notice, Spinner } from '../../ui';
import { DemoDataNote } from '../demo/DemoDataNote';
import { ArBar } from './ArBar';
import { failureCode, type ReportsClient } from './api';
import { FunnelChart } from './FunnelChart';
import { deltaOf, groupsOf, heroOf } from './kpi-model';
import { KpiCard } from './KpiCard';
import { failureMessage, rangeKey, rangeSub, type RangeSel } from './model';
import { OutcomeBars } from './OutcomeBars';
import { ContainmentLine, VisitorsArea } from './TrendChart';

// The KPIs read Dentrix and the ad platform on every load, so they refresh every 5 minutes and no faster.
const KPI_MS = 5 * 60_000;

/** The KPIs tab's header: the eyebrow, the heading and the lead. `KPIs` keeps its case under the eyebrow's capitals. */
export function KpiHead() {
  return (
    <div className="rpt-head__text">
      <p className="rpt-eyebrow">
        Reports · <span className="rpt-eyebrow__keep">KPIs</span>
      </p>
      <h1 className="rpt-title">
        How the practice is <span className="rpt-title__accent">doing</span>.
      </h1>
      <p className="rpt-lead">Every number links to how it is counted.</p>
    </div>
  );
}

/** The KPIs: the hero band, the five groups of cards and the five charts, over a 7, 30 or 90 day range. */
export function KpiPanel({ client, range }: { client: ReportsClient; range: RangeSel }) {
  const key = rangeKey(range);
  const poll = usePolling<{ key: string; report: Awaited<ReturnType<ReportsClient['kpis']>> }>(
    useCallback(
      () =>
        client.kpis(range).then(
          (report) => ({ key, report }),
          (err: unknown) => {
            // A refusal leaves its code, and only the code, in the console; its words are on the page.
            const code = failureCode(err);
            console.warn('reports kpis failed', code);
            throw new Error(failureMessage(code));
          },
        ),
      [client, key], // eslint-disable-line react-hooks/exhaustive-deps
    ),
    [key],
    KPI_MS,
  );
  // The last answer is kept while the next range loads, but is shown only for the range it answered.
  const report = poll.data?.key === key ? poll.data.report : null;
  // The count-up is the tab's welcome, not a reaction to each range: the cards a range change remounts show their figures at once.
  const shown = useRef(false);
  useEffect(() => {
    if (report !== null) shown.current = true;
  }, [report]);

  return (
    <div className="rpt-live rpt-kpi">
      <DemoDataNote notice={report?.demo ?? null} />
      {poll.error !== null && <Notice tone={report === null ? 'error' : 'warn'}>{poll.error}</Notice>}
      {report === null && poll.error === null && <Spinner />}
      {report !== null && (
        <>
          <div className="rpt-kpi-hero">
            {heroOf(report).map((item) => (
              <KpiCard key={item.view.key} item={item} hero countUp={!shown.current} />
            ))}
          </div>
          {groupsOf(report.kpis).map((group) => (
            <section key={group.key} className="rpt-kpi-group" aria-labelledby={`rpt-kpi-${group.key}`}>
              <h2 className="rpt-kpi-group__title" id={`rpt-kpi-${group.key}`}>
                {group.title}
              </h2>
              <div className="rpt-kpi-grid">
                {group.views.map((view) => (
                  <KpiCard key={view.key} item={{ view, delta: deltaOf(view), spark: null }} countUp={!shown.current} />
                ))}
              </div>
            </section>
          ))}
          <div className="rpt-kpi-charts">
            <ContainmentLine weeks={report.charts.containment_weekly} />
            <FunnelChart funnel={report.charts.treatment_funnel} sub={rangeSub(range, practiceToday())} />
            <ArBar buckets={report.charts.ar_aging} />
            <OutcomeBars outcomes={report.charts.calls_by_outcome} sub={rangeSub(range, practiceToday())} />
            <VisitorsArea trend={report.charts.site_trend} />
          </div>
        </>
      )}
    </div>
  );
}
