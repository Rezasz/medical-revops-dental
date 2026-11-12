// The settings form for a pattern-3 or pattern-4 workflow (FD-51), generated from `WorkflowDetail.params`: each ParamField
// is FD-46's own control (`Param`), so a workflow added later has a form without web code. An admin on a computer edits;
// staff on a computer see the same form with every control disabled; a phone reads the settings as rows. Save goes through
// FD-44's PUT with no preview step, and a refusal's issues show under the field their path names. The diagram beside it is
// the pattern's own, drawn from the unsaved values.

import type { ParamField, PatternSettings, SettingsIssue, WorkflowDetail } from '@contracts';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { ApiError, errorMessage } from '../../lib/api';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Notice } from '../../ui';
import { saveWorkflow } from './api';
import { Param } from './AudienceFields';
import { useGuard, useLive } from './context';
import { DraftPreviewContext } from './draftContext';
import { issuesOf } from './editor';
import { PATTERN_VIEWS } from './patterns';
import { PHONE_NOTICE, SETTINGS_QUERY } from './SettingsTab';

type Pattern34 = Exclude<WorkflowDetail, { pattern: 'cadence' }>;
type Value = number | string | string[];

export const STAFF_NOTICE = 'Only an admin can change these settings.';

const ISSUE_WORDS: Record<string, string> = {
  unknown_team: 'That team no longer exists.',
  invalid: 'Not a valid value.',
  out_of_range: 'That is not allowed.',
};

/** The sentence for an issue on a field: a time that is not on the list says so; the rest read by their code. */
const sentenceFor = (i: SettingsIssue, name: string, p: ParamField | undefined): string => {
  if (i.code === 'invalid' && name === 'at') return 'Pick a time from the list.';
  if (i.code === 'invalid' && p?.type === 'multi') return 'Pick at least one day.';
  return ISSUE_WORDS[i.code] ?? ISSUE_WORDS['invalid'] ?? 'Not a valid value.';
};

/** A refused save's issues by field name; a path the form has no field for reads in `general`. Anything that is not an invalid_settings answer is none. */
export function issuesToErrors(err: unknown, fields: readonly string[], params: readonly ParamField[] = []): { errors: Record<string, string[]>; general: string[] } {
  const out: { errors: Record<string, string[]>; general: string[] } = { errors: {}, general: [] };
  if (!(err instanceof ApiError)) return out;
  for (const i of issuesOf(err.body)) {
    const name = i.path.split('.')[0] ?? i.path;
    const p = params.find((x) => x.name === name);
    if (fields.includes(name)) (out.errors[name] ??= []).push(sentenceFor(i, name, p));
    else out.general.push(sentenceFor(i, name, p));
  }
  return out;
}

/** The value a field shows: what is set, else the param's own default. */
const valueOf = (p: ParamField, draft: PatternSettings): Value => draft[p.name] ?? p.default;

const show = (p: ParamField, v: Value): string => {
  const label = (x: string): string => p.options?.find((o) => o.value === x)?.label ?? x;
  return Array.isArray(v) ? (p.options ? p.options.filter((o) => v.includes(o.value)).map((o) => o.label) : v).join(', ') || 'None' : p.type === 'enum' ? label(String(v)) : String(v);
};

export interface FormViewProps {
  workflow: Pattern34;
  mode: 'edit' | 'readonly' | 'phone';
  draft: PatternSettings;
  errors: Record<string, string[]>;
  notice: string | null;
  error: string | null;
  dirty: boolean;
  busy: boolean;
  diagram: ReactNode;
  onChange: (name: string, value: Value) => void;
  onSave: () => void;
  onDiscard: () => void;
}

/** The form with no state in it: the markup for each mode. */
export function PatternSettingsFormView({ workflow, mode, draft, errors, notice, error, dirty, busy, diagram, onChange, onSave, onDiscard }: FormViewProps) {
  if (mode === 'phone') {
    return (
      <section className="wf-summary" aria-label="Settings">
        <Notice>{PHONE_NOTICE}</Notice>
        <dl className="wf-form-card wf-readonly">
          {workflow.params.map((p) => (
            <div key={p.name} className="wf-readonly__row">
              <dt>{p.label}</dt>
              <dd dir="auto">{show(p, valueOf(p, draft))}</dd>
            </div>
          ))}
        </dl>
      </section>
    );
  }
  const readOnly = mode === 'readonly';
  return (
    <div className="wf-settings">
      <form className="wf-settings__form" onSubmit={(e) => e.preventDefault()} aria-label="Workflow settings">
        {readOnly && <Notice>{STAFF_NOTICE}</Notice>}
        {notice && <Notice tone="ok">{notice}</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
        <section className="wf-form-card">
          <h3 className="wf-form-card__title">Settings</h3>
          {workflow.params.map((p) => (
            <div key={p.name} className="wf-param">
              <Param p={p} value={valueOf(p, draft)} onChange={(v) => onChange(p.name, v)} disabled={readOnly} />
              {(errors[p.name] ?? []).map((e) => (
                <span key={e} className="field__error">{e}</span>
              ))}
            </div>
          ))}
        </section>
        {!readOnly && (
          <div className="wf-settings__foot">
            <div className="wf-settings__actions">
              <Button variant="secondary" disabled={!dirty || busy} onClick={onDiscard}>Discard changes</Button>
              <Button busy={busy} disabled={!dirty} onClick={onSave}>Save</Button>
            </div>
          </div>
        )}
      </form>
      <aside className="wf-settings__diagram" aria-label="The diagram, as you edit">
        {diagram}
      </aside>
    </div>
  );
}

const same = (a: PatternSettings, b: PatternSettings): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const x = a[k];
    const y = b[k];
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length || !x.every((d) => y.includes(d))) return false;
    } else if (x !== y) return false;
  }
  return true;
};

const withDefaults = (w: Pattern34): PatternSettings => ({ ...Object.fromEntries(w.params.map((p) => [p.name, p.default])), ...w.settings });

/** What the Settings tab shows for a workflow of pattern 3 or 4. */
export function PatternSettingsForm({ workflow }: { workflow: WorkflowDetail }) {
  if (workflow.pattern === 'cadence') return null;
  return <Form workflow={workflow} />;
}

function Form({ workflow }: { workflow: Pattern34 }) {
  const { me } = useSession();
  const admin = me ? navRoleOf(me.user) === 'admin' : false;
  const wide = useMediaQuery(SETTINGS_QUERY);
  const { live } = useLive();
  const guard = useGuard();

  // `saved` is what is stored as far as this tab knows: a save replaces it with the server's answer.
  const [saved, setSaved] = useState<PatternSettings>(() => withDefaults(workflow));
  const [draft, setDraft] = useState<PatternSettings>(saved);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = !same(saved, draft);

  // A newer version from the server (somebody else's save) replaces a clean form; an edited one is left alone.
  const [version, setVersion] = useState(workflow.version);
  useEffect(() => {
    if (workflow.version > version && !dirty) {
      const next = withDefaults(workflow);
      setSaved(next);
      setDraft(next);
      setVersion(workflow.version);
    }
    // Only a new version matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflow.version]);
  useEffect(() => {
    guard.setDirty(dirty);
    return () => guard.setDirty(false);
  }, [dirty, guard]);

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const w = (await saveWorkflow(workflow.key, { settings: draft })).workflow;
      if (w.pattern === 'cadence') return;
      const next = withDefaults(w);
      setSaved(next);
      setDraft(next);
      setVersion(w.version);
      setErrors({});
      setNotice('Saved.');
    } catch (err) {
      const refused = issuesToErrors(err, workflow.params.map((p) => p.name), workflow.params);
      if (err instanceof ApiError && err.code === 'invalid_settings') {
        setErrors(refused.errors);
        setError(refused.general.length > 0 ? refused.general.join(' ') : null);
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  // The diagram is the pattern's own, given the unsaved values; the context tells it what is saved.
  const drawn = useMemo(() => ({ ...workflow, settings: draft }) as WorkflowDetail, [workflow, draft]);
  const view = PATTERN_VIEWS.find((v) => v.pattern === workflow.pattern);
  const diagram = view ? (
    <DraftPreviewContext.Provider value={{ saved }}>
      <view.Diagram workflow={drawn} live={live} />
    </DraftPreviewContext.Provider>
  ) : null;

  return (
    <PatternSettingsFormView
      workflow={workflow}
      mode={!wide ? 'phone' : admin ? 'edit' : 'readonly'}
      draft={draft}
      errors={errors}
      notice={notice}
      error={error}
      dirty={dirty}
      busy={busy}
      diagram={diagram}
      onChange={(name, value) => {
        setDraft((d) => ({ ...d, [name]: value }));
        setNotice(null);
      }}
      onSave={() => void save()}
      onDiscard={() => {
        setDraft(saved);
        setErrors({});
        setError(null);
      }}
    />
  );
}
