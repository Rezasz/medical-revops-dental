import { LANGUAGE_CHOICES, SUITE_MAX_CASES, scenarioOfTurns, type CompareView as CompareViewData, type LanguageCode, type PlaygroundTurn, type TestCase, type TestResultView, type TestRunView, type TestSuiteView, type TestTurn } from '@contracts';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, GitCompare, Pencil, Play, Square, Trash2, X } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { usePolling } from '../../lib/usePolling';
import { Button, Field, Notice, Tag } from '../../ui';
import { STEP_LABELS } from '../playground/labels';
import { Trace } from '../playground/Trace';
import { deleteSuite, fetchRun, fetchRuns, startRun, stopRun, updateSuite } from './api';
import type { TestOptions } from './CaseEditor';
import { CompareDialog } from './CompareDialog';
import { CompareView } from './CompareView';
import { errorText, failureText, runTime, type Names } from './model';
import { PassRate } from './PassRate';

/** While a run is on, the page polls this often; otherwise it reads once and after each action. */
export const RUNNING_POLL_MS = 3_000;
const IDLE_POLL_MS = 60_000;
export const PRUNED_NOTE = 'Trace kept for the last 5 runs.';

export const namesOf = (o: TestOptions | null): Names => ({
  scenarios: Object.fromEntries((o?.scenarios ?? []).map((s) => [s.key, s.title])),
  cards: Object.fromEntries((o?.cards ?? []).map((c) => [c.id, c.title])),
  teams: Object.fromEntries((o?.teams ?? []).map((t) => [t.key, t.name])),
});

const RESULT_TAGS: Record<TestResultView['outcome'], { label: string; tone: 'green' | 'red' | 'orange' | 'muted' }> = {
  passed: { label: 'Passed', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  error: { label: 'Error', tone: 'orange' },
  skipped: { label: 'Skipped', tone: 'muted' },
};

/** A replayed turn as FD-34's Trace reads a Playground turn. */
const asPlaygroundTurn = (t: TestTurn, i: number): PlaygroundTurn => ({
  id: i + 1,
  outcome: t.outcome,
  scenario_key: scenarioOfTurns([t]),
  steps: t.steps,
  tokens_in: t.tokens_in,
  tokens_out: t.tokens_out,
  latency_ms: t.latency_ms,
});

function Turns({ result, names, patientName }: { result: TestResultView; names: Names; patientName: string | null }) {
  const [open, setOpen] = useState<number | null>(null);
  if (result.turns === null) return <p className="small muted">{PRUNED_NOTE}</p>;
  if (result.turns.length === 0) return <p className="small muted">No turn ran.</p>;
  return (
    <ol className="ts-turns">
      {result.turns.map((t, i) => (
        <li key={i} className="ts-turn">
          <p className="ts-turn__in" dir="auto">
            {t.input}
          </p>
          <div className="ts-turn__out">
            <span className="ts-turn__who">Assistant · not sent</span>
            <p dir="auto">{t.reply ?? <span className="muted">No reply</span>}</p>
          </div>
          <div className="ts-turn__steps">
            <span className="ts-turn__icons" aria-label="Steps">
              {t.steps.map((s, k) => {
                const { label, icon: Icon } = STEP_LABELS[s.kind];
                return (
                  <span key={k} className={`ts-step-icon pg-step--${s.kind}`} title={label}>
                    <span className="pg-step__icon">
                      <Icon size={13} aria-hidden />
                    </span>
                  </span>
                );
              })}
            </span>
            <Button small variant="ghost" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
              {open === i ? 'Hide the trace' : 'Show the trace'}
            </Button>
          </div>
          {open === i && <Trace turn={asPlaygroundTurn(t, i)} patientName={patientName} titles={names.scenarios} />}
        </li>
      ))}
    </ol>
  );
}

function Results({ run, results, cases, names }: { run: TestRunView; results: TestResultView[]; cases: TestCase[]; names: Names }) {
  const [open, setOpen] = useState<number | null>(null);
  const caseOf = (id: number) => cases.find((c) => c.id === id) ?? null;
  return (
    <div className="ts-results">
      <div className="ts-results__head">
        <h3 className="section-label">
          Run {run.id} · {runTime(run.started_at)}
        </h3>
        <span className="small muted">
          {run.model} · {run.tokens.toLocaleString('en-US')} tokens
        </span>
      </div>
      {results.length === 0 ? (
        <p className="small muted">{run.state === 'running' ? 'The first cases are running…' : 'No results.'}</p>
      ) : (
        <table className="ts-table">
          <thead>
            <tr>
              <th scope="col">Case</th>
              <th scope="col">Result</th>
              <th scope="col">What went wrong</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => {
              const tag = RESULT_TAGS[r.outcome];
              const lines = r.error_code ? [errorText(r.error_code)] : r.failures.map((f) => failureText(f, names));
              const expanded = open === r.case_id;
              return (
                <Fragment key={r.case_id}>
                  <tr className={`ts-row ${expanded ? 'ts-row--open' : ''}`}>
                    <td data-label="Case">
                      <button type="button" className="ts-row__toggle" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : r.case_id)}>
                        {expanded ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
                        <span dir="auto">{r.case_title}</span>
                      </button>
                    </td>
                    <td data-label="Result">
                      <Tag tone={tag.tone}>{tag.label}</Tag>
                    </td>
                    <td data-label="What went wrong">
                      {lines.length === 0 ? (
                        <span className="muted">—</span>
                      ) : (
                        <ul className="ts-failures">
                          {lines.map((l) => (
                            <li key={l}>{l}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="ts-row__detail">
                      <td colSpan={3}>
                        <Turns result={r} names={names} patientName={caseOf(r.case_id)?.patient?.name ?? null} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** The admin's edit of a suite: its name, language and cases (add, move, remove). */
function SuiteEdit({ suite, cases, onDone, onCancel }: { suite: TestSuiteView; cases: TestCase[]; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState(suite.name);
  const [lang, setLang] = useState<LanguageCode | null>(suite.lang);
  const [ids, setIds] = useState<number[]>(suite.case_ids);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleOf = (id: number) => cases.find((c) => c.id === id)?.title ?? `Case ${id}`;
  const addable = cases.filter((c) => !ids.includes(c.id));
  const move = (i: number, by: -1 | 1) => {
    const next = [...ids];
    const [one] = next.splice(i, 1);
    if (one !== undefined) next.splice(i + by, 0, one);
    setIds(next);
  };
  const save = async () => {
    setBusy(true);
    try {
      await updateSuite(suite.id, { name: name.trim(), lang, case_ids: ids });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ts-suite-edit">
      <div className="ts-suite-edit__row">
        <Field label="Name" value={name} maxLength={80} onChange={setName} />
        <label className="field">
          <span className="field__label">Language</span>
          <select className="select" value={lang ?? ''} onChange={(e) => setLang(e.target.value === '' ? null : (e.target.value as LanguageCode))}>
            <option value="">Any language</option>
            {LANGUAGE_CHOICES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <h3 className="section-label">
        Cases · {ids.length} of {SUITE_MAX_CASES}
      </h3>
      {ids.length === 0 && <p className="small muted">No cases in this suite yet.</p>}
      <ol className="ts-order">
        {ids.map((id, i) => (
          <li key={id} className="ts-order__item">
            <span dir="auto">{titleOf(id)}</span>
            <span className="ts-order__tools">
              <button type="button" className="icon-btn" aria-label={`Move ${titleOf(id)} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp size={15} aria-hidden />
              </button>
              <button type="button" className="icon-btn" aria-label={`Move ${titleOf(id)} down`} disabled={i === ids.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown size={15} aria-hidden />
              </button>
              <button type="button" className="icon-btn" aria-label={`Remove ${titleOf(id)}`} onClick={() => setIds(ids.filter((x) => x !== id))}>
                <X size={15} aria-hidden />
              </button>
            </span>
          </li>
        ))}
      </ol>
      {addable.length > 0 && ids.length < SUITE_MAX_CASES && (
        <label className="field">
          <span className="field__label">Add a case</span>
          <select
            className="select"
            value=""
            onChange={(e) => {
              const id = Number(e.target.value);
              if (id > 0) setIds([...ids, id]);
            }}
          >
            <option value="">Choose a case</option>
            {addable.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="ts-actions-row">
        <Button onClick={() => void save()} busy={busy} disabled={name.trim() === ''}>
          Save suite
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * One suite: its cases, Run suite or Stop, the pass rate per run, and a run's results. Admins edit and run; everyone
 * reads.
 */
export function SuiteDetail({ suite, suites, cases, options, admin, onChanged }: {
  suite: TestSuiteView;
  suites: TestSuiteView[];
  cases: TestCase[];
  options: TestOptions | null;
  admin: boolean;
  onChanged: () => void;
}) {
  const names = namesOf(options);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // FD-105: the dialog, and the comparison it started, which shows here until it is closed.
  const [picking, setPicking] = useState(false);
  const [comparison, setComparison] = useState<CompareViewData | null>(null);
  const running = suite.latest_run?.state === 'running';
  const elsewhere = suites.find((s) => s.id !== suite.id && s.latest_run?.state === 'running') ?? null;

  const runs = usePolling(() => fetchRuns(suite.id), [suite.id, suite.latest_run?.id, suite.latest_run?.state], running ? RUNNING_POLL_MS : IDLE_POLL_MS);
  const shownId = selected ?? runs.data?.runs[0]?.id ?? null;
  const shownRunning = runs.data?.runs.find((r) => r.id === shownId)?.state === 'running';
  const detail = usePolling(() => (shownId === null ? Promise.resolve(null) : fetchRun(shownId)), [shownId, suite.latest_run?.state], shownRunning ? RUNNING_POLL_MS : IDLE_POLL_MS);

  useEffect(() => {
    setSelected(null);
    setEditing(false);
    setNotice(null);
    setPicking(false);
    setComparison(null);
  }, [suite.id]);

  /** `gone`: the suite was deleted, so its runs are not read again (they would answer 404). */
  const act = async (fn: () => Promise<unknown>, gone = false) => {
    setBusy(true);
    try {
      await fn();
      setNotice(null);
      setSelected(null);
      onChanged();
      if (!gone) void runs.refresh();
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    if (window.confirm(`Delete the suite "${suite.name}"? Its cases stay; its runs go.`)) void act(() => deleteSuite(suite.id), true);
  };

  const langName = LANGUAGE_CHOICES.find((l) => l.code === suite.lang)?.name ?? null;
  const runReason = suite.case_ids.length === 0 ? 'Add a case to run this suite.' : elsewhere ? `“${elsewhere.name}” is running. One suite runs at a time.` : null;

  return (
    <section className="card ts-suite" aria-label={`Suite ${suite.name}`}>
      <div className="ts-suite__head">
        <div className="ts-suite__title">
          <h2 dir="auto">{suite.name}</h2>
          {langName && <Tag tone="teal">{langName}</Tag>}
          <span className="small muted">
            {suite.case_ids.length} {suite.case_ids.length === 1 ? 'case' : 'cases'}
          </span>
        </div>
        {admin && !editing && (
          <div className="ts-suite__tools">
            {running ? (
              <Button variant="danger" onClick={() => suite.latest_run && void act(() => stopRun(suite.latest_run?.id ?? 0))} busy={busy}>
                <Square size={14} aria-hidden />
                Stop
              </Button>
            ) : (
              <Button onClick={() => void act(() => startRun(suite.id))} disabled={runReason !== null} busy={busy}>
                <Play size={14} aria-hidden />
                Run suite
              </Button>
            )}
            <Button variant="secondary" onClick={() => setPicking(true)} disabled={running || runReason !== null}>
              <GitCompare size={14} aria-hidden />
              Compare models
            </Button>
            <button type="button" className="icon-btn" aria-label="Edit this suite" onClick={() => setEditing(true)} disabled={running}>
              <Pencil size={16} aria-hidden />
            </button>
            <button type="button" className="icon-btn" aria-label="Delete this suite" onClick={remove}>
              <Trash2 size={16} aria-hidden />
            </button>
          </div>
        )}
      </div>
      {admin && !editing && !running && runReason && <p className="small muted ts-suite__reason">{runReason}</p>}
      {notice && <Notice tone="error">{notice}</Notice>}

      {editing ? (
        <SuiteEdit
          suite={suite}
          cases={cases}
          onCancel={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            onChanged();
          }}
        />
      ) : (
        <>
          <h3 className="section-label">Cases</h3>
          {suite.case_ids.length === 0 ? (
            <p className="small muted">No cases in this suite yet.</p>
          ) : (
            <ol className="ts-order" aria-label="Cases in this suite">
              {suite.case_ids.map((id) => (
                <li key={id} className="ts-order__item">
                  <span dir="auto">{cases.find((c) => c.id === id)?.title ?? `Case ${id}`}</span>
                </li>
              ))}
            </ol>
          )}
          <h3 className="section-label">Pass rate per run</h3>
          {runs.error && <Notice tone="error">{runs.error}</Notice>}
          <PassRate runs={runs.data?.runs ?? []} selected={shownId} onSelect={setSelected} />
          {comparison && (
            <CompareView
              key={comparison.id}
              initial={comparison}
              names={names}
              renderTurns={(result, caseId) => <Turns result={result} names={names} patientName={cases.find((c) => c.id === caseId)?.patient?.name ?? null} />}
              onClose={() => setComparison(null)}
              onSettled={onChanged}
            />
          )}
          {detail.data && <Results run={detail.data.run} results={detail.data.results} cases={cases} names={names} />}
        </>
      )}
      {picking && (
        <CompareDialog
          suite={suite}
          onClose={() => setPicking(false)}
          onStarted={(view) => {
            setPicking(false);
            setComparison(view);
            onChanged();
          }}
        />
      )}
    </section>
  );
}
