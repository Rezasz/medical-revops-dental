import type { WorkflowDetail } from '@contracts';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { navRoleOf } from '../../app/nav';
import { Link, navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { usePolling } from '../../lib/usePolling';
import { Button, Empty, Notice, Segmented, Spinner } from '../../ui';
import { ArchiveDialog } from './ArchiveDialog';
import { fetchWorkflow } from './api';
import { GuardContext, LiveContext, cadenceLive } from './context';
import { confirmLeave } from './editor';
import { lastUpdatedLine, pageEyebrow } from './model';
import { canArchive } from './newWorkflow';
import { RefreshLine } from './RefreshLine';
import { ResultsStrip } from './ResultsStrip';
import { visibleTabs, WORKFLOW_TABS } from './tabs';
import { useLiveData, useNow } from './useLiveData';
import './workflows.css';

/** The page's head: the pattern and audience, the name, whether it is live, its banner and who last changed it. */
export function PageHeader({ workflow: w, now, menu }: { workflow: WorkflowDetail; now: Date; menu?: ReactNode }) {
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
        {menu && <span className="wf-head__menu">{menu}</span>}
      </div>
      {w.banner && <Notice>{w.banner}</Notice>}
      <p className="wf-head__updated muted small">{lastUpdatedLine(w.updated_by, w.updated_at, now)}</p>
    </header>
  );
}

/** "Last updated … ago" ticks on its own, so the page around it does not redraw every second. */
function LiveHeader({ workflow, menu }: { workflow: WorkflowDetail; menu?: ReactNode }) {
  return <PageHeader workflow={workflow} now={useNow(30_000)} {...(menu ? { menu } : {})} />;
}

/**
 * A workflow's page (FD-45): the header, the 30-day strip and the tabs, Diagram first. The counts refresh every 15 s
 * while the tab is visible and when it becomes visible again; the settings every 30 s.
 */
export function WorkflowPage({ workflowKey }: { workflowKey: string }) {
  const { me } = useSession();
  const admin = me ? navRoleOf(me.user) === 'admin' : false;
  const detail = usePolling(() => fetchWorkflow(workflowKey), [workflowKey], 30_000);
  const { live, fetchedAt, failed } = useLiveData(workflowKey);
  const wanted = useSearch().get('tab');
  // The Settings tab says when it holds unsaved changes; switching tabs unmounts it, so that asks first.
  const [archiving, setArchiving] = useState(false);
  const dirty = useRef(false);
  const guard = useMemo(() => ({ setDirty: (d: boolean) => { dirty.current = d; } }), []);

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
        <LiveHeader workflow={workflow} menu={canArchive(admin, workflow) ? <Button variant="secondary" onClick={() => setArchiving(true)}>Archive</Button> : null} />
        {workflow.pattern === 'cadence' && (
          <>
            <ResultsStrip live={cadenceLive(live)} goal={goal} />
            <RefreshLine fetchedAt={fetchedAt} failed={failed} />
          </>
        )}
        {tabs.length > 1 && <Segmented label="Workflow tabs" value={active?.id ?? ''} options={tabs.map((t) => ({ value: t.id, label: t.label }))} onChange={(id) => confirmLeave(dirty.current, (m) => window.confirm(m)) && navigate(`/workflows/${encodeURIComponent(workflowKey)}?tab=${id}`, { keepScroll: true })} />}
        <GuardContext.Provider value={guard}>{active && <active.Tab workflow={workflow} />}</GuardContext.Provider>
        {archiving && <ArchiveDialog workflowKey={workflow.key} name={workflow.name} onClose={() => setArchiving(false)} />}
      </div>
    </LiveContext.Provider>
  );
}
