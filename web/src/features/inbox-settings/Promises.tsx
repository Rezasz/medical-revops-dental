import type { PromiseTarget, PromiseTargets } from '@contracts';
import { useEffect, useState } from 'react';
import { Button, Card, Notice, Spinner, Toast, useAction } from '../../ui';
import { loadPromises, savePromises, useLoad, writeErrorText } from './api';
import { targetErrors, targetText } from './model';

const ROWS: { name: keyof PromiseTargets; label: string }[] = [
  { name: 'first_reply', label: 'First reply after a handoff' },
  { name: 'urgent_first_reply', label: 'First reply, urgent' },
  { name: 'clinical_first_reply', label: 'First reply, Clinical' },
  { name: 'next_reply', label: 'Next reply' },
  { name: 'resolution', label: 'Resolved within' },
  { name: 'approval', label: 'Draft approval' },
  { name: 'exception', label: 'Operations items' },
];

type Unit = 'minutes' | 'business_days';
/** What is typed: the number as text, so an empty or half-typed field is not lost, and its unit. */
type Cell = { unit: Unit; text: string };
type Form = Record<keyof PromiseTargets, Cell>;

const cellOf = (t: PromiseTarget): Cell => ('business_days' in t ? { unit: 'business_days', text: String(t.business_days) } : { unit: 'minutes', text: String(t.minutes) });

/** An empty field is NaN, which targetErrors refuses. */
const numberOf = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

const targetOf = (c: Cell): PromiseTarget => (c.unit === 'minutes' ? { minutes: numberOf(c.text) } : { business_days: numberOf(c.text) });

const formOf = (targets: PromiseTargets): Form => Object.fromEntries(ROWS.map((r) => [r.name, cellOf(targets[r.name])])) as Form;
const targetsOf = (form: Form): PromiseTargets => Object.fromEntries(ROWS.map((r) => [r.name, targetOf(form[r.name])])) as unknown as PromiseTargets;

/** The form, given its values. `errors` shows beside the fields that have one. */
export function PromiseForm({ form, errors, busy, error, dirty, onChange, onSave }: {
  form: Form;
  errors: Partial<Record<keyof PromiseTargets, string>>;
  busy: boolean;
  error: string | null;
  dirty: boolean;
  onChange: (name: keyof PromiseTargets, cell: Cell) => void;
  onSave: () => void;
}) {
  return (
    <Card>
      <div className="is-promises">
        {ROWS.map((r) => {
          const cell = form[r.name];
          const problem = errors[r.name];
          const shown = problem ? null : targetText(targetOf(cell));
          return (
            <div key={r.name} className="is-promise">
              <span className="is-promise__label" id={`promise-${r.name}`}>
                {r.label}
              </span>
              <input
                className="input is-promise__num"
                type="number"
                inputMode="numeric"
                min={1}
                aria-labelledby={`promise-${r.name}`}
                aria-invalid={problem ? true : undefined}
                value={cell.text}
                onChange={(e) => onChange(r.name, { ...cell, text: e.target.value })}
              />
              <select className="select is-promise__unit" aria-label={`${r.label} unit`} value={cell.unit} onChange={(e) => onChange(r.name, { ...cell, unit: e.target.value as Unit })}>
                <option value="minutes">minutes</option>
                <option value="business_days">business days</option>
              </select>
              <span className="muted small is-promise__text">{shown}</span>
              {problem && <span className="field__error is-promise__error">{problem}</span>}
            </div>
          );
        })}
      </div>
      <p className="muted small">Counted in business minutes: the clock pauses while the practice is closed.</p>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="btn-row">
        <Button busy={busy} disabled={!dirty} onClick={onSave}>
          Save
        </Button>
      </div>
    </Card>
  );
}

export function PromisesSection() {
  const loaded = useLoad(loadPromises, []);
  const [saved, setSaved] = useState<PromiseTargets | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [toast, setToast] = useState(false);
  const [problems, setProblems] = useState<Partial<Record<keyof PromiseTargets, string>>>({});
  useEffect(() => {
    if (loaded.data) {
      setSaved(loaded.data);
      setForm(formOf(loaded.data));
    }
  }, [loaded.data]);

  const save = useAction(async () => {
    if (!form) return;
    const targets = targetsOf(form);
    const errors = targetErrors(targets);
    setProblems(errors);
    if (Object.keys(errors).length > 0) return;
    let next: PromiseTargets;
    try {
      next = await savePromises(targets);
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    setSaved(next);
    setForm(formOf(next));
    setToast(true);
  });

  if (loaded.error && !form) return <Notice tone="error">{loaded.error}</Notice>;
  if (!form || !saved) return <Spinner />;
  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(saved));
  return (
    <>
      <PromiseForm
        form={form}
        errors={problems}
        busy={save.busy}
        error={save.error}
        dirty={dirty}
        onChange={(name, cell) => {
          setForm({ ...form, [name]: cell });
          setProblems((p) => ({ ...p, [name]: undefined }));
        }}
        onSave={() => void save.run()}
      />
      {toast && <Toast onClose={() => setToast(false)}>Reply-time promises saved.</Toast>}
    </>
  );
}
