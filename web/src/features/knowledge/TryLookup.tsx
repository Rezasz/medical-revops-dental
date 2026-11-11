import { KNOWLEDGE_QUERY_MAX, type Passage } from '@contracts';
import { Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from '../../app/router';
import { errorMessage } from '../../lib/api';
import { Button, Notice } from '../../ui';
import { searchKnowledge } from './api';

export const NO_PASSAGES = 'Nothing matches — the assistant would hand this to the team.';

/** "What would the assistant read?": the same search knowledge_lookup runs, with the hit words marked from `parts`. */
export function TryLookup() {
  const [q, setQ] = useState('');
  const [passages, setPassages] = useState<Passage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (e: FormEvent) => {
    e.preventDefault();
    if (q.trim() === '') return;
    setBusy(true);
    setError(null);
    try {
      setPassages((await searchKnowledge(q)).passages);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="kn-try card" aria-labelledby="kn-try-title">
      <div className="kn-try__head">
        <h2 id="kn-try-title" className="kn-try__title">
          Try it
        </h2>
        <p className="small muted">What would the assistant read? Up to three passages, best first.</p>
      </div>
      <form className="kn-try__form" onSubmit={(e) => void run(e)}>
        <label className="sr-only" htmlFor="kn-try-q">
          Ask like a patient would
        </label>
        <input
          id="kn-try-q"
          className="input"
          type="search"
          dir="auto"
          placeholder="Ask like a patient would"
          maxLength={KNOWLEDGE_QUERY_MAX}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Button type="submit" busy={busy} disabled={q.trim() === ''}>
          <Search size={15} aria-hidden />
          Try it
        </Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {passages && passages.length === 0 && <p className="kn-try__none">{NO_PASSAGES}</p>}
      {passages && passages.length > 0 && (
        <ol className="kn-passages">
          {passages.map((p, i) => (
            <li key={i} className="kn-passage">
              <div className="kn-passage__head">
                <Link to={`/assistant/knowledge/${p.doc_id}`} className="kn-passage__title" dir="auto">
                  {p.title}
                </Link>
                {p.heading && (
                  <span className="kn-passage__heading" dir="auto">
                    {p.heading}
                  </span>
                )}
              </div>
              <p className="kn-passage__text" dir="auto">
                {p.parts.map((part, j) => (part.hit ? <mark key={j}>{part.text}</mark> : <span key={j}>{part.text}</span>))}
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
