import type { WorkflowDetail, WorkflowPreview, WorkflowSummary } from '@contracts';
import { useEffect, useRef, useState } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { Button, Notice, Sheet, Spinner } from '../../ui';
import { previewWorkflow, setWorkflowStatus } from './api';
import { batchHeading, confirmOffText, previewRow, refusalOutcome, stepKindWords, switchOnText, unavailableLine, WORDS } from './model';

/** The first batch is listed up to this many rows. */
const SHOWN = 10;

/** What the dialog says about a preview: the pacing, who is left out, a missing field, and the first batch's rows. */
export function SwitchOnBody({ preview, stepLabel }: { preview: WorkflowPreview; stepLabel: (stepId: string) => string }) {
  const text = switchOnText(preview);
  const unavailable = unavailableLine(preview.unavailable_fields);
  const rows = preview.first_batch.slice(0, SHOWN).map((m) => previewRow(m, stepLabel(m.step_id)));
  return (
    <div className="wf-switch">
      {unavailable && <Notice tone="error">{unavailable}</Notice>}
      {text.lines.map((line) => (
        <p key={line} className="wf-switch__line">{line}</p>
      ))}
      {rows.length > 0 && (
        <>
          <h4 className="wf-switch__heading">{batchHeading(rows.length, preview.batch)}</h4>
          <ul className="wf-rows">
            {rows.map((r, i) => (
              <li key={i} className={r.skipped ? 'wf-row wf-row--skipped' : 'wf-row'}>
                <span className="wf-row__who" dir="auto">{r.who}</span>
                <span className="wf-row__step">{r.step}</span>
                <span className="wf-row__channel">{r.channel}</span>
                <span className="wf-row__text" dir="auto">{r.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const codeOf = (err: unknown): string => (err instanceof ApiError ? err.code : errorMessage(err));

/**
 * Switching a cadence on or off (admin). On: FD-44's preview first, its numbers shown, then the status with the
 * preview's token; a stale token is previewed again once. Off: the contract's confirm. `onDone` runs after a switch.
 */
export function SwitchDialog({ workflow, detail, to, onClose, onDone }: {
  workflow: WorkflowSummary;
  /** the cadence's settings, for the rows' step names; the dialog works without them */
  detail: WorkflowDetail | undefined;
  to: 'on' | 'off';
  onClose: () => void;
  onDone: () => void;
}) {
  const [preview, setPreview] = useState<WorkflowPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // How many times a stale preview has been taken again for this switch.
  const attempts = useRef(0);

  const load = async (): Promise<void> => {
    setError(null);
    try {
      setPreview((await previewWorkflow(workflow.key)).preview);
    } catch (err) {
      setError(codeOf(err));
    }
  };
  useEffect(() => {
    if (to === 'on') void load();
    // The preview is taken once when the dialog opens; a stale one is retaken by `confirm`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const teams = Object.fromEntries((detail?.teams ?? []).map((t) => [t.key, t.name]));
  const stepLabel = (id: string): string => {
    const step = detail?.pattern === 'cadence' ? detail.settings.steps.find((s) => s.id === id) : undefined;
    return step ? (step.label?.trim() || stepKindWords(step, { teams })) : id;
  };

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await setWorkflowStatus(workflow.key, to === 'on' && preview ? { status: 'on', preview_token: preview.token } : { status: to });
      onDone();
    } catch (err) {
      const out = refusalOutcome(codeOf(err), attempts.current, preview?.unavailable_fields ?? []);
      if (out.action === 'repreview') {
        attempts.current += 1;
        await load();
        setNote(WORDS.stale);
      } else setError(out.text);
    } finally {
      setBusy(false);
    }
  };

  if (to === 'off') {
    return (
      <Sheet open title={`Switch off ${workflow.name}?`} onClose={onClose}>
        <div className="wf-switch">
          <p className="wf-switch__line">{confirmOffText(workflow.name)}</p>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="wf-switch__actions">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button variant="danger" busy={busy} onClick={() => void confirm()}>Switch off</Button>
          </div>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet open title={preview ? switchOnText(preview, workflow.name).title : `Start ${workflow.name}?`} onClose={onClose}>
      <div className="wf-switch">
        {!preview && !error && <Spinner />}
        {note && <Notice>{note}</Notice>}
        {preview && <SwitchOnBody preview={preview} stepLabel={stepLabel} />}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="wf-switch__actions">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={busy} disabled={!preview || preview.unavailable_fields.length > 0} onClick={() => void confirm()}>Switch on</Button>
        </div>
      </div>
    </Sheet>
  );
}
