import { useId } from 'react';
import type { FieldIssue } from '@contracts';
import { counter, issueText, problemText, REWRITE_MIN_CAP, type FieldProblem } from './editor';
import { RewriteButton, useRewrite, type RewriteDeps } from './RewriteButton';

/**
 * One text field of the page (plan FD-68): its label with the character counter and the AI rewrite button, the box,
 * and under it the rewrite's message, the amber chip of each outbound issue and the problem that blocks the save.
 */
export function EditorField({ label, value, max, multiline, rows, sectionId, field, onChange, disabled, issues = [], problem, deps, labelFor }: {
  label: string;
  value: string;
  max: number;
  multiline: boolean;
  rows?: number;
  /** the section's id, or 'seo' */
  sectionId: string;
  /** the field's path in the section: 'headline', 'items.2.text' */
  field: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  issues?: readonly FieldIssue[];
  problem?: FieldProblem;
  deps: RewriteDeps | null;
  /** what the rewrite button's screen-reader name says */
  labelFor?: string;
}) {
  const id = useId();
  const c = counter(value, max);
  const rw = useRewrite(max > REWRITE_MIN_CAP ? deps : null, sectionId, field, value, disabled === true);
  return (
    <div className="field editor-field">
      <div className="editor-field__head">
        <label className="field__label" htmlFor={id}>
          {label}
        </label>
        <span className="editor-field__tools">
          <span className={`editor-counter editor-counter--${c.tone}`} title={`${c.text} characters`}>
            {c.text}
          </span>
          {rw !== null && <RewriteButton rw={rw} label={labelFor ?? label} />}
        </span>
      </div>
      {multiline ? (
        <textarea id={id} className="textarea" rows={rows ?? 3} value={value} disabled={disabled} aria-invalid={problem !== undefined} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input id={id} className="input" type="text" value={value} disabled={disabled} aria-invalid={problem !== undefined} onChange={(e) => onChange(e.target.value)} />
      )}
      {rw?.message && <span className="editor-field__msg" role="status">{rw.message}</span>}
      {issues.map((i) => (
        <span key={i.key} className="editor-chip">
          {issueText(i.key)}
        </span>
      ))}
      {problem && <span className="field__error">{problemText(problem.problem)}</span>}
    </div>
  );
}
