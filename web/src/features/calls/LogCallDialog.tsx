import type { CallListItem, PatientListItem } from '@contracts';
import { Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { serverNowMs } from '../../lib/clock';
import { Button, Field, Notice, Segmented, Select, Sheet, Spinner } from '../../ui';
import { callsClient, failureCode, type CallsClient } from './api';
import { defaultForm, DIRECTION_OPTIONS, LOG_CALL_LABELS as L, logCallErrorText, newClientRef, OUTCOME_OPTIONS, toInput, validate, type LogCallForm, type LogCallProblems } from './logCall-model';

// Log a call (plan FD-103): staff write down a call they took or made on the practice's own phones. It lands on the
// patient's voice thread with no transcript and lists under Staff. The words and the rules are in logCall-model.ts.

const SEARCH_PAUSE_MS = 300;
const SEARCH_MIN = 2;

/** The kit's Field takes no `time` type, so this is the same markup. */
function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <input id={id} className="input" type="time" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export type LogCallPatient = { id: string; name: string };

function Form({ patient, client, onClose, onLogged }: { patient: LogCallPatient | null; client: CallsClient; onClose: () => void; onLogged: (call: CallListItem) => void }) {
  const [form, setForm] = useState<LogCallForm>(() => defaultForm(serverNowMs(), patient));
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<PatientListItem[] | null>(null);
  // After the first press of Log call the fields that are wrong say so, and stop saying so as they are fixed.
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One reference per opening: pressing the button again after a lost answer is the same call, never a second.
  const ref = useRef(newClientRef());
  const q = term.trim();
  const shown: LogCallProblems = tried ? validate(form, serverNowMs()) : {};
  const set = <K extends keyof LogCallForm>(key: K, value: LogCallForm[K]): void => setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    if (q.length < SEARCH_MIN) {
      setResults(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      client.searchPatients(q).then(
        (rows) => alive && setResults(rows),
        () => alive && setResults([]),
      );
    }, SEARCH_PAUSE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, client]);

  const submit = async (): Promise<void> => {
    const now = serverNowMs();
    setTried(true);
    setError(null);
    const body = toInput(form, ref.current, now);
    if (body === null) return;
    setBusy(true);
    try {
      onLogged(await client.logCall(body));
      onClose();
    } catch (err) {
      setError(logCallErrorText(failureCode(err)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="calls-log"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="field">
        <span className="field__label">{L.patient}</span>
        {form.patient !== null ? (
          <div className="calls-log__picked">
            <strong dir="auto">{form.patient.name}</strong>
            {patient === null && (
              <Button small variant="secondary" onClick={() => set('patient', null)}>
                {L.patientChange}
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="calls-log__search">
              <Search size={16} aria-hidden />
              <input type="search" aria-label={L.patientSearch} placeholder={L.patientPlaceholder} value={term} onChange={(e) => setTerm(e.target.value)} />
            </div>
            {results === null ? (
              q.length >= SEARCH_MIN ? <Spinner /> : null
            ) : results.length === 0 ? (
              <p className="small muted">{L.noMatch}</p>
            ) : (
              <ul className="calls-log__results">
                {results.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      className="calls-log__result"
                      onClick={() => {
                        set('patient', { id: p.id, name: `${p.first_name} ${p.last_name}` });
                        setTerm('');
                        setResults(null);
                      }}
                    >
                      <strong dir="auto">
                        {p.first_name} {p.last_name}
                      </strong>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {shown.patient && <span className="field__error">{shown.patient}</span>}
      </div>

      <Segmented label={L.direction} value={form.direction} onChange={(v) => set('direction', v)} options={DIRECTION_OPTIONS} />

      <fieldset className="calls-log__when">
        <legend className="field__label">{L.when}</legend>
        <Field label={L.date} type="date" value={form.date} onChange={(v) => set('date', v)} />
        <TimeField label={L.time} value={form.time} onChange={(v) => set('time', v)} />
        <Field label={L.minutes} inputMode="numeric" value={form.minutes} onChange={(v) => set('minutes', v)} error={shown.minutes} />
        {shown.when ? <span className="field__error calls-log__wide">{shown.when}</span> : <span className="field__hint calls-log__wide">{L.whenHint}</span>}
      </fieldset>

      <Select label={L.outcome} value={form.outcome} onChange={(v) => set('outcome', v)} options={OUTCOME_OPTIONS} />
      <Field label={L.note} multiline rows={3} value={form.note} onChange={(v) => set('note', v)} error={shown.note} hint={L.noteHint} />

      {error && <Notice tone="error">{error}</Notice>}
      <div className="btn-row sheet__actions">
        <Button variant="secondary" onClick={onClose}>
          {L.cancel}
        </Button>
        <Button type="submit" busy={busy}>
          {L.submit}
        </Button>
      </div>
    </form>
  );
}

/** The dialog: a bottom sheet below 1100 px and a centred dialog from it (the kit's Sheet). `patient` fixes the patient (the patient page's button). */
export function LogCallDialog({ patient = null, client = callsClient, onClose, onLogged }: { patient?: LogCallPatient | null; client?: CallsClient; onClose: () => void; onLogged: (call: CallListItem) => void }) {
  return (
    <Sheet open title={L.title} onClose={onClose}>
      <Form patient={patient} client={client} onClose={onClose} onLogged={onLogged} />
    </Sheet>
  );
}
