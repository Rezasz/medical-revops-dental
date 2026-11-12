import type { WorkflowDetail } from '@contracts';
import { navRoleOf } from '../../app/nav';
import { Link, navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { usePolling } from '../../lib/usePolling';
import { Empty, Notice, Segmented, Spinner } from '../../ui';
import { fetchWorkflow } from './api';
import { LiveContext, cadenceLive } from './context';
import { lastUpdatedLine, pageEyebrow } from './model';
import { RefreshLine } from './RefreshLine';
import { ResultsStrip } from './ResultsStrip';
import { visibleTabs, WORKFLOW_TABS } from './tabs';
import { useLiveData, useNow, useRefreshOnFocus } from './useLiveData';
import './workflows.css';

/** The page's head: the pattern and audience, the name, whether it is live, its banner and who last changed it. */
export function PageHeader({ workflow: w, now }: { workflow: WorkflowDetail; now: Date }) {
  const on = w.status === 'on';
  return (
    <header className="wf-head">
      <p className="wf-eyebrow">{pageEyebrow(w)}</p>
      <div className="wf-head__title">
        <h1 className="wf-heading" dir="auto">{w.name}</h1>
        <span className={`wf-pill ${on ? 'wf-pill--live' : 'wf-pill--off'}`}>
          {on && <span className="wf-pill__dot" aria-hidden />}
          {on ? 'Live' : 'Off'}
        </span>
      </div>
      {w.banner && <Notice>{w.banner}</Notice>}
      <p className="wf-head__updated muted small">{lastUpdatedLine(w.updated_by, w.updated_at, now)}</p>
    </header>
  );
}

/** "Last updated … ago" ticks on its own, so the page around it does not redraw every second. */
function LiveHeader({ workflow }: { workflow: WorkflowDetail }) {
  return <PageHeader workflow={workflow} now={useNow(30_000)} />;
}

/**
 * A workflow's page (FD-45): the header, the 30-day strip and the tabs, Diagram first. The counts refresh every 15 s
 * while the tab is visible and on focus; the settings every 30 s.
 */
export function WorkflowPage({ workflowKey }: { workflowKey: string }) {
  const { me } = useSession();
  const admin = me ? navRoleOf(me.user) === 'admin' : false;
  const detail = usePolling(() => fetchWorkflow(workflowKey), [workflowKey], 30_000);
  useRefreshOnFocus(detail.refresh);
  const { live, fetchedAt, failed } = useLiveData(workflowKey);
  const wanted = useSearch().get('tab');

  const workflow = detail.data?.workflow.key === workflowKey ? detail.data.workflow : null;
  if (!workflow) {
    const gone = detail.error !== null && /not found/i.test(detail.error);
    return (
      <div className="wf">
        {gone ? (
          <Empty>
            There is no workflow with this key. <Link to="/workflows">See every workflow</Link>.
          </Empty>
        ) : detail.error ? (
          <Notice tone="error">{detail.error}</Notice>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }

  const tabs = visibleTabs(WORKFLOW_TABS, admin, workflow.pattern);
  const active = tabs.find((t) => t.id === wanted) ?? tabs[0];
  const goal = workflow.pattern === 'cadence' ? workflow.audience.goal : null;

  return (
    <LiveContext.Provider value={{ live, fetchedAt, failed, admin }}>
      <div className="wf wf--page">
        <LiveHeader workflow={workflow} />
        {workflow.pattern === 'cadence' && (
          <>
            <ResultsStrip live={cadenceLive(live)} goal={goal} />
            <RefreshLine fetchedAt={fetchedAt} failed={failed} />
          </>
        )}
        {tabs.length > 1 && <Segmented label="Workflow tabs" value={active?.id ?? ''} options={tabs.map((t) => ({ value: t.id, label: t.label }))} onChange={(id) => navigate(`/workflows/${encodeURIComponent(workflowKey)}?tab=${id}`, { keepScroll: true })} />}
        {active && <active.Tab workflow={workflow} />}
      </div>
    </LiveContext.Provider>
  );
}
