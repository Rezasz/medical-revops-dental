import type { PatientListItem, PatientSuggestion, ReviewView } from '@contracts';
import { Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Link } from '../../app/router';
import { serverNowMs } from '../../lib/clock';
import { Button, Notice, Sheet, Spinner } from '../../ui';
import type { ReputationClient } from './api';
import { actionErrorText, SUGGESTIONS_COPY, visitDate } from './model';

const SEARCH_PAUSE_MS = 300;
const SEARCH_MIN = 2;

type Pick = { id: string; name: string } | null;

/**
 * The sheet's body. It lives only while the sheet is open, so closing it drops the suggestions and the search from
 * memory. Suggestions are asked for on **Who might this be?** alone, never ahead.
 */
function FollowUpBody({ review, client, onOpened }: { review: ReviewView; client: ReputationClient; onOpened: (conversationId: number) => void }) {
  const [suggestions, setSuggestions] = useState<PatientSuggestion[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<PatientListItem[] | null>(null);
  const [pick, setPick] = useState<Pick>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<number | null>(null);
  const group = useId();
  const q = term.trim();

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

  const ask = async (): Promise<void> => {
    setAsking(true);
    setError(null);
    try {
      setSuggestions(await client.suggestions(review.id));
    } catch (err) {
      setError(actionErrorText(err));
    } finally {
      setAsking(false);
    }
  };

  const open = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const id = await client.followUp(review.id, pick?.id ?? null);
      setOpened(id);
      onOpened(id);
    } catch (err) {
      setError(actionErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (opened !== null) {
    return (
      <div className="repu-fu">
        <Notice tone="ok">Follow-up opened for the front office{pick ? ', linked to the patient you picked' : ''}.</Notice>
        <p className="small muted">Reach out by phone or from the patient's thread. Never discuss this review publicly.</p>
        <Link className="btn btn--block" to={`/inbox/${opened}`}>
          Open the follow-up
        </Link>
      </div>
    );
  }

  const option = (id: string | null, label: string, sub: string | null) => (
    <label key={id ?? 'none'} className="repu-fu__option">
      <input type="radio" name={group} checked={(pick?.id ?? null) === id} onChange={() => setPick(id === null ? null : { id, name: label })} />
      <span>
        <strong dir="auto">{label}</strong>
        {sub && <span className="small muted"> · {sub}</span>}
      </span>
    </label>
  );

  return (
    <div className="repu-fu">
      <p className="small">
        A {review.rating}★ review on {review.platform_name}. Find who wrote it, if you can, and the front office follows up in
        private.
      </p>
      <p className="repu-fu__copy">{SUGGESTIONS_COPY}</p>

      <section className="repu-fu__group" aria-label="Who might this be?">
        {suggestions === null ? (
          <Button variant="secondary" small busy={asking} onClick={() => void ask()}>
            Who might this be?
          </Button>
        ) : suggestions.length === 0 ? (
          <p className="small muted">No likely patients from the name and recent visits.</p>
        ) : (
          <div role="radiogroup" aria-label="Suggestions">
            {suggestions.map((s) => option(s.patient_id, s.name, `Last visit ${visitDate(s.last_visit, serverNowMs())}`))}
          </div>
        )}
      </section>

      <section className="repu-fu__group" aria-label="Search patients">
        <div className="ib-search repu-fu__search">
          <Search size={16} aria-hidden />
          <input type="search" aria-label="Search patients by name or phone" placeholder="Search name or phone" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        {results === null ? null : results.length === 0 ? (
          <p className="small muted">No patients match.</p>
        ) : (
          <div role="radiogroup" aria-label="Search results">
            {results.map((p) => option(p.id, `${p.first_name} ${p.last_name}`, null))}
          </div>
        )}
        {q.length >= SEARCH_MIN && results === null && <Spinner />}
      </section>

      <div className="repu-fu__group">{option(null, 'No one', 'open it without a patient')}</div>

      {error && <Notice tone="error">{error}</Notice>}
      <Button block busy={busy} onClick={() => void open()}>
        Open follow-up
      </Button>
    </div>
  );
}

/** Follow up privately: who wrote it (a guess, only when asked), then one private operations item for the front office. */
export function FollowUpSheet({ review, client, onClose, onOpened }: { review: ReviewView | null; client: ReputationClient; onClose: () => void; onOpened: (reviewId: number, conversationId: number) => void }) {
  return (
    <Sheet open={review !== null} title="Follow up privately" onClose={onClose}>
      {review !== null && <FollowUpBody key={review.id} review={review} client={client} onOpened={(id) => onOpened(review.id, id)} />}
    </Sheet>
  );
}
