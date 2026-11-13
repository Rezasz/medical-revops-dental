import type { WorkflowSummary } from '@contracts';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from '../../app/router';
import { api } from '../../lib/api';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { usePolling } from '../../lib/usePolling';
import { Button, Empty, Notice, Segmented, Spinner } from '../../ui';
import { fetchScenarios } from '../scenarios/api';
import { fetchWorkflows, workflowPath } from './api';
import { WorkflowsContext } from './context';
import { LifecycleMap } from './lifecycle/LifecycleMap';
import { listTabs, WORDS } from './model';
import { PATTERN_VIEWS } from './patterns';
import { NewWorkflowDialog } from './NewWorkflowDialog';
import { RefreshLine } from './RefreshLine';
import { SwitchDialog } from './SwitchDialog';
import { TriageCard } from './TriageCard';
import { usePracticeName } from './useNames';
import './workflows.css';

type View = 'lifecycle' | 'outreach' | 'triage' | 'exception' | 'report';
type TriageScenario = { policy: 'auto' | 'draft' | 'human'; enabled: boolean };

/** From this width a cadence card has three columns; below it, one row. */
export const LIST_QUERY = '(min-width: 768px)';

const PATTERN_OF: Record<Exclude<View, 'lifecycle' | 'triage'>, WorkflowSummary['pattern']> = { outreach: 'cadence', exception: 'exception', report: 'report' };

/** A card for a pattern with no view of its own yet: the name, the status and the engine's figures. */
function PlainCard({ workflow: w }: { workflow: WorkflowSummary }) {
  return (
    <li className="wf-card wf-card--plain">
      <span className="wf-card__name" dir="auto">{w.name}</span>
      <span className="wf-card__line">{w.figures.map((f) => `${f.value} ${f.label}`).join(' · ')}</span>
    </li>
  );
}

/** The Workflows list, drawn from what it is given: the heading, the paused notice, the tabs and the cards. */
export function WorkflowsView({ workflows, outreachPaused, scenarios, narrow, view, onView, refresh, onNew, playNight }: {
  workflows: WorkflowSummary[];
  outreachPaused: boolean;
  scenarios: TriageScenario[] | null;
  narrow: boolean;
  view: View;
  onView: (v: View) => void;
  refresh?: ReactNode;
  /** the New workflow button: given to an admin on a wide screen, so otherwise absent */
  onNew?: () => void;
  /** the "Play the night →" link to Recall's page, where FD-48's panel is: given to an admin on fictional data */
  playNight?: boolean;
}) {
  const tabs = listTabs(workflows, (scenarios ?? []).filter((s) => s.enabled).length);
  const shown = view === 'triage' || view === 'lifecycle' ? [] : workflows.filter((w) => w.pattern === PATTERN_OF[view]);
  return (
    <div className="wf">
      <header className="wf-head wf-head--list">
        <div className="wf-head__text">
          <p className="wf-eyebrow">{WORDS.eyebrow}</p>
          <h1 className="wf-heading">
            {WORDS.headLead}
            <span className="wf-accent">{WORDS.headAccent}</span>
          </h1>
          <p className="wf-lead">{WORDS.sub}</p>
        </div>
        {refresh}
        {playNight && (
          <Link to={workflowPath('recall')} className="btn btn--secondary">
            Play the night →
          </Link>
        )}
        {onNew && !narrow && <Button onClick={onNew}>New workflow</Button>}
      </header>

      {outreachPaused && <Notice tone="warn">{WORDS.paused}</Notice>}

      <Segmented label="Kinds of workflow" value={view} onChange={onView} options={tabs.map((t) => ({ value: t.value, label: t.label }))} />

      {view === 'lifecycle' ? (
        <LifecycleMap narrow={narrow} />
      ) : view === 'triage' ? (
        <TriageCard scenarios={scenarios} />
      ) : shown.length === 0 ? (
        <Empty>{view === 'outreach' ? 'No outreach workflows yet.' : 'Nothing here yet.'}</Empty>
      ) : (
        <ul className="wf-cards">
          {shown.map((w) => {
            const Card = PATTERN_VIEWS.find((v) => v.pattern === w.pattern)?.Card ?? PlainCard;
            return <Card key={w.key} workflow={w} />;
          })}
        </ul>
      )}

      <p className="wf-footnote muted small">{narrow ? WORDS.narrowFootnote : WORDS.footnote}</p>
    </div>
  );
}

/** Whether demo time is on offer: an admin on fictional data (the demo-time view answers admins only). */
function useFictionalAdmin(admin: boolean): boolean {
  const [fictional, setFictional] = useState(false);
  useEffect(() => {
    if (!admin) return;
    let alive = true;
    api('GET /api/demo/time').then(
      (v) => alive && setFictional(v.fictional),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [admin]);
  return admin && fictional;
}

/**
 * Workflows (FD-45, design 05): the list grouped by pattern. Every signed-in user sees it; an admin switches a cadence
 * on (through FD-44's preview) or off. It refreshes every 30 s while the tab is visible, and when the tab becomes visible again, with one request for the whole list.
 */
export function WorkflowsPage() {
  const { me } = useSession();
  const admin = me ? navRoleOf(me.user) === 'admin' : false;
  const narrow = !useMediaQuery(LIST_QUERY);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const list = usePolling(
    async () => {
      const res = await fetchWorkflows();
      setFetchedAt(Date.now());
      return res;
    },
    [],
    30_000,
  );
  const scenarios = usePolling(fetchScenarios, [], 30_000);
  const practice = usePracticeName();
  const playNight = useFictionalAdmin(admin);
  const [view, setView] = useState<View>('lifecycle');
  const [creating, setCreating] = useState(false);
  const [switching, setSwitching] = useState<{ workflow: WorkflowSummary; to: 'on' | 'off' } | null>(null);

  const ctx = useMemo(
    () => ({ admin, narrow, practice, busyKey: switching?.workflow.key ?? null, onSwitch: (workflow: WorkflowSummary, to: 'on' | 'off') => setSwitching({ workflow, to }) }),
    [admin, narrow, practice, switching],
  );

  if (!list.data) return list.error ? <Notice tone="error">{list.error}</Notice> : <Spinner />;
  return (
    <WorkflowsContext.Provider value={ctx}>
      <WorkflowsView
        workflows={list.data.workflows}
        outreachPaused={list.data.outreach_paused}
        scenarios={scenarios.data ? scenarios.data.scenarios : null}
        narrow={narrow}
        view={view}
        onView={setView}
        refresh={<RefreshLine fetchedAt={fetchedAt} failed={list.error !== null} />}
        {...(admin ? { onNew: () => setCreating(true) } : {})}
        playNight={playNight}
      />
      {creating && <NewWorkflowDialog workflows={list.data.workflows} onClose={() => setCreating(false)} />}
      {switching && (
        <SwitchDialog
          workflow={switching.workflow}
          to={switching.to}
          onClose={() => setSwitching(null)}
          onDone={() => {
            setSwitching(null);
            void list.refresh();
          }}
        />
      )}
    </WorkflowsContext.Provider>
  );
}
