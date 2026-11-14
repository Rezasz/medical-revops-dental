import type { AudienceInfo, CadenceSettings, CadenceStep, ExitCondition, SettingsIssue, WorkflowDetail } from '@contracts';
import { EXIT_CONDITIONS } from '@contracts';
import { Bot, ClipboardList, Mail, MessageSquare, Phone, ShieldCheck, User, Users, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useReducer, useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { ApiError, errorMessage } from '../../lib/api';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Field, Notice, Select } from '../../ui';
import { DeskOnly } from '../../ui/DeskOnly';
import { saveWorkflow } from './api';
import { AudienceFields, NumberField } from './AudienceFields';
import { buildCadenceFlow, diagramLabel } from './cadenceFlow';
import { cadenceLive, useGuard, useLive } from './context';
import { FlowSvg } from './diagram/FlowDiagram';
import {
  canAddStep,
  CAP_MAX,
  CAP_MIN,
  confirmLeave,
  firstIssueTarget,
  focusTarget,
  isDirty,
  issuesByField,
  issuesOf,
  liveForDraft,
  opensReview,
  orderIssues,
  reduceDraft,
  saveBody,
  savePath,
  stepErrors,
  versionLine,
  type Draft,
} from './editor';
import { DiagramBox } from './LiveDiagram';
import { EXIT_WORDS, GOAL_WORDS, offsetMark, paramWords, samplePreview, stepKindWords, WORDS } from './model';
import { PATTERN_VIEWS } from './patterns';
import { SaveDialog } from './SaveDialog';
import { KIND_OPTIONS, MISSING, StepCard } from './StepCard';
import { scenarioOptions } from './editor';
import { useGuardrailTitles, usePracticeName, useScenarioList } from './useNames';

/** From this width the Settings tab is the editor; below it, a read-only summary (spec §6.13). */
export const SETTINGS_QUERY = '(min-width: 768px)';
export const READ_ONLY_NOTICE = 'Only an admin can change outreach workflows.';
export const PHONE_NOTICE = 'Edit workflows on a computer.';
export const OTHER_NOTICE = 'Settings for this workflow are edited by an admin through the API for now.';

const draftOf = (w: WorkflowDetail & { pattern: 'cadence' }): Draft => ({ name: w.name, description: w.description, settings: w.settings });
const firstLine = (t: string): string => t.split('\n')[0] ?? '';
const clip = (t: string, n = 60): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** A step as one line: "−30d · SMS or email · Hi Alex, it's…", or "Missing scenario" in the danger tone for a scenario that is gone. */
export function SummaryLine({ step, practice, scenarios, teams }: {
  step: CadenceStep;
  practice: string;
  scenarios: { key: string; title: string }[] | null;
  teams: Record<string, string>;
}) {
  const text = step.kind === 'task' ? step.title : samplePreview(firstLine(step.kind === 'call' ? step.fallback.template : step.template), practice);
  const missing = step.kind === 'assistant' && scenarioOptions(scenarios, step.scenario_key).missing;
  const titles = Object.fromEntries((scenarios ?? []).map((s) => [s.key, s.title]));
  return (
    <li className="wf-summary__step">
      <span className="wf-summary__mark">{offsetMark(step.timing)}</span>
      <span dir="auto">
        {step.label?.trim() || stepKindWords(step, { teams, scenarios: titles })}
        {missing && <> · <span className="wf-missing">{MISSING}</span></>} · {clip(text)}
      </span>
    </li>
  );
}

/** The read-only summary of a cadence (phones): its audience, then its steps as lines. */
export function SettingsSummary({ workflow, practice, scenarios }: {
  workflow: WorkflowDetail & { pattern: 'cadence' };
  practice: string;
  scenarios: { key: string; title: string }[] | null;
}) {
  const teams = Object.fromEntries(workflow.teams.map((t) => [t.key, t.name]));
  return (
    <section className="wf-summary" aria-label="Settings">
      <Notice>{PHONE_NOTICE}</Notice>
      <div className="wf-form-card">
        <h3 className="wf-form-card__title">Audience</h3>
        <p className="wf-summary__audience"><span className="wf-audience"><span className="wf-audience__dot" aria-hidden />{workflow.audience.label}</span></p>
        <p className="muted small">{paramWords(workflow.audience, workflow.settings.audience.params)}</p>
      </div>
      <div className="wf-form-card">
        <h3 className="wf-form-card__title">Steps</h3>
        <ol className="wf-summary__steps">
          {workflow.settings.steps.map((s) => (
            <SummaryLine key={s.id} step={s} practice={practice} scenarios={scenarios} teams={teams} />
          ))}
        </ol>
      </div>
    </section>
  );
}

/** Patterns 3-4 until FD-51 adds their form: the settings as read-only rows, and who edits them. */
export function OtherSettings({ workflow }: { workflow: Exclude<WorkflowDetail, { pattern: 'cadence' }> }) {
  const view = PATTERN_VIEWS.find((v) => v.pattern === workflow.pattern);
  if (view?.Settings) return <view.Settings workflow={workflow} />;
  const label = (name: string): string => workflow.params.find((p) => p.name === name)?.label ?? name.replace(/_/g, ' ');
  const show = (v: number | string | string[] | null): string => (v === null ? '—' : Array.isArray(v) ? v.join(', ') : String(v));
  return (
    <section className="wf-summary" aria-label="Settings">
      <Notice>{OTHER_NOTICE}</Notice>
      <dl className="wf-form-card wf-readonly">
        {Object.entries(workflow.settings).map(([k, v]) => (
          <div key={k} className="wf-readonly__row">
            <dt>{label(k)}</dt>
            <dd dir="auto">{show(v)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const iconOf = (step: CadenceStep): LucideIcon =>
  step.kind === 'message' ? (step.channel === 'email' ? Mail : MessageSquare) : step.kind === 'assistant' ? Bot : step.kind === 'call' ? Phone : ClipboardList;

/** Brings a card into view and focuses it: the box you clicked in the diagram, `?step=`, the first issue. */
function focusCard(key: string): void {
  const el = document.getElementById(`wf-card-${key}`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.focus({ preventScroll: true });
}

/** The value, a moment later: the diagram redraws 150 ms after the last change. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function ExitsFields({ settings, goal, onToggle, disabled }: { settings: CadenceSettings; goal: ExitCondition | null; onToggle: (e: ExitCondition) => void; disabled: boolean }) {
  return (
    <fieldset className="wf-exits" disabled={disabled}>
      <legend className="field__label">A patient leaves the workflow when</legend>
      {EXIT_CONDITIONS.map((e) => (
        <label key={e} className="wf-check">
          <input type="checkbox" checked={settings.exit_on.includes(e)} onChange={() => onToggle(e)} />
          <span>{GOAL_WORDS[e]}{e === goal ? ' (the goal)' : ''}</span>
        </label>
      ))}
      <label className="wf-check">
        <input type="checkbox" checked disabled readOnly />
        <span>Opted out: always</span>
      </label>
    </fieldset>
  );
}

function CadenceEditor({ workflow, admin }: { workflow: WorkflowDetail & { pattern: 'cadence' }; admin: boolean }) {
  const practice = usePracticeName();
  const scenarios = useScenarioList();
  const cardTitles = useGuardrailTitles();
  const { live } = useLive();
  const guard = useGuard();
  const search = useSearch();

  // `base` is what is saved, as far as this tab knows: a save replaces it with the server's answer.
  const [base, setBase] = useState(workflow);
  const saved = useMemo(() => draftOf(base), [base]);
  const [draft, dispatch] = useReducer(reduceDraft, saved);
  const [issues, setIssues] = useState<SettingsIssue[]>([]);
  const [issueTick, setIssueTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const dirty = isDirty(saved, draft);
  const readOnly = !admin;

  // A newer version from the server (somebody else's save) replaces a clean form; an edited one is left alone.
  useEffect(() => {
    if (workflow.version > base.version && !isDirty(draftOf(base), draft)) {
      setBase(workflow);
      dispatch({ type: 'reset', to: draftOf(workflow) });
    }
    // Only a new version matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflow.version]);

  useEffect(() => {
    guard.setDirty(dirty);
    return () => guard.setDirty(false);
  }, [dirty, guard]);
  useEffect(() => {
    if (!dirty) return;
    const before = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
    };
    // A link inside the app asks first; the browser asks for a reload or a closed tab.
    const click = (e: MouseEvent): void => {
      const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (!a || !(a.getAttribute('href') ?? '').startsWith('/')) return;
      if (!confirmLeave(true, (m) => window.confirm(m))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', before);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', before);
      document.removeEventListener('click', click, true);
    };
  }, [dirty]);

  // `?step=<id>` on load: that step's card, scrolled to and focused; an unknown id is ignored.
  const wanted = search.get('step');
  useEffect(() => {
    const id = focusTarget(wanted, draft.settings.steps);
    if (id) focusCard(id);
    // Once, on load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const steps = draft.settings.steps;
  const audience: AudienceInfo = base.audience;
  const byField = useMemo(() => {
    const known = [...issues, ...orderIssues(steps).filter((o) => !issues.some((i) => i.path === o.path && i.code === o.code))];
    return issuesByField(known, steps, { cardTitles, params: audience.params, values: draft.settings.audience.params });
  }, [issues, steps, cardTitles, audience.params, draft.settings.audience.params]);
  // The first issue's card scrolls into view after each refused save.
  useEffect(() => {
    if (issueTick === 0) return;
    const target = firstIssueTarget(issues, steps);
    if (target) requestAnimationFrame(() => focusCard(target));
    // Only a new refusal moves the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issueTick]);

  const teams = workflow.teams;
  const fields = base.fields;
  const names = useMemo(() => ({ teams: Object.fromEntries(teams.map((t) => [t.key, t.name])), scenarios: Object.fromEntries((scenarios ?? []).map((s) => [s.key, s.title])), practice }), [teams, scenarios, practice]);
  // The diagram redraws from the draft 150 ms after each change, keeping the last counts of steps that still exist.
  const shown = useDebounced(draft.settings, 150);
  const counts = liveForDraft(cadenceLive(live), saved.settings, shown);
  const flow = useMemo(() => buildCadenceFlow(shown, audience, counts, names), [shown, audience, counts, names]);
  const icons = useMemo<Record<string, LucideIcon>>(() => ({ audience: Users, checks: ShieldCheck, assistant: Bot, staff: User, ...Object.fromEntries(shown.steps.map((s) => [`step:${s.id}`, iconOf(s)])) }), [shown.steps]);

  const patchStep = (id: string, patch: Partial<CadenceStep>): void => {
    // A new kind starts from something the server will take: the first scenario, the first team.
    const extra: Partial<CadenceStep> = {};
    if (patch.kind === 'assistant' && scenarios?.[0]) Object.assign(extra, { scenario_key: scenarios[0].key });
    if (patch.kind === 'task' && teams[0]) Object.assign(extra, { team_key: teams[0].key });
    dispatch({ type: 'step.set', id, patch: { ...patch, ...extra } });
  };

  const refused = (list: SettingsIssue[]): void => {
    setIssues(list);
    setIssueTick((n) => n + 1);
    setNotice(null);
  };
  const adopt = (w: WorkflowDetail): void => {
    if (w.pattern !== 'cadence') return;
    setBase(w);
    dispatch({ type: 'reset', to: draftOf(w) });
    setIssues([]);
    setError(null);
    setReviewing(false);
    setNotice('Saved.');
  };
  const save = async (): Promise<void> => {
    if (savePath(workflow.status) === 'review') {
      setReviewing(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      adopt((await saveWorkflow(base.key, saveBody(saved, draft))).workflow);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_settings') refused(issuesOf(err.body));
      // Switched on since this tab last read it: the review dialog previews and saves with a token.
      else if (err instanceof ApiError && opensReview(err.code)) setReviewing(true);
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const goal = audience.goal;
  const kindIn = (id: string) => KIND_OPTIONS.find((k) => k.value === id)?.label;
  void kindIn;
  const general = (field: string): string | null => byField[`general:${field}`]?.[0] ?? null;

  return (
    <div className="wf-settings">
      <form className="wf-settings__form" onSubmit={(e) => e.preventDefault()} aria-label="Workflow settings">
        {readOnly && <Notice>{READ_ONLY_NOTICE}</Notice>}
        {notice && <Notice tone="ok">{notice}</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
        {byField['general:settings'] && <Notice tone="error">{byField['general:settings'].join(' ')}</Notice>}

        <section id="wf-card-general" className="wf-form-card" tabIndex={-1}>
          <h3 className="wf-form-card__title">About</h3>
          <Field label="Name" value={draft.name} maxLength={80} disabled={readOnly} error={general('name')} onChange={(v) => dispatch({ type: 'meta.set', name: v })} />
          <Field label="Description" multiline rows={2} maxLength={300} value={draft.description} disabled={readOnly} onChange={(v) => dispatch({ type: 'meta.set', description: v })} />
        </section>

        <section id="wf-card-audience" className="wf-form-card" tabIndex={-1}>
          <h3 className="wf-form-card__title">Audience</h3>
          <AudienceFields audience={audience} params={draft.settings.audience.params} disabled={readOnly} errors={[...(byField['audience:params'] ?? []), ...(byField['audience:key'] ?? [])]} onChange={(name, value) => dispatch({ type: 'params.set', name, value })} />
        </section>

        <section className="wf-form-card">
          <h3 className="wf-form-card__title">Steps</h3>
          <ol className="wf-steps">
            {steps.map((s, i) => (
              <StepCard
                key={s.id}
                step={s}
                index={i}
                count={steps.length}
                anchor={audience.anchor}
                anchorLabel={audience.anchor === 'date' ? 'the due date' : 'the start'}
                fields={fields}
                scenarios={scenarios}
                teams={teams}
                practice={practice}
                disabled={readOnly}
                errors={stepErrors(byField, s.id)}
                onPatch={(patch) => patchStep(s.id, patch)}
                onMove={(dir) => dispatch({ type: 'step.move', id: s.id, dir })}
                onRemove={() => dispatch({ type: 'step.remove', id: s.id })}
              />
            ))}
          </ol>
          {!readOnly && <AddStep disabled={!canAddStep(draft)} onAdd={(kind) => dispatch({ type: 'step.add', kind, ...(scenarios?.[0] ? { scenario_key: scenarios[0].key } : {}), ...(teams[0] ? { team_key: teams[0].key } : {}) })} />}
        </section>

        <section className="wf-form-card">
          <h3 className="wf-form-card__title">Exits</h3>
          <ExitsFields settings={draft.settings} goal={goal} disabled={readOnly} onToggle={(exit) => dispatch({ type: 'exit.toggle', exit })} />
          {byField['general:exit_on'] && <span className="field__error">{byField['general:exit_on'].join(' ')}</span>}
        </section>

        <section className="wf-form-card">
          <h3 className="wf-form-card__title">When the steps run out</h3>
          <Select<string>
            label="Create a task for"
            value={draft.settings.on_exhausted?.team_key ?? ''}
            options={[{ value: '', label: 'Nothing' }, ...teams.map((t) => ({ value: t.key, label: t.name }))]}
            disabled={readOnly}
            onChange={(k) => !readOnly && dispatch({ type: 'exhausted.set', value: k === '' ? null : { team_key: k, title: draft.settings.on_exhausted?.title ?? 'No reply to our messages' } })}
          />
          {draft.settings.on_exhausted && (
            <Field label="Task title" value={draft.settings.on_exhausted.title} maxLength={120} disabled={readOnly} onChange={(v) => draft.settings.on_exhausted && dispatch({ type: 'exhausted.set', value: { ...draft.settings.on_exhausted, title: v } })} />
          )}
          {(byField['general:on_exhausted'] ?? []).map((e) => (
            <span key={e} className="field__error">{e}</span>
          ))}
        </section>

        <section className="wf-form-card">
          <h3 className="wf-form-card__title">Daily cap</h3>
          <NumberField
            label={`Patients a day (${CAP_MIN} to ${CAP_MAX})`}
            value={draft.settings.daily_cap}
            disabled={readOnly}
            error={general('daily_cap')}
            hint={`Up to ${draft.settings.daily_cap} patients a day (each patient still gets at most 1 message a day and 3 a week)`}
            onCommit={(value) => dispatch({ type: 'cap.set', value })}
          />
        </section>

        <div className="wf-settings__foot">
          <p className="muted small wf-settings__version">{versionLine(base.version, base.updated_at, base.updated_by)}</p>
          {!readOnly && (
            <div className="wf-settings__actions">
              <Button variant="secondary" disabled={!dirty || busy} onClick={() => { dispatch({ type: 'reset', to: saved }); setIssues([]); setError(null); }}>Discard changes</Button>
              <Button busy={busy} disabled={!dirty} onClick={() => void save()}>{savePath(workflow.status) === 'review' ? 'Review and save' : 'Save'}</Button>
            </div>
          )}
        </div>
      </form>

      <aside className="wf-settings__diagram" aria-label="The diagram, as you edit">
        <DiagramBox>
          <FlowSvg flow={flow} label={diagramLabel(shown, audience)} icons={icons} hint={WORDS.diagramEditHint} onSelect={(id) => (id === 'audience' ? focusCard('audience') : id.startsWith('step:') && focusCard(id.slice('step:'.length)))} />
        </DiagramBox>
      </aside>

      {reviewing && (
        <SaveDialog workflowKey={base.key} name={draft.name || base.name} saved={saved} draft={draft} teams={teams} onClose={() => setReviewing(false)} onSaved={adopt} onIssues={refused} />
      )}
    </div>
  );
}

function AddStep({ disabled, onAdd }: { disabled: boolean; onAdd: (kind: CadenceStep['kind']) => void }) {
  const [kind, setKind] = useState<CadenceStep['kind']>('message');
  return (
    <div className="wf-addstep">
      <Select<CadenceStep['kind']> label="Add a step" value={kind} options={KIND_OPTIONS} onChange={setKind} />
      <Button variant="secondary" disabled={disabled} onClick={() => onAdd(kind)}>Add step</Button>
    </div>
  );
}

/** The Settings tab (FD-46): the editor for an admin on a computer, the same form read-only for staff, a summary on a phone. */
export function SettingsTab({ workflow }: { workflow: WorkflowDetail }) {
  const { me } = useSession();
  const admin = me ? navRoleOf(me.user) === 'admin' : false;
  const wide = useMediaQuery(SETTINGS_QUERY);
  const practice = usePracticeName();
  const scenarios = useScenarioList();
  if (workflow.pattern !== 'cadence') return <OtherSettings workflow={workflow} />;
  if (!wide) return <SettingsSummary workflow={workflow} practice={practice} scenarios={scenarios} />;
  // The summary above already answers below 768px; the wrap keeps the editor desk-only if that query ever moves.
  return (
    <DeskOnly what="the cadence editor">
      <CadenceEditor workflow={workflow} admin={admin} />
    </DeskOnly>
  );
}
