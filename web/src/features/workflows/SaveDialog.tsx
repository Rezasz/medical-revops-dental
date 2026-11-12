import type { CadenceSettings, SettingsIssue, WorkflowDetail, WorkflowPreview } from '@contracts';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { Notice, Sheet, Spinner } from '../../ui';
import { previewSettings, saveWorkflow } from './api';
import { confirmBody, issuesOf, type Draft, saveBody } from './editor';
import { refusalOutcome, stepKindWords, WORDS } from './model';
import { codeOf, DialogFooter, DialogLayout, refusedFields, SwitchOnBody } from './SwitchDialog';

/**
 * Saving changes to a workflow that is on (FD-46): the preview of the draft first, FD-45's switch-on content under
 * "Save changes to {name}?", then the PUT with the preview's token. A stale token is previewed again once; a second one
 * says so and offers Review again. A refusal of the settings (400 invalid_settings) closes the dialog and hands the
 * issues to the form. Both calls send the same cleaned settings, so the token covers exactly what is saved.
 */
export function SaveDialog({ workflowKey, name, saved, draft, teams, onClose, onSaved, onIssues }: {
  workflowKey: string;
  name: string;
  saved: Draft;
  draft: Draft;
  teams: { key: string; name: string }[];
  onClose: () => void;
  onSaved: (workflow: WorkflowDetail) => void;
  onIssues: (issues: SettingsIssue[]) => void;
}) {
  const [preview, setPreview] = useState<WorkflowPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(false);
  const attempts = useRef(0);
  // What is previewed is what is saved: one cleaned copy of the settings.
  const settings: CadenceSettings = saveBody(saved, draft).settings;

  const refused = (err: unknown): boolean => {
    // The settings themselves were refused: the form shows each issue under its field.
    if (!(err instanceof ApiError && err.code === 'invalid_settings')) return false;
    onIssues(issuesOf(err.body));
    onClose();
    return true;
  };

  const load = async (): Promise<void> => {
    setError(null);
    setAgain(false);
    try {
      setPreview((await previewSettings(workflowKey, settings)).preview);
    } catch (err) {
      if (!refused(err)) setError(codeOf(err));
    }
  };
  useEffect(() => {
    void load();
    // Taken once when the dialog opens; a stale one is retaken by `confirm`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stepLabel = (id: string): string => {
    const step = draft.settings.steps.find((s) => s.id === id);
    return step ? (step.label?.trim() || stepKindWords(step, { teams: Object.fromEntries(teams.map((t) => [t.key, t.name])) })) : id;
  };

  const confirm = async (): Promise<void> => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const { workflow } = await saveWorkflow(workflowKey, confirmBody(saved, draft, preview));
      onSaved(workflow);
    } catch (err) {
      if (refused(err)) return;
      const out = refusalOutcome(codeOf(err), attempts.current, preview.unavailable_fields, refusedFields(err));
      if (out.action === 'repreview') {
        attempts.current += 1;
        await load();
        setNote(WORDS.stale);
      } else {
        setError(out.text);
        setAgain(out.again === true);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open title={`Save changes to ${name}?`} onClose={onClose}>
      <DialogLayout
        footer={
          <DialogFooter
            onCancel={onClose}
            again={again ? { onClick: () => { attempts.current = 0; void load(); } } : null}
            confirm={{ label: 'Save', busy, disabled: !preview || preview.unavailable_fields.length > 0 || again, onClick: () => void confirm() }}
          />
        }
      >
        {!preview && !error && <Spinner />}
        {note && <Notice>{note}</Notice>}
        {preview && <SwitchOnBody preview={preview} stepLabel={stepLabel} />}
        {error && <Notice tone="error">{error}</Notice>}
      </DialogLayout>
    </Sheet>
  );
}
