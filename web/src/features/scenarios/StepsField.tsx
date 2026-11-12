import type { ActionInfo } from '@contracts';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Tag } from '../../ui';
import { insertMention, mentionAt, pickerOptions, whoMayUse } from './model';

export const STEPS_HINT = 'Type @ to insert a practice-system action or a built-in step like a private note, a label or a handoff.';

const GROUPS: { group: ActionInfo['group']; title: string }[] = [
  { group: 'builtin', title: 'Built-in steps' },
  { group: 'practice', title: 'Dentrix actions' },
];

/**
 * The steps' textarea with the @action picker: typing `@` opens a list of actions under the field, narrowed as the name
 * is typed. Up and down move, Enter or Tab insert `@name `, Escape closes, and a click inserts.
 */
export function StepsField({ value, onChange, actions, error }: { value: string; onChange: (v: string) => void; actions: ActionInfo[]; error?: string | null }) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const caretTo = useRef<number | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);

  // After an insertion the textarea's value is the new text: put the caret where insertMention said.
  useLayoutEffect(() => {
    if (caretTo.current !== null && area.current) {
      area.current.setSelectionRange(caretTo.current, caretTo.current);
      setCaret(caretTo.current);
      caretTo.current = null;
    }
  }, [value]);

  const at = mentionAt(value, caret);
  const options = at ? pickerOptions(actions, at.query) : [];
  const open = at !== null && options.length > 0 && dismissed !== at.start;
  const shown = Math.min(active, Math.max(options.length - 1, 0));

  const choose = (a: ActionInfo) => {
    if (!at) return;
    const next = insertMention(value, at, a.name);
    caretTo.current = next.caret;
    setActive(0);
    onChange(next.text);
    area.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((shown + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const picked = options[shown];
      if (picked) choose(picked);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setDismissed(at.start);
    }
  };

  return (
    <div className="field sc-steps">
      <label className="field__label" htmlFor={id}>
        How to handle
      </label>
      <div className="sc-steps__box">
      <textarea
        ref={area}
        id={id}
        className="textarea sc-steps__area"
        rows={8}
        value={value}
        maxLength={4000}
        spellCheck
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open ? `${id}-opt-${shown}` : undefined}
        aria-autocomplete="list"
        aria-describedby={`${id}-hint`}
        onChange={(e) => {
          setCaret(e.target.selectionStart);
          setActive(0);
          setDismissed(null);
          onChange(e.target.value);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
      />
      {open && (
        <ul className="sc-picker" id={`${id}-list`} role="listbox" aria-label="Actions">
          {GROUPS.map(({ group, title }) => {
            const rows = options.filter((a) => a.group === group);
            if (rows.length === 0) return null;
            return (
              <li key={group} role="presentation">
                <p className="sc-picker__group">{title}</p>
                <ul role="presentation">
                  {rows.map((a) => {
                    const n = options.indexOf(a);
                    const who = whoMayUse(a);
                    return (
                      <li
                        key={a.name}
                        id={`${id}-opt-${n}`}
                        role="option"
                        aria-selected={n === shown}
                        className={`sc-picker__row${n === shown ? ' sc-picker__row--active' : ''}`}
                        // Keep the textarea focused: a click must not blur it before the choice lands.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => choose(a)}
                      >
                        <span className="sc-picker__name">@{a.name}</span>
                        <Tag tone={a.kind === 'write' ? 'gold' : 'muted'}>{a.kind}</Tag>
                        <span className="sc-picker__desc">{a.description}</span>
                        {who && <span className="sc-picker__who">{who}</span>}
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
      </div>
      {error ? (
        <span className="field__error" id={`${id}-hint`}>
          {error}
        </span>
      ) : (
        <span className="sc-hint" id={`${id}-hint`}>
          {STEPS_HINT}
        </span>
      )}
    </div>
  );
}
