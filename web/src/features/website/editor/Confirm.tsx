import type { ReactNode } from 'react';
import { Button, Sheet } from '../../../ui';

/** A yes/no sheet: what will happen in `children`, then the two buttons. */
export function ConfirmSheet({ open, title, confirmLabel, cancelLabel = 'Cancel', danger, busy, onConfirm, onClose, children }: {
  open: boolean;
  title: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      <div className="editor-confirm">
        {children}
        <div className="btn-row editor-confirm__row">
          <Button variant="secondary" onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
