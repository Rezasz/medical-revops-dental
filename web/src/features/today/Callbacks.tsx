import type { CallbackOutcome, TodayCallback } from '@contracts';
import { useState } from 'react';
import { api, ApiError, errorMessage } from '../../lib/api';
import { Button, Card, Empty, Notice } from '../../ui';
import { callbackTime } from './model';

const OUTCOMES: { value: Exclude<CallbackOutcome, 'cancelled'>; label: string }[] = [
  { value: 'reached', label: 'Reached' },
  { value: 'no_answer', label: 'No answer' },
  { value: 'voicemail', label: 'Voicemail' },
  { value: 'wrong_number', label: 'Wrong number' },
];
const OUTCOME_LABELS: Record<CallbackOutcome, string> = {
  reached: 'Reached',
  no_answer: 'No answer',
  voicemail: 'Voicemail',
  wrong_number: 'Wrong number',
  cancelled: 'Cancelled',
};

/** The owner has no staff row, so FD-32 refuses their outcome: the buttons stay, and the refusal is said in words. */
const outcomeError = (err: unknown): string =>
  err instanceof ApiError && err.status === 403 ? 'Only a staff member can record how a callback went.' : errorMessage(err);

/** Today's callbacks in time order; a booked one takes its outcome in one click, which refreshes the page. */
export function Callbacks({ callbacks, onChanged }: { callbacks: TodayCallback[]; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const record = async (c: TodayCallback, outcome: CallbackOutcome) => {
    setBusy(`${c.id}:${outcome}`);
    setError(null);
    try {
      await api('POST /api/callbacks/:id/outcome', { params: { id: String(c.id) }, body: { outcome } });
      await onChanged();
    } catch (err) {
      setError(outcomeError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="today-card today-callbacks" title={<h2>Callbacks today</h2>}>
      {error && <Notice tone="error">{error}</Notice>}
      {callbacks.length === 0 ? (
        <Empty>No callbacks booked today.</Empty>
      ) : (
        <ul className="today-list">
          {callbacks.map((c) => (
            <li key={c.id} className="today-callback">
              <span className="today-callback__time">{callbackTime(c)}</span>
              <span className="today-callback__text">
                <strong dir="auto">{c.patient_name ?? 'A patient'}</strong>
                <span className="muted small">{c.team_name}</span>
              </span>
              {c.state === 'done' ? (
                <span className="today-callback__done">{c.outcome ? OUTCOME_LABELS[c.outcome] : 'Done'}</span>
              ) : (
                <span className="today-callback__actions">
                  {OUTCOMES.map((o) => (
                    <Button key={o.value} small variant="secondary" busy={busy === `${c.id}:${o.value}`} disabled={busy !== null} onClick={() => void record(c, o.value)}>
                      {o.label}
                    </Button>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
