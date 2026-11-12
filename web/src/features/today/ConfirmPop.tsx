import { Button } from '../../ui';

/** A small confirm step beside the button that asked for it: a sentence, the action, and a way back. */
export function ConfirmPop({ text, action, busy, onConfirm, onCancel }: { text: string; action: string; busy?: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="today-pop" role="alertdialog" aria-label={text}>
      <p>{text}</p>
      <div className="today-pop__actions">
        <Button small variant="danger" busy={busy ?? false} onClick={onConfirm}>
          {action}
        </Button>
        <Button small variant="ghost" disabled={busy ?? false} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
