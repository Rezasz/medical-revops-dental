import type { Category, LeadStatus, Message, PlaybookField } from '@contracts';
import { Check, CircleAlert, Construction, House, KeyRound, Mic, Shapes, Sparkles, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { errorMessage } from '../lib/api';
import { STATUS_LABELS, STATUS_TONES, initials, shortTime, voiceNote, type Tone } from '../lib/format';
import { typeLabel, typeTint, typeTone, useLeadTypes } from '../lib/leadTypes';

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

const STATUS_ICONS: Partial<Record<LeadStatus, LucideIcon>> = {
  chatting: Sparkles,
  qualified: Check,
  needs_agent: CircleAlert,
  handed_over: Check,
  won: Check,
};

export function StatusTag({ status }: { status: LeadStatus }) {
  return (
    <Tag tone={STATUS_TONES[status]} icon={STATUS_ICONS[status]}>
      {STATUS_LABELS[status]}
    </Tag>
  );
}

const BUILT_IN_ICONS: Record<string, LucideIcon> = { offplan: Construction, secondary: House, rental: KeyRound };

/** A lead type's icon for the filter chips, playbook cards and agent form; added types share one. */
export function typeIcon(c: Category): LucideIcon {
  return BUILT_IN_ICONS[c] ?? Shapes;
}

export function CategoryTag({ category }: { category: Category | null }) {
  const types = useLeadTypes();
  return <Tag tone={typeTone(category)}>{typeLabel(types, category)}</Tag>;
}

/** The type's name as text, kept in step with the admin's renames. */
export function CategoryName({ category }: { category: Category | null }) {
  return <>{typeLabel(useLeadTypes(), category)}</>;
}

/** "+1" for US numbers, else "+" and the first two digits: stands in for initials when a lead has no name. */
function phoneBadge(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.startsWith('1') ? '+1' : `+${digits.slice(0, 2)}`;
}

/**
 * With `category` the avatar is a pale tint (amber off-plan, blue secondary, teal rental, grey when null);
 * without it the solid `tone` colour is used.
 */
export function Avatar({ name, size = 40, tone = 'navy', category }: {
  name: string | null | undefined;
  size?: number;
  tone?: 'navy' | 'gold' | 'teal';
  category?: Category | null;
}) {
  const isPhone = /^\+?\d/.test((name ?? '').trim());
  const text = isPhone ? phoneBadge(name ?? '') : initials(name);
  const style: CSSProperties = { width: size, height: size, fontSize: size * (isPhone ? 0.27 : 0.38) };
  if (category === undefined) style.background = tone === 'gold' ? 'var(--warning)' : tone === 'teal' ? 'var(--accent-2)' : 'var(--accent)';
  return (
    <span className={`avatar ${category === undefined ? '' : `avatar--${typeTint(category)}`}`} style={style} aria-hidden>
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

const AUTHOR_LABEL: Record<Message['author'], string> = { lead: 'Lead', ai: 'AI', admin: 'You', agent: 'Agent', system: 'System' };

/**
 * Conversation view. Messages that came through an agent's own WhatsApp (agent_id set) carry a
 * "via agent WhatsApp" label. Message text uses dir="auto" for Arabic/Persian/English.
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
            : `bubble bubble--${m.direction} ${m.direction === 'out' ? `bubble--${m.author}` : ''} ${viaAgent ? 'bubble--via-agent' : ''}`;
        const who = m.author === 'lead' ? (leadName ?? 'Lead') : AUTHOR_LABEL[m.author];
        const voice = voiceNote(m.text);
        return (
          <div key={m.id} className={cls}>
            {viaAgent && m.author !== 'system' && <span className="bubble__via">Via agent WhatsApp</span>}
            {voice && (
              <span className="bubble__voice">
                <Mic size={12} aria-hidden /> {voice.transcript ? 'Voice note · transcript' : 'Voice note'}
              </span>
            )}
            {voice ? (
              voice.transcript ? <span dir="auto">{voice.transcript}</span> : <span className="muted">Not transcribed</span>
            ) : (
              <span dir="auto">{m.text}</span>
            )}
            <span className="bubble__meta">
              {m.author === 'ai' && <Sparkles size={11} aria-hidden />}
              {who} · {shortTime(m.created_at)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Small caps label above a group of cards or fields. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="section-label">{children}</h3>;
}

/** Pill button for filters; the selected one is navy. Keeps aria-pressed so it reads as a toggle. */
export function Chip({ selected, icon: Icon, children, onClick }: { selected: boolean; icon?: LucideIcon; children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="chip" aria-pressed={selected} onClick={onClick}>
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
export function SettingRow({ icon: Icon, tone = 'navy', title, sub, right, children }: {
  icon: LucideIcon;
  tone?: 'navy' | 'gold' | 'green' | 'teal' | 'orange' | 'muted';
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="setting-row">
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

/** Details the AI has collected: green with a check when filled, dashed when a required one is still missing. */
export function CollectedChips({ fields, collected }: { fields: PlaybookField[]; collected: Record<string, string> }) {
  const shown = fields.filter((f) => collected[f.key] || f.required);
  if (shown.length === 0) return null;
  return (
    <ul className="dchips" aria-label="Collected details">
      {shown.map((f) => {
        const value = collected[f.key];
        return value ? (
          <li key={f.key} className="dchip dchip--done">
            <Check size={13} strokeWidth={2.6} aria-hidden />
            <span className="dchip__label">{f.label}</span>
            <span dir="auto">{value}</span>
          </li>
        ) : (
          <li key={f.key} className="dchip dchip--missing">
            <span className="sr-only">Missing: </span>
            {f.label}
          </li>
        );
      })}
    </ul>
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

export { Sheet } from './Sheet';
