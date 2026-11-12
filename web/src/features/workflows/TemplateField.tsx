import { useLayoutEffect, useRef, useState } from 'react';
import { counterText, fieldLabel, insertField } from './editor';
import { samplePreview } from './model';

/** The text tools for one message: the textarea, a chip per field that inserts at the caret, the count and a sample. */
function TextTools({ id, label, value, onChange, fields, practice, channel, disabled, errors }: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  fields: string[];
  practice: string;
  channel: 'sms' | 'email' | 'preferred';
  disabled: boolean;
  errors: string[];
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  // Where the caret goes once React has written the inserted text.
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current !== null && area.current) {
      area.current.focus();
      area.current.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  });
  const sample = samplePreview(value, practice);
  const insert = (field: string): void => {
    const at = area.current?.selectionStart ?? value.length;
    const next = insertField(value, at, field);
    caret.current = next.caret;
    onChange(next.text);
  };
  return (
    <div className="field wf-text">
      <label className="field__label" htmlFor={id}>{label}</label>
      <div className="wf-text__chips" role="group" aria-label={`Fields for ${label}`}>
        {fields.map((f) => (
          <button key={f} type="button" className="chip" disabled={disabled} onClick={() => insert(f)}>{fieldLabel(f)}</button>
        ))}
      </div>
      <textarea id={id} ref={area} className="textarea" rows={4} dir="auto" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-invalid={errors.length > 0} />
      <div className="wf-text__meta">
        {channel === 'email' ? <span className="muted small">{sample.length} characters</span> : <span className="muted small wf-text__count">{counterText(sample)}</span>}
      </div>
      <p className="wf-text__preview" dir="auto" aria-label="How it reads to a patient">{sample === '' ? <span className="muted">Nothing to show yet.</span> : sample}</p>
      {errors.map((e) => (
        <span key={e} className="field__error">{e}</span>
      ))}
    </div>
  );
}

/**
 * A message's text (FD-46): the tools above, and a collapsible Spanish version with the same tools. The count and the
 * sample use the sample first name and the practice's name, so a placeholder reads as a patient would see it.
 */
export function TemplateField({ id, value, valueEs, onChange, onChangeEs, fields, practice, channel, disabled, errors, errorsEs, label = 'Message' }: {
  id: string;
  value: string;
  valueEs: string;
  onChange: (v: string) => void;
  onChangeEs: (v: string) => void;
  fields: string[];
  practice: string;
  channel: 'sms' | 'email' | 'preferred';
  disabled: boolean;
  errors: string[];
  errorsEs: string[];
  label?: string;
}) {
  // Open when it has a text, or an issue; typing in it never closes it.
  const [open, setOpen] = useState(valueEs !== '' || errorsEs.length > 0);
  return (
    <div className="wf-template">
      <TextTools id={id} label={label} value={value} onChange={onChange} fields={fields} practice={practice} channel={channel} disabled={disabled} errors={errors} />
      <details className="wf-es" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Spanish version</summary>
        <TextTools id={`${id}-es`} label="Spanish version" value={valueEs} onChange={onChangeEs} fields={fields} practice={practice} channel={channel} disabled={disabled} errors={errorsEs} />
      </details>
    </div>
  );
}
