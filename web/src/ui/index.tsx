import { Check, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { errorMessage } from '../lib/api';
import { initials, type Tone } from '../lib/format';

export function Card({ title, action, children, className = '', onClick }: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <section className={`card ${onClick ? 'card--link' : ''} ${className}`} onClick={onClick}>
      {(title || action) && (
        <div className="card__title">
          {typeof title === 'string' ? <h3>{title}</h3> : title}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Tag({ tone = 'muted', children, title, icon: Icon, outline }: {
  tone?: Tone;
  children: ReactNode;
  title?: string;
  /** small leading icon */
  icon?: LucideIcon;
  /** white pill with a border instead of a tint (source pills) */
  outline?: boolean;
}) {
  return (
    <span className={`tag tag--${tone} ${outline ? 'tag--outline' : ''}`} title={title}>
      {Icon && <Icon size={12} strokeWidth={2.4} aria-hidden />}
      {children}
    </span>
  );
}

/** "+1" for US numbers, else "+" and the first two digits: stands in for initials when a contact has no name. */
function phoneBadge(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.startsWith('1') ? '+1' : `+${digits.slice(0, 2)}`;
}

/** A solid `tone` circle with initials, or a short number badge when the name is a phone number. */
export function Avatar({ name, size = 40, tone = 'navy' }: {
  name: string | null | undefined;
  size?: number;
  tone?: 'navy' | 'gold' | 'teal';
}) {
  const isPhone = /^\+?\d/.test((name ?? '').trim());
  const text = isPhone ? phoneBadge(name ?? '') : initials(name);
  const style: CSSProperties = {
    width: size,
    height: size,
    fontSize: size * (isPhone ? 0.27 : 0.38),
    // The gold tone is a tint with its own letter: white on --warning is 2.2:1 in the dark theme.
    ...(tone === 'gold' ? { background: 'var(--warning-50)', color: 'var(--warning)' } : { background: tone === 'teal' ? 'var(--accent-2)' : 'var(--accent)' }),
  };
  return (
    <span className="avatar" style={style} aria-hidden>
      {text}
    </span>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'gold' | 'danger' | 'ghost';

export function Button({ variant = 'primary', small, block, busy, children, className = '', disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  small?: boolean;
  block?: boolean;
  /** disables and shows "…" while an action runs */
  busy?: boolean;
}) {
  const cls = ['btn', variant !== 'primary' && `btn--${variant}`, small && 'btn--small', block && 'btn--block', className].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} disabled={disabled || busy} {...rest}>
      {children}
      {busy && <span aria-hidden>…</span>}
    </button>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle__track" />
      {label && <span>{label}</span>}
    </label>
  );
}

type FieldProps = {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  value: string;
  onChange: (v: string) => void;
  type?: 'text' | 'password' | 'tel' | 'email' | 'number' | 'date' | 'search';
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  autoComplete?: string;
  inputMode?: 'text' | 'numeric' | 'tel' | 'email' | 'search';
  maxLength?: number;
  dir?: 'auto' | 'ltr' | 'rtl';
  required?: boolean;
  disabled?: boolean;
  /** keeps the label for screen readers only, when a section label above already names the field */
  hideLabel?: boolean;
};

export function Field({ label, hint, error, value, onChange, type = 'text', multiline, rows, hideLabel, ...rest }: FieldProps) {
  const id = useId();
  return (
    <div className="field">
      <label className={`field__label ${hideLabel ? 'sr-only' : ''}`} htmlFor={id}>
        {label}
      </label>
      {multiline ? (
        <textarea id={id} className="textarea" value={value} rows={rows} onChange={(e) => onChange(e.target.value)} {...rest} />
      ) : (
        <input id={id} className="input" type={type} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
      )}
      {error ? <span className="field__error">{error}</span> : hint ? <span className="field__hint">{hint}</span> : null}
    </div>
  );
}

export function Select<T extends string>({ label, value, onChange, options, disabled }: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="select" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode }) {
  return <div className={`notice ${tone === 'info' ? '' : `notice--${tone}`}`} role={tone === 'error' ? 'alert' : undefined}>{children}</div>;
}

export function Spinner() {
  return <div className="spinner" role="status" aria-label="Loading" />;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/** Small caps label above a group of cards or fields. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="section-label">{children}</h3>;
}

/** Pill button for filters; the selected one is navy. Keeps aria-pressed so it reads as a toggle. */
export function Chip({ selected, icon: Icon, children, onClick, disabled }: { selected: boolean; icon?: LucideIcon; children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="chip" aria-pressed={selected} disabled={disabled} onClick={onClick}>
      {Icon && <Icon size={14} aria-hidden />}
      {children}
    </button>
  );
}

/** One of a row of three big-number tiles. */
export function StatTile({ value, label, tone = 'navy' }: { value: ReactNode; label: string; tone?: 'navy' | 'gold' | 'orange' }) {
  return (
    <div className={`stat-tile stat-tile--${tone}`}>
      <span className="stat-tile__value">{value}</span>
      <span className="stat-tile__label">{label}</span>
    </div>
  );
}

/**
 * Settings-style row: tinted icon square, bold title, muted subline, and a pill or small button on the right.
 * `children` open up under the row inside the same card.
 */
export function SettingRow({ icon: Icon, tone = 'navy', title, sub, right, children, className }: {
  icon: LucideIcon;
  tone?: 'navy' | 'gold' | 'green' | 'teal' | 'orange' | 'muted';
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
  /** A feature's own class on the row, for rules that reach its head and right side (the demo card's phone layout). */
  className?: string;
}) {
  return (
    <section className={className ? `setting-row ${className}` : 'setting-row'}>
      <div className="setting-row__head">
        <span className={`icon-square icon-square--${tone}`} aria-hidden>
          <Icon size={18} />
        </span>
        <div className="setting-row__text">
          <strong>{title}</strong>
          {sub && <span className="muted small">{sub}</span>}
        </div>
        {right && <div className="setting-row__right">{right}</div>}
      </div>
      {children && <div className="setting-row__body">{children}</div>}
    </section>
  );
}

/** Navy confirmation at the bottom of the screen; hides itself after `ms` and calls `onClose`. */
export function Toast({ children, onClose, ms = 6000 }: { children: ReactNode; onClose?: () => void; ms?: number }) {
  // A ref, so a parent re-render with a fresh callback does not restart the timer.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const t = setTimeout(() => close.current?.(), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return (
    <div className="toast" role="status">
      <Check size={16} aria-hidden />
      <span>{children}</span>
    </div>
  );
}

/** Small hook for button actions: tracks busy and the last error. */
export function useAction<A extends unknown[]>(fn: (...args: A) => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (...args: A) => {
    setBusy(true);
    setError(null);
    try {
      await fn(...args);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error, setError };
}

export { Menu, type MenuItem } from './Menu';
export { Sheet } from './Sheet';
