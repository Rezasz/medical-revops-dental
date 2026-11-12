import type { RunExitReason, RunRow, WorkflowDetail } from '@contracts';
import { RUN_EXIT_REASONS } from '@contracts';
import { MessageSquare } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { Link, navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { ApiError, errorMessage } from '../../lib/api';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Empty, Notice, Segmented, Select, Sheet, Spinner, Tag } from '../../ui';
import { fetchRuns, pauseRun, resumeRun, stopRun, workflowPath } from './api';
import { EXIT_WORDS, stepKindWords, WORDS } from './model';
import { endedLine, filtersFromSearch, outcomeLine, runActions, runDate, runsQuery, RUN_FILTERS, searchFromFilters, stopConfirm, withRow, type RunAction, type RunFilters } from './runs';
import { DialogFooter, DialogLayout } from './SwitchDialog';
import { useScenarioTitles } from './useNames';

/** From this width the runs are a table; below it, cards with the same actions. */
export const RUNS_QUERY = '(min-width: 768px)';

const ACTION_WORDS: Record<RunAction, string> = { pause: 'Pause', resume: 'Resume', stop: 'Stop' };
const STATE_TONE = { active: 'green', paused: 'gold', exited: 'muted', completed: 'teal' } as const;
const ALL = '';

/** The state chips, a step Select, and an exit-reason Select while Exited is chosen. */
export function RunsFilterBar({ filters, steps, onChange }: {
  filters: RunFilters;
  steps: { id: string; label: string }[];
  onChange: (next: RunFilters) => void;
}) {
  return (
    <div className="wf-runs-filters">
      <Segmented label="Run state" value={filters.state} options={RUN_FILTERS.map((f) => ({ value: f.id, label: f.label }))} onChange={(state) => onChange({ state, ...(filters.step ? { step: filters.step } : {}) })} />
      <Select label="Step" value={filters.step ?? ALL} options={[{ value: ALL, label: 'Every step' }, ...steps.map((s) => ({ value: s.id, label: s.label }))]} onChange={(step) => onChange({ ...filters, ...(step ? { step } : { step: undefined }) })} />
      {filters.state === 'exited' && (
        <Select<string>
          label="How they left"
          value={filters.exit ?? ALL}
          options={[{ value: ALL, label: 'Any reason' }, ...RUN_EXIT_REASONS.map((r) => ({ value: r, label: EXIT_WORDS[r] }))]}
          onChange={(exit) => onChange({ state: filters.state, ...(filters.step ? { step: filters.step } : {}), ...(exit ? { exit: exit as RunExitReason } : {}) })}
        />
      )}
    </div>
  );
}

/** A patient's name as text (never HTML), linking to their page, with an icon link to the conversation when there is one. */
function Who({ r }: { r: RunRow }) {
  const name = r.name ?? 'Unnamed patient';
  return (
    <span className="wf-runrow__who">
      {r.patient_id !== null ? <Link to={`/patients/${encodeURIComponent(r.patient_id)}`} className="wf-run__name" dir="auto">{name}</Link> : <span className="wf-run__name" dir="auto">{name}</span>}
      {r.conversation_id !== null && (
        <Link to={`/inbox/${r.conversation_id}`} className="icon-btn wf-runrow__thread" aria-label={`Open the conversation with ${name}`}>
          <MessageSquare size={14} aria-hidden />
        </Link>
      )}
    </span>
  );
}

function Actions({ r, admin, busy, onAction }: { r: RunRow; admin: boolean; busy: boolean; onAction: (r: RunRow, a: RunAction) => void }) {
  const actions = runActions(r, admin);
  if (actions.length === 0) return null;
  return (
    <span className="wf-runrow__actions">
      {actions.map((a) => (
        <Button key={a} variant={a === 'stop' ? 'danger' : 'secondary'} small disabled={busy} onClick={() => onAction(r, a)}>{ACTION_WORDS[a]}</Button>
      ))}
    </span>
  );
}

const nextLine = (r: RunRow): string => (r.next_due_at ? `${r.next_action} · ${runDate(r.next_due_at)}` : r.next_action);

/** The runs as a table, or as cards on a phone. Each row's actions follow `runActions`. */
export function RunsList({ rows, admin, narrow, stepName, busyId, onAction }: {
  rows: RunRow[];
  admin: boolean;
  narrow: boolean;
  stepName: (r: RunRow) => string;
  busyId: number | null;
  onAction: (r: RunRow, a: RunAction) => void;
}) {
  const ended = (r: RunRow): string | null => endedLine(r);
  if (narrow) {
    return (
      <ul className="wf-runcards">
        {rows.map((r) => (
          <li key={r.id} className="wf-runcard">
            <div className="wf-runcard__head">
              <Who r={r} />
              <Tag tone={STATE_TONE[r.state]}>{RUN_FILTERS.find((f) => f.id === r.state)?.label ?? r.state}</Tag>
            </div>
            <p className="wf-runcard__line">{stepName(r)} · {nextLine(r)}</p>
            {outcomeLine(r) && <p className={`wf-runcard__line wf-runcard__outcome${r.goal ? ' wf-runcard__outcome--goal' : ''}`}>{outcomeLine(r)}</p>}
            <p className="wf-runcard__line muted">Started {runDate(r.started_at)}{ended(r) ? ` · ${ended(r)}` : ''}</p>
            <Actions r={r} admin={admin} busy={busyId === r.id} onAction={onAction} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="wf-runtable-wrap">
      <table className="wf-runtable">
        <thead>
          <tr>
            <th scope="col">Patient</th>
            <th scope="col">Step</th>
            <th scope="col">Next</th>
            <th scope="col">State</th>
            <th scope="col">Outcome</th>
            <th scope="col">Started</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><Who r={r} /></td>
              <td>{stepName(r)}</td>
              <td>{nextLine(r)}</td>
              <td><Tag tone={STATE_TONE[r.state]}>{RUN_FILTERS.find((f) => f.id === r.state)?.label ?? r.state}</Tag></td>
              <td className={`wf-runtable__outcome${r.goal && outcomeLine(r) ? ' wf-runtable__outcome--goal' : ''}`}>
                {outcomeLine(r) ?? <span className="muted">—</span>}
                {ended(r) && <span className="wf-runtable__ended muted">{ended(r)}</span>}
              </td>
              <td className="muted">{runDate(r.started_at)}</td>
              <td><Actions r={r} admin={admin} busy={busyId === r.id} onAction={onAction} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CALLS = { pause: pauseRun, resume: resumeRun, stop: stopRun } as const;

/**
 * The Runs tab (FD-46): who is in the workflow, by state, step and how they left, in the URL; 50 a page with Load more.
 * Anyone pauses or stops a run; only an admin resumes one (the server enforces it). A run that changed under you
 * (409 run_state) reloads the page of rows.
 */
export function RunsTab({ workflow }: { workflow: WorkflowDetail }) {
  const { me } = useSession();
  const admin = me ? navRoleOf(me.user) === 'admin' : false;
  const narrow = !useMediaQuery(RUNS_QUERY);
  const search = useSearch();
  const filters = filtersFromSearch(search);
  const scenarios = useScenarioTitles();
  const teams = Object.fromEntries(workflow.teams.map((t) => [t.key, t.name]));
  const words = Object.fromEntries((workflow.pattern === 'cadence' ? workflow.settings.steps : []).map((s) => [s.id, s.label?.trim() || stepKindWords(s, { teams, scenarios })]));
  const steps = Object.entries(words).map(([id, label]) => ({ id, label: `${id} · ${label}` }));
  const stepName = (r: RunRow): string => r.step_label?.trim() || (r.step_id !== null ? words[r.step_id] : undefined) || r.step_id || '—';

  const [rows, setRows] = useState<RunRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [stopping, setStopping] = useState<RunRow | null>(null);
  // A response for filters that are no longer the current ones is dropped.
  const current = useRef(0);
  const signature = `${workflow.key}|${filters.state}|${filters.step ?? ''}|${filters.exit ?? ''}`;

  const load = async (before?: string): Promise<void> => {
    const id = ++current.current;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchRuns(workflow.key, { ...runsQuery(filters), ...(before ? { before } : {}) });
      if (id !== current.current) return;
      setRows((cur) => (before ? [...cur, ...page.runs] : page.runs));
      setNext(page.next);
    } catch (err) {
      if (id === current.current) setError(errorMessage(err));
    } finally {
      if (id === current.current) setLoading(false);
    }
  };
  useEffect(() => {
    setRows([]);
    setNext(null);
    setNote(null);
    void load();
    return () => {
      current.current += 1;
    };
    // The filters are read through `signature`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const act = async (r: RunRow, a: RunAction): Promise<void> => {
    setBusyId(r.id);
    setError(null);
    setNote(null);
    try {
      const { run } = await CALLS[a](r.id);
      // A row that has left this state's list leaves the page; the rest change in place.
      setRows((cur) => (run.state === filters.state ? withRow(cur, run) : cur.filter((x) => x.id !== run.id)));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'run_state') {
        setNote("That patient's run changed while you were looking. The list is up to date.");
        await load();
      } else setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };
  const onAction = (r: RunRow, a: RunAction): void => {
    if (a === 'stop') setStopping(r);
    else void act(r, a);
  };
  const setFilters = (f: RunFilters): void => navigate(`${workflowPath(workflow.key)}?${searchFromFilters(f)}`, { keepScroll: true });

  return (
    <section className="wf-runs-tab" aria-label="Runs">
      <RunsFilterBar filters={filters} steps={steps} onChange={setFilters} />
      {note && <Notice>{note}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {rows.length > 0 && <RunsList rows={rows} admin={admin} narrow={narrow} stepName={stepName} busyId={busyId} onAction={onAction} />}
      {loading && <Spinner />}
      {!loading && !error && rows.length === 0 && <Empty>Nobody is here right now.</Empty>}
      {next !== null && !loading && <Button variant="secondary" small onClick={() => void load(next)}>{WORDS.loadMore}</Button>}
      {stopping && (
        <Sheet open title={`Stop ${workflow.name}?`} onClose={() => setStopping(null)}>
          <DialogLayout
            footer={
              <DialogFooter
                onCancel={() => setStopping(null)}
                confirm={{ label: 'Stop', variant: 'danger', onClick: () => { const r = stopping; setStopping(null); void act(r, 'stop'); } }}
              />
            }
          >
            <p className="wf-switch__line">{stopConfirm(workflow.name, stopping.name)}</p>
          </DialogLayout>
        </Sheet>
      )}
    </section>
  );
}
