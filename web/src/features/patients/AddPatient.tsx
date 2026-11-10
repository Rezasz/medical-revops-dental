import type { PatientsApi } from '@contracts';
import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { practiceToday } from '../../lib/format';
import { Button, Field, Notice, Select, Sheet } from '../../ui';
import { CHANNEL_OPTIONS, LANGUAGE_OPTIONS, apiErrorText, type Channel, type Language } from './model';

type Added = PatientsApi['POST /api/patients']['res'];

/** What is wrong with the form, field by field; empty when it can be sent. Date of birth may not be in the future. */
function problems(f: { first: string; last: string; dob: string }, today: string): { first?: string; last?: string; dob?: string } {
  const out: { first?: string; last?: string; dob?: string } = {};
  if (!f.first.trim()) out.first = 'Enter a first name.';
  if (!f.last.trim()) out.last = 'Enter a last name.';
  if (!f.dob) out.dob = 'Enter a date of birth.';
  else if (f.dob > today) out.dob = "Date of birth can't be in the future.";
  return out;
}

function Form({ onClose, onAdded }: { onClose: () => void; onAdded: (result: Added) => void }) {
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [dob, setDob] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [channel, setChannel] = useState<Channel>('sms');
  const [language, setLanguage] = useState<Language>('en');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Errors show once the person has tried to save.
  const [tried, setTried] = useState(false);
  const bad = problems({ first, last, dob }, practiceToday());

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (busy || Object.keys(bad).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      onAdded(
        await api('POST /api/patients', {
          body: {
            first_name: first.trim(),
            last_name: last.trim(),
            date_of_birth: dob,
            ...(phone.trim() ? { phone: phone.trim() } : {}),
            ...(email.trim() ? { email: email.trim() } : {}),
            preferred_channel: channel,
            preferred_language: language,
          },
        }),
      );
    } catch (err) {
      setError(apiErrorText(err));
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <Field label="First name" value={first} onChange={setFirst} autoComplete="off" maxLength={100} dir="auto" error={tried ? (bad.first ?? null) : null} />
      <Field label="Last name" value={last} onChange={setLast} autoComplete="off" maxLength={100} dir="auto" error={tried ? (bad.last ?? null) : null} />
      <Field label="Date of birth" type="date" value={dob} onChange={setDob} error={tried ? (bad.dob ?? null) : null} />
      <Field label="Phone" type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={setPhone} />
      <Field label="Email" type="email" inputMode="email" autoComplete="off" value={email} onChange={setEmail} />
      <Select label="Preferred channel" value={channel} onChange={setChannel} options={CHANNEL_OPTIONS} />
      <Select label="Language" value={language} onChange={setLanguage} options={LANGUAGE_OPTIONS} />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="btn-row sheet__actions">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" busy={busy}>
          Add to Dentrix
        </Button>
      </div>
    </form>
  );
}

/** Registers a new patient in Dentrix. Someone already there (same name and birth date) comes back with created false. */
export function AddPatient({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (result: Added) => void }) {
  return (
    <Sheet open={open} title="Add patient" onClose={onClose}>
      <Form onClose={onClose} onAdded={onAdded} />
    </Sheet>
  );
}
