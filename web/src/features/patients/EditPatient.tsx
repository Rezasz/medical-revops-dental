import type { PatientRecord } from '@contracts';
import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { shortDate } from '../../lib/format';
import { Button, Field, Notice, Select, Sheet, Toggle } from '../../ui';
import { CHANNEL_OPTIONS, LANGUAGE_OPTIONS, editPatch, emptiedFields, formFromRecord, rebaseForm, saveEdit, type EditForm } from './model';

function Form({ record, onClose, onSaved, onStale }: {
  record: PatientRecord;
  onClose: () => void;
  onSaved: (record: PatientRecord) => void;
  onStale: () => void;
}) {
  const [form, setForm] = useState<EditForm>(() => formFromRecord(record));
  // The record changed under the open form (a refetch after a failed save): fields the user has not edited follow it,
  // so a retry sends only what they changed.
  const [base, setBase] = useState(record);
  if (record !== base) {
    setBase(record);
    setForm((f) => rebaseForm(f, base, record));
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = editPatch(record, form);
  const emptied = emptiedFields(record, form);
  const set = <K extends keyof EditForm>(key: K, value: EditForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setPref = (key: keyof EditForm['contact_prefs'], value: boolean) => setForm((f) => ({ ...f, contact_prefs: { ...f.contact_prefs, [key]: value } }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!patch || busy) return;
    setBusy(true);
    setError(null);
    const failed = await saveEdit(() => api('PATCH /api/patients/:id', { params: { id: record.patient.id }, body: patch }), { onSaved, onStale });
    // On success the sheet is closing; on failure the form stays for another try.
    if (failed !== null) {
      setError(failed);
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={save} noValidate>
      <dl className="panel-list panel-list--readonly">
        <div className="panel-row">
          <dt>Name</dt>
          <dd dir="auto">
            {record.patient.first_name} {record.patient.last_name}
          </dd>
        </div>
        <div className="panel-row">
          <dt>Date of birth</dt>
          <dd>{shortDate(record.patient.date_of_birth, '')}</dd>
        </div>
      </dl>
      <p className="muted small">Change these in Dentrix.</p>

      <Field label="Phone" type="tel" inputMode="tel" autoComplete="off" value={form.phone} onChange={(v) => set('phone', v)} error={emptied.includes('phone') ? 'Remove it in Dentrix.' : null} />
      <Field label="Email" type="email" inputMode="email" autoComplete="off" value={form.email} onChange={(v) => set('email', v)} error={emptied.includes('email') ? 'Remove it in Dentrix.' : null} />
      <Select label="Preferred channel" value={form.preferred_channel} onChange={(v) => set('preferred_channel', v)} options={CHANNEL_OPTIONS} />
      <Select label="Language" value={form.preferred_language} onChange={(v) => set('preferred_language', v)} options={LANGUAGE_OPTIONS} />

      <fieldset className="prefs">
        <legend className="field__label">May contact by</legend>
        <Toggle label="Text message" checked={form.contact_prefs.sms} onChange={(v) => setPref('sms', v)} />
        <Toggle label="Email" checked={form.contact_prefs.email} onChange={(v) => setPref('email', v)} />
        <Toggle label="Phone call" checked={form.contact_prefs.phone} onChange={(v) => setPref('phone', v)} />
      </fieldset>

      {error && <Notice tone="error">{error}</Notice>}
      <div className="btn-row sheet__actions">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" busy={busy} disabled={patch === null}>
          Save to Dentrix
        </Button>
      </div>
    </form>
  );
}

/** Phone, email and contact preferences, sent to Dentrix; names and date of birth are shown, not editable. */
export function EditPatient({ open, record, onClose, onSaved, onStale }: {
  open: boolean;
  record: PatientRecord;
  onClose: () => void;
  /** the record Dentrix answered with */
  onSaved: (record: PatientRecord) => void;
  /** a save failed (a conflict, or part of it written): reload the record behind the form */
  onStale: () => void;
}) {
  return (
    <Sheet open={open} title="Edit patient" onClose={onClose}>
      <Form record={record} onClose={onClose} onSaved={onSaved} onStale={onStale} />
    </Sheet>
  );
}
