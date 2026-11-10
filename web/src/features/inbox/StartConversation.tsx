import { MessageSquare } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { navigate } from '../../app/router';
import { ApiError, api, errorMessage } from '../../lib/api';
import { Button } from '../../ui';
import { startErrorText, type StartChannel } from './actions-model';
import { useDismiss } from './ThreadActions';

const CHANNELS: { channel: StartChannel; label: string; needs: 'phone' | 'email' }[] = [
  { channel: 'sms', label: 'SMS', needs: 'phone' },
  { channel: 'whatsapp', label: 'WhatsApp', needs: 'phone' },
  { channel: 'email', label: 'Email', needs: 'email' },
];

/**
 * Opens (or finds) the patient's thread on a channel and goes to it. The first message there is proactive, so the
 * gate's window and caps apply when staff send it. Errors carry codes only.
 */
function useStart() {
  const [busy, setBusy] = useState<StartChannel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = async (patientId: string, channel: StartChannel) => {
    setBusy(channel);
    setError(null);
    try {
      const res = await api('POST /api/inbox/start', { body: { patient_id: patientId, channel } });
      navigate(`/inbox/${res.conversation_id}`);
    } catch (err) {
      setError(startErrorText(err instanceof ApiError ? err.code : '', channel, errorMessage(err)));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, start };
}

/** The record's "Message": a channel picker for the channels the patient has an address for. */
export function StartConversation({ patient }: { patient: { id: string; phone: string | null; email: string | null } }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const { busy, error, start } = useStart();
  useDismiss(box, open, () => setOpen(false));
  const offered = CHANNELS.filter((c) => (c.needs === 'phone' ? patient.phone : patient.email));

  return (
    <div className="ib-menu-anchor ib-start" ref={box}>
      <Button
        small
        variant="secondary"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={offered.length === 0}
        title={offered.length === 0 ? 'No phone or email on file' : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <MessageSquare size={14} aria-hidden /> Message
      </Button>
      {open && (
        <div className="ib-menu ib-menu--left" id={menuId}>
          <p className="ib-menu__group">Message by</p>
          <ul className="ib-menu__list">
            {offered.map((c) => (
              <li key={c.channel}>
                <button type="button" className="ib-menu__item" disabled={busy !== null} onClick={() => void start(patient.id, c.channel)}>
                  <span>
                    {c.label}
                    {busy === c.channel ? '…' : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p className="ib-start__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The phone patients list's "Text": an SMS conversation, at once. A sibling of the row's button, never inside it. */
export function TextButton({ patientId, name }: { patientId: string; name: string }) {
  const { busy, error, start } = useStart();
  return (
    <>
      <Button small variant="secondary" className="ib-text-btn" busy={busy !== null} aria-label={`Text ${name}`} onClick={() => void start(patientId, 'sms')}>
        Text
      </Button>
      {error && (
        <p className="ib-start__error ib-text-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
