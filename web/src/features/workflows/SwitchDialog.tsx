import type { WorkflowPreview, WorkflowSummary } from '@contracts';
import { Phone } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { Button, Notice, Sheet, Spinner } from '../../ui';
import { previewWorkflow, setWorkflowStatus } from './api';
import { batchHeading, confirmOffText, fieldsOf, previewRow, refusalOutcome, stepKindWords, switchOnText, unavailableLine, WORDS } from './model';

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
                <span className="wf-row__channel">
                  {r.call && (
                    <>
                      <Phone size={12} aria-hidden />{' '}
                    </>
                  )}
                  {r.channel}
                </span>
                <span className="wf-row__text" dir="auto">{r.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export const codeOf = (err: unknown): string => (err instanceof ApiError ? err.code : errorMessage(err));

/** The field names a refusal's 409 body carries; none when it is not an ApiError or carries none. */
export const refusedFields = (err: unknown): string[] => (err instanceof ApiError ? fieldsOf(err.body) : []);

/**
 * A dialog's frame (FD-45 review m1): what scrolls is the body, and the buttons sit in a footer that stays at the
 * bottom of the sheet however many rows the first batch lists. `SwitchDialog` and `SaveDialog` both use it.
 */
export function DialogLayout({ children, footer }: { children: ReactNode; footer: ReactNode }) {
  return (
    <div className="wf-switch">
      <div className="wf-switch__scroll">{children}</div>
      <div className="wf-switch__footer">{footer}</div>
    </div>
  );
}

/** Cancel and the confirming button; after a second stale preview, **Review again** takes the preview once more. */
export function DialogFooter({ onCancel, confirm, again }: {
  onCancel: () => void;
  confirm: { label: string; variant?: 'primary' | 'danger'; busy?: boolean; disabled?: boolean; onClick: () => void };
  again?: { onClick: () => void } | null;
}) {
  return (
    <>
      {again && <Button variant="secondary" onClick={again.onClick}>{WORDS.reviewAgain}</Button>}
      <Button variant="secondary" onClick={onCancel}>Cancel</Button>
      <Button variant={confirm.variant ?? 'primary'} busy={confirm.busy} disabled={confirm.disabled} onClick={confirm.onClick}>{confirm.label}</Button>
    </>
  );
}

/**
 * Switching a cadence on or off (admin). On: FD-44's preview first, its numbers shown, then the status with the
 * preview's token; a stale token is previewed again once. Off: the contract's confirm. `onDone` runs after a switch.
 */
export function SwitchDialog({ workflow, to, onClose, onDone }: {
  /** the summary carries the cadence's settings, which name the rows' steps */
  workflow: WorkflowSummary;
  to: 'on' | 'off';
  onClose: () => void;
  onDone: () => void;
}) {
  const [preview, setPreview] = useState<WorkflowPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // After a second stale preview the numbers are shown with Review again, and the switch waits for it.
  const [again, setAgain] = useState(false);
  // How many times a stale preview has been taken again for this switch.
  const attempts = useRef(0);

  const load = async (): Promise<void> => {
    setError(null);
    setAgain(false);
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

  const stepLabel = (id: string): string => {
    const step = workflow.cadence?.steps.find((s) => s.id === id);
    return step ? (step.label?.trim() || stepKindWords(step)) : id;
  };

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await setWorkflowStatus(workflow.key, to === 'on' && preview ? { status: 'on', preview_token: preview.token } : { status: to });
      onDone();
    } catch (err) {
      const out = refusalOutcome(codeOf(err), attempts.current, preview?.unavailable_fields ?? [], refusedFields(err));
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

  if (to === 'off') {
    return (
      <Sheet open title={`Switch off ${workflow.name}?`} onClose={onClose}>
        <DialogLayout footer={<DialogFooter onCancel={onClose} confirm={{ label: 'Switch off', variant: 'danger', busy, onClick: () => void confirm() }} />}>
          <p className="wf-switch__line">{confirmOffText(workflow.name)}</p>
          {error && <Notice tone="error">{error}</Notice>}
        </DialogLayout>
      </Sheet>
    );
  }
  return (
    <Sheet open title={preview ? switchOnText(preview, workflow.name).title : `Start ${workflow.name}?`} onClose={onClose}>
      <DialogLayout
        footer={
          <DialogFooter
            onCancel={onClose}
            again={again ? { onClick: () => { attempts.current = 0; void load(); } } : null}
            confirm={{ label: 'Switch on', busy, disabled: !preview || preview.unavailable_fields.length > 0 || again, onClick: () => void confirm() }}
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

