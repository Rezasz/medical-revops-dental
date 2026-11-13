import type { ProposalView } from '@contracts';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { useBrowserNow } from '../workflows/useLiveData';
import { cardPhase, confirmLabelOf, countdownText, DECLINED_TEXT, EXPIRED_TEXT, eyebrowOf, failureText, sendingText } from './proposal-model';
import './proposal.css';

/**
 * A change the assistant proposed (FD-60): what will run, to whom, and the exact text, with its maker's OK and Cancel.
 * Only a tap runs it: neither button is the default focus, and Enter in the ask input never reaches here. The countdown
 * ticks on the browser's real clock (proposal-model.ts says why).
 */
export function ProposalCard({ proposal }: { proposal: ProposalView }) {
  const [view, setView] = useState(proposal);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useBrowserNow().getTime();
  const phase = error === 'expired' ? 'expired' : cardPhase(view, now, sending);
  const id = String(view.id);

  async function decide(approve: boolean): Promise<void> {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const res = approve
        ? await api('POST /api/ask/proposals/:id/approve', { params: { id }, body: { token: view.token ?? '' } })
        : await api('POST /api/ask/proposals/:id/decline', { params: { id } });
      setView(res.proposal);
    } catch (err) {
      // The refusal's code only: never its message.
      setError(err instanceof ApiError ? err.code : 'unavailable');
    } finally {
      setSending(false);
    }
  }

  const live = phase === 'pending' && error === null;
  return (
    <section className={`proposal proposal--${phase}`} aria-label={view.preview.title}>
      <p className="proposal__eyebrow">{eyebrowOf(view)}</p>
      <h3 className="proposal__title">{view.preview.title}</h3>
      {view.preview.rows.length > 0 && (
        <dl className="proposal__rows">
          {view.preview.rows.map((r, i) => (
            <div key={i} className="proposal__row">
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {view.preview.message !== null && <p className="proposal__message">{view.preview.message}</p>}
      {phase === 'pending' && (
        <div className="proposal__actions">
          <button type="button" className="proposal__primary" disabled={!live} onClick={() => void decide(true)}>
            {confirmLabelOf(view)}
          </button>
          <button type="button" className="proposal__cancel" disabled={!live} onClick={() => void decide(false)}>
            Cancel
          </button>
        </div>
      )}
      <p className="proposal__status" role="status">
        {phase === 'pending' && error === null && countdownText(view, now)}
        {phase === 'pending' && error !== null && failureText(error)}
        {phase === 'sending' && sendingText(view.kind)}
        {phase === 'done' && (
          <>
            <Check size={14} aria-hidden="true" /> {view.outcome ?? 'Done'}
          </>
        )}
        {phase === 'failed' && failureText(view.error ?? 'unavailable')}
        {phase === 'declined' && DECLINED_TEXT}
        {phase === 'expired' && EXPIRED_TEXT}
      </p>
    </section>
  );
}
