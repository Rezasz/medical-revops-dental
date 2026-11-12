import type { ReferralUrgency, Specialty } from '@contracts';
import { useState, type FormEvent } from 'react';
import { navigate } from '../../app/router';
import { api } from '../../lib/api';
import { Button, Field, Notice, Segmented, Select, Sheet } from '../../ui';
import { apiErrorText } from '../patients/model';
import { REASON_MAX, SPECIALTY_OPTIONS, URGENCY_OPTIONS, reasonProblem, startBody, startHint } from './model';

function Form({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const [specialty, setSpecialty] = useState<Specialty>('endodontics');
  const [urgency, setUrgency] = useState<ReferralUrgency>('routine');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = reasonProblem(reason);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || problem) return;
    setBusy(true);
    setError(null);
    try {
      const { referral } = await api('POST /api/referrals', { body: startBody(patientId, specialty, urgency, reason) });
      // The draft is an item for the team: the specialist is chosen and the referral sent from its card.
      if (referral.conversation_id !== null) navigate(`/inbox/${referral.conversation_id}`);
      else onClose();
    } catch (err) {
      setError(apiErrorText(err));
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={(e) => void submit(e)} noValidate>
      <Select label="Specialty" value={specialty} onChange={setSpecialty} options={SPECIALTY_OPTIONS} />
      <div className="field">
        <span className="field__label">Urgency</span>
        <Segmented label="Urgency" value={urgency} onChange={setUrgency} options={URGENCY_OPTIONS} />
        <span className="field__hint">{startHint(urgency)}</span>
      </div>
      <Field label="Reason (optional)" value={reason} onChange={setReason} multiline rows={4} dir="auto" maxLength={REASON_MAX} error={problem} hint="Goes to the specialist with the referral. It is never written to the logs." />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="btn-row sheet__actions">
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" busy={busy} disabled={busy || problem !== null}>
          Start referral
        </Button>
      </div>
    </form>
  );
}

/** Starts a referral: FD-20's Sheet, a bottom sheet on a phone and a centred dialog on a wide screen. */
export function ReferDialog({ patientId, open, onClose }: { patientId: string; open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} title="Refer to a specialist" onClose={onClose}>
      <Form patientId={patientId} onClose={onClose} />
    </Sheet>
  );
}
