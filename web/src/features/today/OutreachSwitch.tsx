import { useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Button, Notice } from '../../ui';
import { ConfirmPop } from './ConfirmPop';
import { OUTREACH_WORDS } from './model';

/** The header's Pause all outreach, for admins while outreach runs: a ghost danger button that asks first. */
export function PauseButton({ outreach, onChanged }: { outreach: { paused: boolean; can_change: boolean }; onChanged: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!outreach.can_change || outreach.paused) return null;

  const pause = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST /api/gate/outreach/pause');
      setAsking(false);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="today-pause">
      <Button variant="danger" className="today-pause__btn" onClick={() => setAsking(true)} disabled={asking}>
        Pause all outreach
      </Button>
      {asking && <ConfirmPop text={OUTREACH_WORDS.confirm} action="Pause all outreach" busy={busy} onConfirm={() => void pause()} onCancel={() => setAsking(false)} />}
      {error && <Notice tone="error">{error}</Notice>}
    </span>
  );
}

/** Every user sees this while outreach is paused; admins can resume. */
export function PausedBar({ outreach, onChanged }: { outreach: { paused: boolean; can_change: boolean }; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!outreach.paused) return null;

  const resume = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST /api/gate/outreach/resume');
      await onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="today-paused" role="status">
      <Notice tone="warn">
        <span className="today-paused__row">
          <span>{OUTREACH_WORDS.bar}</span>
          {outreach.can_change && (
            <Button small variant="secondary" busy={busy} onClick={() => void resume()}>
              Resume
            </Button>
          )}
        </span>
      </Notice>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
