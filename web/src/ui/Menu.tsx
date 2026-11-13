import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import './menu.css';

export interface MenuItem {
  key: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

/**
 * A button that opens a short list of actions (plan FD-68, PM consult 32): the first page with two header actions needs
 * it. Esc and a click outside close it and Esc returns focus to the button; the arrow keys move between the items.
 */
export function Menu({ label, items, variant = 'secondary', small, disabled, busy, align = 'start', title, children }: {
  label: ReactNode;
  items: MenuItem[];
  variant?: 'primary' | 'secondary' | 'ghost';
  small?: boolean;
  disabled?: boolean;
  busy?: boolean;
  /** which edge of the button the list lines up with */
  align?: 'start' | 'end';
  title?: string;
  children?: never;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    root.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const move = (dir: 1 | -1) => {
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    all[(at + dir + all.length) % all.length]?.focus();
  };

  const cls = ['btn', variant !== 'primary' && `btn--${variant}`, small && 'btn--small', 'menu__trigger'].filter(Boolean).join(' ');
  return (
    <div
      className="menu"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        } else if (open && e.key === 'ArrowDown') {
          e.preventDefault();
          move(1);
        } else if (open && e.key === 'ArrowUp') {
          e.preventDefault();
          move(-1);
        }
      }}
    >
      <button type="button" ref={trigger} className={cls} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? listId : undefined} disabled={disabled || busy} title={title} onClick={() => setOpen((o) => !o)}>
        {label}
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <div className={`menu__list menu__list--${align}`} id={listId} role="menu">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className="menu__item"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
