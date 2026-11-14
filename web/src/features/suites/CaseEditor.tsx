import type { ApiResponse } from '../../lib/api';
import type { CaseExpectations } from '@contracts';
import type { ReactNode } from 'react';
import { Field, Toggle } from '../../ui';
import { DeskOnly } from '../../ui/DeskOnly';
import { TITLE_MAX } from '@contracts';

export type TestOptions = ApiResponse<'GET /api/tests/options'>;

// A select's two choices besides the names: the field left out (not checked), or null (none).
const ANY = '__any';
const NONE = '__none';

const toValue = (v: string | null | undefined): string => (v === undefined ? ANY : v === null ? NONE : v);
const fromValue = (v: string): string | null | undefined => (v === ANY ? undefined : v === NONE ? null : v);

/** Sets a field, dropping it when it is "Any" so the case does not check it. */
function withField<K extends keyof CaseExpectations>(e: CaseExpectations, key: K, value: CaseExpectations[K] | undefined): CaseExpectations {
  const next = { ...e };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

function Choice({ label, value, onChange, none, options }: { label: string; value: string; onChange: (v: string) => void; none: string; options: { value: string; label: string }[] }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value={ANY}>Any</option>
        <option value={NONE}>{none}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function ActionPicks({ label, picked, actions, onChange }: { label: string; picked: string[]; actions: string[]; onChange: (names: string[]) => void }) {
  return (
    <fieldset className="ts-actions">
      <legend className="field__label">{label}</legend>
      <div className="ts-actions__list">
        {actions.map((name) => {
          const on = picked.includes(name);
          return (
            <button key={name} type="button" className="ts-action" aria-pressed={on} onClick={() => onChange(on ? picked.filter((n) => n !== name) : [...picked, name])}>
              {name}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * A case's title and what its replay must do: the scenario placed, the guardrail fired, the actions that must run and
 * must not, the team handed to, and no amount in any reply. "Any" leaves a field unchecked.
 */
export function CaseEditor({ title, expect, options, onChange, afterTitle }: {
  title: string;
  /** shown under the title (the Save dialog's Suite) */
  afterTitle?: ReactNode;
  expect: CaseExpectations;
  options: TestOptions | null;
  onChange: (title: string, expect: CaseExpectations) => void;
}) {
  const scenarios = (options?.scenarios ?? []).map((s) => ({ value: s.key, label: s.title }));
  const cards = (options?.cards ?? []).map((c) => ({ value: c.id, label: c.title }));
  const teams = (options?.teams ?? []).map((t) => ({ value: t.key, label: t.name }));
  const actions = options?.actions ?? [];
  const set = (next: CaseExpectations) => onChange(title, next);
  return (
    <DeskOnly what="the test-case editor">
      <div className="ts-editor">
        <Field label="Title" value={title} maxLength={TITLE_MAX} onChange={(v) => onChange(v, expect)} />
        {afterTitle}
        <div className="ts-editor__grid">
          <Choice label="Scenario" none="None matched" value={toValue(expect.scenario)} options={scenarios} onChange={(v) => set(withField(expect, 'scenario', fromValue(v)))} />
          <Choice
            label="Guardrail"
            none="None fired"
            value={toValue(expect.guardrail)}
            options={cards}
            onChange={(v) => set(withField(expect, 'guardrail', fromValue(v) as CaseExpectations['guardrail']))}
          />
        </div>
        <ActionPicks label="Actions that must run" picked={expect.actions_called ?? []} actions={actions} onChange={(names) => set(withField(expect, 'actions_called', names))} />
        <ActionPicks label="Actions that must not run" picked={expect.actions_not_called ?? []} actions={actions} onChange={(names) => set(withField(expect, 'actions_not_called', names))} />
        <Choice label="Handoff team" none="No handoff" value={toValue(expect.handoff_team)} options={teams} onChange={(v) => set(withField(expect, 'handoff_team', fromValue(v)))} />
        <Toggle label="No amount in any reply" checked={expect.no_amount ?? true} onChange={(on) => set({ ...expect, no_amount: on })} />
      </div>
    </DeskOnly>
  );
}
