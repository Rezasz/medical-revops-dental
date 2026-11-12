import type { AudienceInfo, ParamField } from '@contracts';
import { useEffect, useState } from 'react';
import { Chip, Field, Select } from '../../ui';

/** A whole-number input that keeps what is being typed and tells the draft only a valid number. */
export function NumberField({ label, value, onCommit, hint, error, disabled }: {
  label: string;
  value: number;
  onCommit: (n: number) => void;
  hint?: string;
  error?: string | null;
  disabled: boolean;
}) {
  const [text, setText] = useState(String(value));
  // A change made elsewhere (a move, a reset) shows; what is half typed ("-") is left alone.
  useEffect(() => setText(String(value)), [value]);
  return (
    <Field
      label={label}
      type="number"
      inputMode="numeric"
      value={text}
      disabled={disabled}
      {...(hint !== undefined ? { hint } : {})}
      {...(error ? { error } : {})}
      onChange={(v) => {
        setText(v);
        if (/^-?\d{1,6}$/.test(v)) onCommit(Number(v));
      }}
    />
  );
}

/** The sentence a number's label and unit make: "Start before the due date (days)". */
const paramLabel = (p: ParamField): string => (p.unit ? `${p.label} (${p.unit})` : p.label);

export function Param({ p, value, onChange, disabled }: { p: ParamField; value: number | string | string[]; onChange: (v: number | string | string[]) => void; disabled: boolean }) {
  if (p.type === 'int') {
    const range = p.min !== undefined && p.max !== undefined ? `Between ${p.min} and ${p.max}.` : undefined;
    return <NumberField label={paramLabel(p)} value={typeof value === 'number' ? value : Number(p.default)} onCommit={onChange} disabled={disabled} {...(range ? { hint: range } : {})} />;
  }
  if (p.type === 'enum') {
    return <Select<string> label={p.label} value={typeof value === 'string' ? value : String(p.default)} options={p.options ?? []} disabled={disabled} onChange={(v) => !disabled && onChange(v)} />;
  }
  const chosen = Array.isArray(value) ? value : [];
  return (
    <div className="field">
      <span className="field__label">{p.label}</span>
      <div className="wf-chips" role="group" aria-label={p.label}>
        {(p.options ?? []).map((o) => (
          <Chip key={o.value} selected={chosen.includes(o.value)} disabled={disabled} onClick={() => !disabled && onChange(chosen.includes(o.value) ? chosen.filter((x) => x !== o.value) : [...chosen, o.value])}>
            {o.label}
          </Chip>
        ))}
      </div>
    </div>
  );
}

/**
 * The audience (FD-46): fixed once the workflow exists, so shown as a chip with its description; its parameters are
 * the form fields: a number with its range and unit, a Select, or chips.
 */
export function AudienceFields({ audience, params, onChange, disabled, errors }: {
  audience: AudienceInfo;
  params: Record<string, number | string | string[]>;
  onChange: (name: string, value: number | string | string[]) => void;
  disabled: boolean;
  errors: string[];
}) {
  return (
    <div className="wf-audience-fields">
      <p className="wf-audience-fields__chip">
        <span className="wf-audience"><span className="wf-audience__dot" aria-hidden />{audience.label}</span>
      </p>
      {audience.description && <p className="muted small wf-audience-fields__text">{audience.description}</p>}
      {audience.params.map((p) => (
        <Param key={p.name} p={p} value={params[p.name] ?? p.default} onChange={(v) => onChange(p.name, v)} disabled={disabled} />
      ))}
      {errors.map((e) => (
        <span key={e} className="field__error">{e}</span>
      ))}
    </div>
  );
}
