import type { TrackedQuestion } from '@contracts';
import { Check, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, Field, Notice, Tag } from '../../ui';
import { canTrack, rankPill, visibilityErrorText } from './model';

const ENGINES = [
  { key: 'ai_overview', label: 'AI Overview' },
  { key: 'chatgpt', label: 'ChatGPT' },
  { key: 'perplexity', label: 'Perplexity' },
] as const;

/** Whether an engine cites the practice for the question: "Cited" with a check in success, "Not yet" muted. */
export function EngineChip({ cited }: { cited: boolean }) {
  return cited ? (
    <Tag tone="green" icon={Check}>
      Cited
    </Tag>
  ) : (
    <Tag tone="muted">Not yet</Tag>
  );
}

/** Google #: 1–3 success, 4–10 accent, over 10 muted, a dash when unranked. */
export function RankPill({ rank }: { rank: number | null }) {
  const pill = rankPill(rank);
  return (
    <span className={`vis-rank vis-rank--${pill.tone}`} aria-label={rank === null ? 'Not ranked' : `Google position ${rank}`}>
      {pill.label}
    </span>
  );
}

/**
 * The tracked patient questions: on a wide screen a table (the question, Google # and the three engines); below 768px
 * each row is a card with the four indicators in one row. Admins add a question and remove one with the icon on its row.
 * A question is public search text, so it is shown but never logged.
 */
export function Questions({ questions, admin, onAdd, onRemove }: {
  questions: readonly TrackedQuestion[];
  admin: boolean;
  onAdd: (query: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const run = async (key: string, fn: () => Promise<void>): Promise<boolean> => {
    setBusy(key);
    setFailure(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setFailure(visibilityErrorText(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!canTrack(text) || busy !== null) return;
    if (await run('add', () => onAdd(text.trim()))) setText('');
  };

  return (
    <section className="vis-section" aria-labelledby="vis-q-title">
      <h2 className="section-label" id="vis-q-title">
        Tracked patient questions
      </h2>
      {admin && (
        <form className="vis-track" onSubmit={(e) => void submit(e)}>
          <Field label="Track a question" hideLabel value={text} onChange={setText} placeholder="e.g. dentist open saturday" maxLength={160} disabled={busy === 'add'} />
          <Button type="submit" busy={busy === 'add'} disabled={!canTrack(text) || busy !== null}>
            <Plus size={16} aria-hidden />
            Track a question
          </Button>
        </form>
      )}
      {failure && <Notice tone="error">{failure}</Notice>}
      {questions.length === 0 ? (
        <p className="muted">No questions are tracked yet.</p>
      ) : (
        <table className="vis-table">
          <thead>
            <tr>
              <th scope="col">Question</th>
              <th scope="col">Google #</th>
              {ENGINES.map((e) => (
                <th key={e.key} scope="col">
                  {e.label}
                </th>
              ))}
              {admin && (
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {questions.map((q) => (
              <tr key={q.id}>
                <td className="vis-table__q" dir="auto">
                  {q.query}
                </td>
                <td data-label="Google #">
                  <RankPill rank={q.google_rank} />
                </td>
                {ENGINES.map((e) => (
                  <td key={e.key} data-label={e.label}>
                    <EngineChip cited={q[e.key]} />
                  </td>
                ))}
                {admin && (
                  <td className="vis-table__x">
                    <button type="button" className="vis-remove" aria-label="Stop tracking this question" disabled={busy !== null} onClick={() => void run(q.id, () => onRemove(q.id))}>
                      <X size={16} aria-hidden />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
