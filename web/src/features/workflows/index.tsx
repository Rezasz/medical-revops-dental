import type { WorkflowDetail, WorkflowSummary } from '@contracts';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { usePolling } from '../../lib/usePolling';
import { Empty, Notice, Segmented, Spinner } from '../../ui';
import { fetchScenarios } from '../scenarios/api';
import { fetchWorkflow, fetchWorkflows } from './api';
import { WorkflowsContext } from './context';
import { listTabs, WORDS } from './model';
import { PATTERN_VIEWS } from './patterns';
import { RefreshLine } from './RefreshLine';
import { SwitchDialog } from './SwitchDialog';
import { TriageCard } from './TriageCard';
import { useRefreshOnFocus } from './useLiveData';
import { usePracticeName } from './useNames';
import './workflows.css';

type View = 'outreach' | 'triage' | 'exception' | 'report';
type TriageScenario = { policy: 'auto' | 'draft' | 'human'; enabled: boolean };

/** From this width a cadence card has three columns; below it, one row. */
export const LIST_QUERY = '(min-width: 768px)';

const PATTERN_OF: Record<Exclude<View, 'triage'>, WorkflowSummary['pattern']> = { outreach: 'cadence', exception: 'exception', report: 'report' };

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
export function WorkflowsView({ workflows, outreachPaused, scenarios, narrow, view, onView, refresh }: {
  workflows: WorkflowSummary[];
  outreachPaused: boolean;
  scenarios: TriageScenario[] | null;
  narrow: boolean;
  view: View;
  onView: (v: View) => void;
  refresh?: ReactNode;
}) {
  const tabs = listTabs(workflows, (scenarios ?? []).filter((s) => s.enabled).length);
  const shown = view === 'triage' ? [] : workflows.filter((w) => w.pattern === PATTERN_OF[view]);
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
      </header>

      {outreachPaused && <Notice tone="warn">{WORDS.paused}</Notice>}

      <Segmented label="Kinds of workflow" value={view} onChange={onView} options={tabs.map((t) => ({ value: t.value, label: t.label }))} />

      {view === 'triage' ? (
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

/** Each cadence's settings by key, fetched when it is new or its version moved: the list's summary does not carry them. */
function useDetails(workflows: WorkflowSummary[] | undefined): Record<string, WorkflowDetail | undefined> {
  const [details, setDetails] = useState<Record<string, WorkflowDetail | undefined>>({});
  const wanted = (workflows ?? []).filter((w) => w.pattern === 'cadence').map((w) => `${w.key}@${w.version}`);
  const signature = wanted.join('|');
  useEffect(() => {
    let alive = true;
    for (const w of workflows ?? []) {
      if (w.pattern !== 'cadence' || details[w.key]?.version === w.version) continue;
      fetchWorkflow(w.key).then(
        (r) => alive && setDetails((cur) => ({ ...cur, [w.key]: r.workflow })),
        () => undefined,
      );
    }
    return () => {
      alive = false;
    };
    // `signature` is every key and version: only a new or changed workflow is fetched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  return details;
}

/**
 * Workflows (FD-45, design 05): the list grouped by pattern. Every signed-in user sees it; an admin switches a cadence
 * on (through FD-44's preview) or off. It refreshes every 30 s while the tab is visible, and on focus.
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
  useRefreshOnFocus(list.refresh);
  const practice = usePracticeName();
  const workflows = list.data?.workflows;
  const details = useDetails(workflows);
  const [view, setView] = useState<View>('outreach');
  const [switching, setSwitching] = useState<{ workflow: WorkflowSummary; to: 'on' | 'off' } | null>(null);

  const ctx = useMemo(
    () => ({ admin, narrow, practice, details, busyKey: switching?.workflow.key ?? null, onSwitch: (workflow: WorkflowSummary, to: 'on' | 'off') => setSwitching({ workflow, to }) }),
    [admin, narrow, practice, details, switching],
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
      />
      {switching && (
        <SwitchDialog
          workflow={switching.workflow}
          detail={details[switching.workflow.key]}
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
