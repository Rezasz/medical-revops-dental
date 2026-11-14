import type { DemoResetView, HistoryBlock } from '@contracts';
import { useState, type FormEvent } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { Button, Field, Notice, useAction } from '../../ui';
import { Sheet } from '../../ui/Sheet';
import './demo-data.css';
import { canReset, historyChoice, resetBody, startRefusal } from './reset-model';

// What a reset clears and what it keeps, in the plan's words (FD-87's Web rules)
const CLEARED = ['Conversations and calls', 'Workflow runs', 'Reports and exceptions', 'Website and ads activity', 'Reviews and content', 'Demo time back to now'];
const KEPT = ['Staff and sign-ins', 'Settings', 'Integrations and keys', 'Scenarios', 'Workflows', 'Test suites', 'The audit log'];

type Available = { ok: true } | { ok: false; reason: HistoryBlock } | null;

function Form({ available, onClose, onStarted }: { available: Available; onClose: () => void; onStarted: (view: DemoResetView) => void }) {
  const choice = historyChoice(available);
  const [typed, setTyped] = useState('');
  const [history, setHistory] = useState(choice.checked);
  // A locked box is never on, whatever it was when the dialog opened
  const wantsHistory = !choice.disabled && history;
  const start = useAction(async () => {
    try {
      const res = await api('POST /api/demo/reset', { body: resetBody(typed, wantsHistory) });
      onStarted(res.reset);
    } catch (err) {
      // A refusal in words where there is one; otherwise the server's own message
      throw new Error((err instanceof ApiError ? startRefusal(err.code) : null) ?? errorMessage(err));
    }
  });
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (canReset(typed) && !start.busy) void start.run();
  };
  return (
    <form className="stack reset-dialog" onSubmit={submit}>
      <div className="reset-dialog__lists">
        <section className="reset-dialog__group">
          <h3 className="reset-dialog__heading">Cleared</h3>
          <ul className="reset-dialog__list">
            {CLEARED.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
        <section className="reset-dialog__group">
          <h3 className="reset-dialog__heading">Kept</h3>
          <ul className="reset-dialog__list">
            {KEPT.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      </div>
      <p className="muted small">The app pauses while it runs, and the page reloads when it is back.</p>
      <label className="reset-dialog__history">
        <input type="checkbox" checked={wantsHistory} disabled={choice.disabled} onChange={(e) => setHistory(e.target.checked)} />
        <span>
          Write 91 days of demo history afterwards
          {choice.reason !== null && <span className="muted small reset-dialog__reason">{choice.reason}</span>}
        </span>
      </label>
      <Field label="Type RESET to confirm" value={typed} onChange={setTyped} autoComplete="off" />
      {start.error && <Notice tone="error">{start.error}</Notice>}
      <div className="btn-row sheet__actions">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="danger" busy={start.busy} disabled={!canReset(typed)}>
          Reset demo
        </Button>
      </div>
    </form>
  );
}

/** The confirmation: a sheet below 768 px and a dialog from it (FD-85's Sheet). The form mounts fresh each time it opens. */
export function ResetDialog({ open, available, onClose, onStarted }: { open: boolean; available: Available; onClose: () => void; onStarted: (view: DemoResetView) => void }) {
  return (
    <Sheet open={open} title="Reset the demo" onClose={onClose}>
      <Form available={available} onClose={onClose} onStarted={onStarted} />
    </Sheet>
  );
}
