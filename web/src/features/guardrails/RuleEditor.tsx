import { useState } from 'react';
import { Button, Field, Notice } from '../../ui';
import { errorMessage } from '../../lib/api';
import { oneLine, RULE_MAX, textProblem } from './model';

/**
 * FD-168: a card's rule, reworded in place. Save sends the new wording; Reset to default appears only when the rule was
 * changed. A refusal stays in the editor and says why.
 */
export function RuleEditor({ title, rule, edited, onSave, onReset, onClose }: {
  title: string;
  rule: string;
  edited: boolean;
  onSave: (rule: string) => Promise<void>;
  onReset: () => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(rule);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const problem = draft === rule ? null : textProblem(draft, RULE_MAX);

  const run = async (kind: 'save' | 'reset', act: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await act();
      onClose();
    } catch (err) {
      setError(`Not saved: ${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="gr-edit">
      <Field
        label={`${title} rule`}
        hideLabel
        multiline
        rows={4}
        value={draft}
        onChange={(v) => setDraft(oneLine(v))}
        error={problem ?? undefined}
        hint={`One sentence the assistant reads in every conversation. ${draft.trim().length}/${RULE_MAX}`}
        disabled={busy !== null}
      />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="gr-edit__actions">
        <Button small busy={busy === 'save'} disabled={busy !== null || problem !== null || draft.trim() === rule} onClick={() => void run('save', () => onSave(draft.trim()))}>
          Save
        </Button>
        {edited && (
          <Button small variant="secondary" busy={busy === 'reset'} disabled={busy !== null} onClick={() => void run('reset', onReset)}>
            Reset to default
          </Button>
        )}
        <Button small variant="ghost" disabled={busy !== null} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
