import type { Channel, PatientListItem } from '@contracts';
import { Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { formatPhone } from '../../lib/format';
import { Button, Notice, Spinner } from '../../ui';
import { linkConfirm, searchPrefill } from './actions-model';

const SEARCH_PAUSE_MS = 300;
const SEARCH_MIN = 2;
const RESULTS = 8;

type Confirming = { id: string; first_name: string; last_name: string; date_of_birth: string };

/**
 * "Link a patient": a search over the patients (2+ characters, after a 300 ms pause; a phone address starts it with its
 * last seven digits), and "Link" on a result, which turns the row into a confirm naming the patient and saying what the
 * assistant will do (consultant Q1). The server decides the tier from the address.
 */
export function LinkPatient({ conversation, onLinked }: { conversation: { id: number; channel: Channel | null; address: string | null }; onLinked: () => void }) {
  const [text, setText] = useState(() => searchPrefill(conversation.channel, conversation.address));
  const [results, setResults] = useState<PatientListItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const inputId = useId();
  const term = text.trim();

  useEffect(() => {
    if (term.length < SEARCH_MIN) {
      setResults(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      setSearching(true);
      api('GET /api/patients', { query: { q: term, limit: RESULTS } }).then(
        (res) => {
          if (!alive) return;
          setResults(res.patients);
          setError(null);
          setSearching(false);
        },
        (err: unknown) => {
          if (!alive) return;
          setError(errorMessage(err));
          setSearching(false);
        },
      );
    }, SEARCH_PAUSE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [term]);

  // The list carries no date of birth: the confirm reads it from the record.
  const ask = async (p: PatientListItem) => {
    setBusy(p.id);
    setError(null);
    try {
      const record = await api('GET /api/patients/:id', { params: { id: p.id } });
      const { first_name, last_name, date_of_birth } = record.patient;
      setConfirming({ id: p.id, first_name, last_name, date_of_birth });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const link = async (patientId: string) => {
    setBusy(patientId);
    setError(null);
    try {
      await api('POST /api/inbox/:id/patient', { params: { id: String(conversation.id) }, body: { patient_id: patientId } });
      setConfirming(null);
      onLinked();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="ib-link">
      <h3 className="section-label">Link a patient</h3>
      <div className="ib-search">
        <Search size={16} aria-hidden />
        <input id={inputId} type="search" aria-label="Search patients by name or phone" placeholder="Search name or phone" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {term.length < SEARCH_MIN ? (
        <p className="small muted">Type at least two characters.</p>
      ) : searching && !results ? (
        <Spinner />
      ) : results && results.length === 0 ? (
        <p className="small muted">No patients match.</p>
      ) : (
        <ul className="ib-link__results" aria-busy={searching}>
          {results?.map((p) => {
            const words = confirming?.id === p.id ? linkConfirm(conversation.channel, confirming) : null;
            return (
              <li key={p.id} className="ib-link__row">
                {words && confirming ? (
                  <div className="ib-link__confirm" role="group" aria-label={words.question}>
                    <strong dir="auto">{words.question}</strong>
                    <p className="small">{words.detail}</p>
                    <div className="btn-row">
                      <Button small busy={busy === p.id} onClick={() => void link(p.id)}>
                        {words.confirm}
                      </Button>
                      <Button small variant="secondary" onClick={() => setConfirming(null)}>
                        {words.cancel}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <span className="ib-link__who">
                      <strong dir="auto">
                        {p.first_name} {p.last_name}
                      </strong>
                      <span className="small muted">{formatPhone(p.phone) || 'No phone'}</span>
                    </span>
                    <Button small variant="secondary" busy={busy === p.id} disabled={busy !== null && busy !== p.id} onClick={() => void ask(p)}>
                      Link
                    </Button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
