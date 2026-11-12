import type { ActionField, ExceptionActionInfo, ExceptionView } from '@contracts';
import { useState, useSyncExternalStore } from 'react';
import { Button, Field, Notice, Segmented, Select, Sheet } from '../../ui';
import { act, exceptionCalls, type ExceptionCalls } from './api';
import {
  canConfirm, createStore, editField, fillField, formErrors, initialInput, reloads, requestBody, widgetOf,
  type FormInput, type PreviewRow, type Store,
} from './model';
import './exceptions.css';

/** A store's state in React. */
export function useStore<S>(store: Store<S>): S {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

export interface FormUi {
  input: FormInput;
  /** the dry run's rows; null until one has run, and again after any edit */
  preview: PreviewRow[] | null;
  /** what is running: 'preview', 'confirm' or 'draft:<field>'; null when nothing is */
  busy: string | null;
  notice: { tone: 'error' | 'info'; text: string } | null;
  /** once Preview was tried, each field says what is wrong with it */
  showErrors: boolean;
}

export interface FormDriver {
  store: Store<FormUi>;
  edit(name: string, value: string | string[]): void;
  preview(): Promise<void>;
  confirm(): Promise<void>;
  draft(field: ActionField): Promise<void>;
}

/**
 * The form's rules, with no React in them: Preview is a dry run; Confirm is the same input without `dry_run` and only
 * after a preview; any edit (or a draft) throws the preview away; a dry run that comes back after an edit is dropped; a
 * refusal shows its message and keeps everything the person typed. The component only draws this state.
 */
export function createFormDriver(o: {
  id: number;
  action: ExceptionActionInfo;
  calls?: ExceptionCalls;
  /** a real run succeeded: the answer's view */
  onDone: (view: ExceptionView) => void;
  /** a refusal that means the card is out of date */
  onStale: (code: string) => void;
}): FormDriver {
  const { id, action } = o;
  const calls = o.calls ?? exceptionCalls;
  const store = createStore<FormUi>({ input: initialInput(action.fields), preview: null, busy: null, notice: null, showErrors: false });
  // Counts the edits: a dry run's answer is only for the input it was sent with.
  let revision = 0;
  const state = () => store.get();
  const refused = (code: string, text: string): void => {
    store.set({ notice: { tone: 'error', text }, busy: null });
    if (reloads(code)) o.onStale(code);
  };

  const run = async (): Promise<void> => {
    store.set({ busy: 'confirm', notice: null });
    const answer = await act(calls, id, action.name, requestBody(action.fields, state().input, false));
    if (!answer.ok) return refused(answer.code, answer.message);
    store.set({ busy: null });
    o.onDone(answer.result.view);
  };

  return {
    store,
    edit(name, value) {
      revision += 1;
      const next = editField(state(), name, value);
      store.set({ input: next.input, preview: next.preview, notice: null });
    },
    async preview() {
      if (state().busy !== null) return;
      if (Object.keys(formErrors(action.fields, state().input)).length > 0) {
        store.set({ showErrors: true, notice: { tone: 'error', text: 'Fix the fields marked below, then preview again.' } });
        return;
      }
      const at = revision;
      store.set({ busy: 'preview', notice: null, showErrors: false });
      const answer = await act(calls, id, action.name, requestBody(action.fields, state().input, true));
      if (at !== revision) {
        store.set({ busy: null });
        return;
      }
      if (!answer.ok) return refused(answer.code, answer.message);
      // A dry run with nothing to list is an empty preview, never a reason to run the action: Preview does not write, and
      // Confirm waits for the person.
      store.set({ preview: answer.result.preview ?? [], busy: null });
    },
    async confirm() {
      if (state().busy !== null || !canConfirm(state())) return;
      return run();
    },
    async draft(field) {
      if (state().busy !== null || field.draft_action === undefined) return;
      const at = revision;
      store.set({ busy: `draft:${field.name}`, notice: null });
      const answer = await act(calls, id, field.draft_action, requestBody(action.fields, state().input, true));
      if (at !== revision) {
        store.set({ busy: null });
        return;
      }
      if (!answer.ok) return refused(answer.code, answer.message);
      const filled = fillField({ input: state().input, preview: state().preview }, field, answer.result.fill);
      if (filled) store.set({ input: filled.input, preview: filled.preview, busy: null });
      else store.set({ busy: null, notice: { tone: 'info', text: 'Nothing was drafted. The field is as you left it.' } });
    },
  };
}

function FieldControl({ field: f, value, error, busy, onChange, onDraft }: {
  field: ActionField;
  value: string | string[];
  error: string | undefined;
  busy: boolean;
  onChange: (v: string | string[]) => void;
  onDraft: () => void;
}) {
  const text = typeof value === 'string' ? value : '';
  const options = f.options ?? [];
  switch (widgetOf(f)) {
    case 'text':
    case 'textarea':
      return (
        <div className="ex-field">
          <Field label={f.label} value={text} onChange={onChange} error={error ?? null} dir="auto" {...(f.max !== undefined ? { maxLength: f.max } : {})} {...(widgetOf(f) === 'textarea' ? { multiline: true, rows: 4 } : {})} />
          {f.draft_action !== undefined && (
            <Button variant="secondary" small busy={busy} onClick={onDraft}>
              Draft with AI
            </Button>
          )}
        </div>
      );
    case 'segmented':
      return (
        <div className="ex-field">
          <span className="field__label">{f.label}</span>
          <Segmented label={f.label} value={text} onChange={onChange} options={options.map((o) => ({ value: o.value, label: o.label }))} />
          {error && <span className="field__error">{error}</span>}
        </div>
      );
    case 'select':
      return (
        <div className="ex-field">
          <Select label={f.label} value={text} onChange={onChange} options={[{ value: '', label: 'Choose…' }, ...options.map((o) => ({ value: o.value, label: o.label }))]} />
          {error && <span className="field__error">{error}</span>}
        </div>
      );
    case 'multi': {
      const chosen = Array.isArray(value) ? value : [];
      return (
        <fieldset className="ex-field ex-multi">
          <legend className="field__label">{f.label}</legend>
          {options.map((o) => (
            <label key={o.value} className="ex-check">
              <input type="checkbox" checked={chosen.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...chosen, o.value] : chosen.filter((v) => v !== o.value))} />
              <span>{o.label}</span>
            </label>
          ))}
          {error && <span className="field__error">{error}</span>}
        </fieldset>
      );
    }
    case 'date':
      return (
        <div className="ex-field">
          <Field label={f.label} type="date" value={text} onChange={onChange} error={error ?? null} />
        </div>
      );
  }
}

/** The form as it is drawn from a driver's state: the fields, Preview, the preview's rows, Confirm and a notice. Every value is text. */
export function ActionFormView({ action, ui, driver }: { action: ExceptionActionInfo; ui: FormUi; driver: FormDriver }) {
  const errors = ui.showErrors ? formErrors(action.fields, ui.input) : {};
  const confirmable = canConfirm(ui);
  return (
    <form className="ex-form" onSubmit={(e) => e.preventDefault()}>
      {action.confirm && <p className="ex-form__confirm" dir="auto">{action.confirm}</p>}
      {action.fields.map((f) => (
        <FieldControl
          key={f.name}
          field={f}
          value={ui.input[f.name] ?? (f.type === 'multi' ? [] : '')}
          error={errors[f.name]}
          busy={ui.busy === `draft:${f.name}`}
          onChange={(v) => driver.edit(f.name, v)}
          onDraft={() => void driver.draft(f)}
        />
      ))}
      {ui.notice && <Notice tone={ui.notice.tone === 'error' ? 'error' : 'info'}>{ui.notice.text}</Notice>}
      {ui.preview && (
        <section className="ex-preview" aria-label="Preview">
          <h4 className="section-label">What will happen</h4>
          {ui.preview.length === 0 ? (
            <p className="muted small">Nothing to preview.</p>
          ) : (
            <dl className="panel-list">
              {ui.preview.map((r, i) => (
                <div key={i} className="panel-row">
                  <dt dir="auto">{r.label}</dt>
                  <dd dir="auto">{r.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      )}
      <div className="ex-form__buttons">
        <Button variant="secondary" busy={ui.busy === 'preview'} disabled={ui.busy !== null} onClick={() => void driver.preview()}>
          Preview
        </Button>
        <Button busy={ui.busy === 'confirm'} disabled={!confirmable || ui.busy !== null} onClick={() => void driver.confirm()}>
          Confirm
        </Button>
      </div>
    </form>
  );
}

/** An action's form in FD-20's Sheet: a bottom sheet on a phone, a centred dialog on a wide screen. */
export function ActionDialog({ id, action, calls, onDone, onStale, onClose }: {
  id: number;
  action: ExceptionActionInfo;
  calls?: ExceptionCalls;
  onDone: (view: ExceptionView) => void;
  onStale: (code: string) => void;
  onClose: () => void;
}) {
  const [driver] = useState(() => createFormDriver({ id, action, ...(calls ? { calls } : {}), onDone, onStale }));
  const ui = useStore(driver.store);
  return (
    <Sheet open title={action.label} onClose={onClose}>
      <ActionFormView action={action} ui={ui} driver={driver} />
    </Sheet>
  );
}
