import { PERSONA_LIMITS, type AssistantSettings, type PersonaInput } from '@contracts';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { Button, Field, Notice } from '../../ui';
import { DeskOnly } from '../../ui/DeskOnly';
import { savePersona } from './api';
import { moveItem, personaErrors, refusalFor, serverFieldErrors } from './model';

/**
 * One step card of the page (design 23): the step number and what it is for on the left, its fields on the right. Below
 * 768px the fields are replaced by a note ("Edit {what} on a computer"); the card, its heading and its anchor stay.
 */
export function SetupSection({ id, step, title, sub, what, children }: { id: string; step: string; title: string; sub: string; what: string; children: ReactNode }) {
  return (
    <section id={id} className="card su-section" aria-labelledby={`${id}-title`}>
      <div className="su-section__lead">
        <span className="su-step">{step}</span>
        <h2 id={`${id}-title`} className="su-section__title">
          {title}
        </h2>
        <p className="su-section__sub">{sub}</p>
      </div>
      <div className="su-section__body">
        <DeskOnly what={what}>{children}</DeskOnly>
      </div>
    </section>
  );
}

/** A section's own Save: shown to admins only, enabled once something changed and nothing is wrong. */
export function SaveRow({ admin, dirty, valid, busy, error, onSave }: { admin: boolean; dirty: boolean; valid: boolean; busy: boolean; error: string | null; onSave: () => void }) {
  if (!admin) return null;
  return (
    <div className="su-save">
      {error && <Notice tone="error">{error}</Notice>}
      <Button disabled={!dirty || !valid} busy={busy} onClick={onSave}>
        Save
      </Button>
    </div>
  );
}

/** A draft of one section's fields: reset when the saved value changes under it (not when a sibling section saves). */
export function useDraft<T>(saved: T): { draft: T; setDraft: (next: T) => void; dirty: boolean; reset: (next: T) => void } {
  const key = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setDraft(saved);
  }
  return { draft, setDraft, dirty: JSON.stringify(draft) !== key, reset: setDraft };
}

/**
 * The refusal's text beside its fields: the fields of this section's own, a message for fields of another section (the
 * route checks every section at once), and the plain message when the server named no field.
 */
export function refusal(err: unknown, own: (path: string) => boolean): { fields: Record<string, string>; message: string | null } {
  if (err instanceof ApiError) {
    const fields = serverFieldErrors(err.code, err.message);
    if (Object.keys(fields).length > 0) return refusalFor(fields, own);
  }
  return { fields: {}, message: errorMessage(err) };
}

export const personaOf = (s: AssistantSettings): PersonaInput => {
  const { languages: _languages, ...rest } = s;
  return rest;
};

type Who = Pick<PersonaInput, 'name' | 'job' | 'human_name' | 'guidelines'>;
const whoOf = (s: AssistantSettings): Who => ({ name: s.name, job: s.job, human_name: s.human_name, guidelines: s.guidelines });
const WHO_FIELDS = /^(name|job|human_name|guidelines)(\.|$)/;

/** "Who it is" (#who): name, job, the human contact and the response guidelines. */
export function PersonaForm({ saved, admin, onSaved }: { saved: AssistantSettings; admin: boolean; onSaved: (s: AssistantSettings) => void }) {
  const { draft, setDraft, dirty, reset } = useDraft(whoOf(saved));
  const [server, setServer] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const local = Object.fromEntries(Object.entries(personaErrors({ ...personaOf(saved), ...draft })).filter(([k]) => WHO_FIELDS.test(k)));
  const errors: Partial<Record<string, string>> = { ...server, ...local };
  const change = (next: Who): void => {
    setDraft(next);
    setServer({});
    setFailure(null);
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    try {
      const { settings } = await savePersona({ ...personaOf(saved), name: draft.name.trim(), job: draft.job.trim(), human_name: draft.human_name.trim(), guidelines: draft.guidelines.map((g) => g.trim()) });
      reset(whoOf(settings));
      setServer({});
      onSaved(settings);
    } catch (err) {
      const r = refusal(err, (p) => WHO_FIELDS.test(p));
      setServer(r.fields);
      setFailure(r.message);
    } finally {
      setBusy(false);
    }
  };

  const setGuideline = (i: number, value: string): void => change({ ...draft, guidelines: draft.guidelines.map((g, j) => (j === i ? value : g)) });

  return (
    <SetupSection id="who" step="01" title="Who it is" sub="The name patients see, what it does, and the person they can ask for." what="the persona form">
      <Field label="Name" value={draft.name} onChange={(v) => change({ ...draft, name: v })} error={errors.name} disabled={!admin} />
      <Field label="Job" hint="One line patients and staff will see" value={draft.job} onChange={(v) => change({ ...draft, job: v })} error={errors.job} disabled={!admin} />
      <Field
        label="Human contact"
        hint="Patients can say this name any time to reach a person."
        value={draft.human_name}
        onChange={(v) => change({ ...draft, human_name: v })}
        error={errors.human_name}
        disabled={!admin}
       
      />
      <fieldset className="su-guidelines">
        <legend className="field__label">Response guidelines</legend>
        <ol className="su-guidelines__list">
          {draft.guidelines.map((g, i) => (
            <li key={i} className="su-guideline">
              <span className="su-guideline__n" aria-hidden>
                {i + 1}
              </span>
              <input
                className="input"
                aria-label={`Guideline ${i + 1}`}
                aria-invalid={errors[`guidelines.${i}`] ? true : undefined}
                value={g}
                disabled={!admin}
                onChange={(e) => setGuideline(i, e.target.value)}
              />
              {admin && (
                <span className="su-guideline__tools">
                  <button type="button" className="su-icon" aria-label={`Move guideline ${i + 1} up`} disabled={i === 0} onClick={() => change({ ...draft, guidelines: moveItem(draft.guidelines, i, -1) })}>
                    <ArrowUp size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="su-icon"
                    aria-label={`Move guideline ${i + 1} down`}
                    disabled={i === draft.guidelines.length - 1}
                    onClick={() => change({ ...draft, guidelines: moveItem(draft.guidelines, i, 1) })}
                  >
                    <ArrowDown size={16} aria-hidden />
                  </button>
                  <button type="button" className="su-icon" aria-label={`Remove guideline ${i + 1}`} onClick={() => change({ ...draft, guidelines: draft.guidelines.filter((_, j) => j !== i) })}>
                    <X size={16} aria-hidden />
                  </button>
                </span>
              )}
              {errors[`guidelines.${i}`] && <span className="field__error su-guideline__error">{errors[`guidelines.${i}`]}</span>}
            </li>
          ))}
        </ol>
        {errors.guidelines && <span className="field__error">{errors.guidelines}</span>}
        {admin && (
          <Button small variant="secondary" disabled={draft.guidelines.length >= PERSONA_LIMITS.guidelines} onClick={() => change({ ...draft, guidelines: [...draft.guidelines, ''] })}>
            <Plus size={14} aria-hidden /> Add a guideline
          </Button>
        )}
      </fieldset>
      <SaveRow admin={admin} dirty={dirty} valid={Object.keys(local).length === 0} busy={busy} error={failure} onSave={() => void save()} />
    </SetupSection>
  );
}
