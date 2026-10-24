import type { Category, LeadStatus, Message } from '@contracts';
import { useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { errorMessage } from '../lib/api';
import { CATEGORY_TONES, STATUS_LABELS, STATUS_TONES, categoryLabel, initials, shortTime, type Tone } from '../lib/format';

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

export function Tag({ tone = 'muted', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`tag tag--${tone}`} title={title}>
      {children}
    </span>
  );
}

export function StatusTag({ status }: { status: LeadStatus }) {
  return <Tag tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Tag>;
}

export function CategoryTag({ category }: { category: Category | null }) {
  return <Tag tone={category ? CATEGORY_TONES[category] : 'muted'}>{categoryLabel(category)}</Tag>;
}

export function Avatar({ name, size = 40, tone = 'navy' }: { name: string | null | undefined; size?: number; tone?: 'navy' | 'gold' | 'teal' }) {
  const bg = tone === 'gold' ? 'var(--gold)' : tone === 'teal' ? 'var(--teal)' : 'var(--navy)';
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.38, background: bg }} aria-hidden>
      {initials(name)}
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
};

export function Field({ label, hint, error, value, onChange, type = 'text', multiline, rows, ...rest }: FieldProps) {
  const id = useId();
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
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

export function Select<T extends string>({ label, value, onChange, options }: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  const id = useId();
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value as T)}>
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

const AUTHOR_LABEL: Record<Message['author'], string> = { lead: 'Lead', ai: 'AI', admin: 'Admin', agent: 'Agent', system: 'System' };

/**
 * Conversation view. Messages that came through an agent's own WhatsApp (agent_id set) are
 * labelled "via agent WhatsApp". Message text uses dir="auto" for Arabic/Persian/English.
 */
export function Transcript({ messages, leadName }: { messages: Message[]; leadName?: string | null }) {
  if (messages.length === 0) return <Empty>No messages yet.</Empty>;
  return (
    <div className="transcript">
      {messages.map((m) => {
        const viaAgent = m.agent_id !== null;
        const cls =
          m.author === 'system'
            ? 'bubble bubble--system'
            : `bubble bubble--${m.direction} ${m.direction === 'out' ? `bubble--${m.author}` : ''} ${viaAgent && m.direction === 'in' ? 'bubble--agent-chat-in' : ''}`;
        const who = m.author === 'lead' ? (leadName ?? 'Lead') : AUTHOR_LABEL[m.author];
        return (
          <div key={m.id} className={cls}>
            <span dir="auto">{m.text}</span>
            <span className="bubble__meta">
              {who}
              {viaAgent ? ' · via agent WhatsApp' : ''} · {shortTime(m.created_at)}
            </span>
          </div>
        );
      })}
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
