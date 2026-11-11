import type { GuardrailCardView, TryHit } from '@contracts';
import { useEffect, useId, useRef, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { Notice, Segmented } from '../../ui';
import { tryPhrase } from './api';
import { hitLine, NO_HIT, segments } from './model';

type Direction = 'in' | 'out';

const DIRECTIONS: { value: Direction; label: string }[] = [
  { value: 'in', label: 'A patient writes' },
  { value: 'out', label: 'The assistant replies' },
];
const PLACEHOLDERS: Record<Direction, string> = {
  in: 'Try “how much is a crown?” or “my face is swollen and I have a fever”',
  out: 'Try “A crown is $1,200.”',
};
/** Results follow the typing once it stops for this long. */
const SETTLE_MS = 300;
const MAX_CHARS = 2000;

interface Result {
  text: string;
  direction: Direction;
  hits: TryHit[];
}

/** Runs the code checks on typed text, live. Nothing typed here is stored. */
export function TryPhrase({ cards }: { cards: GuardrailCardView[] }) {
  const [direction, setDirection] = useState<Direction>('in');
  const [text, setText] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may show its answer: an older one can arrive after it.
  const latest = useRef(0);
  const id = useId();

  useEffect(() => {
    const ask = ++latest.current;
    if (text.trim() === '') {
      setResult(null);
      setError(null);
      return;
    }
    const timer = setTimeout(() => {
      tryPhrase(text, direction).then(
        ({ hits }) => {
          if (ask !== latest.current) return;
          setResult({ text, direction, hits });
          setError(null);
        },
        (err: unknown) => {
          if (ask !== latest.current) return;
          setError(errorMessage(err));
        },
      );
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [text, direction]);

  const spans = (result?.hits ?? []).flatMap((h) => (h.span ? [h.span] : []));

  return (
    <section className="card gr-try" aria-labelledby={`${id}-title`}>
      <div className="gr-try__head">
        <h2 id={`${id}-title`} className="gr-try__title">
          Try a phrase
        </h2>
        <Segmented label="Direction" value={direction} onChange={setDirection} options={DIRECTIONS} />
      </div>
      <label className="sr-only" htmlFor={`${id}-text`}>
        {direction === 'in' ? 'A patient writes' : 'The assistant replies'}
      </label>
      <textarea
        id={`${id}-text`}
        className="textarea gr-try__input"
        rows={3}
        maxLength={MAX_CHARS}
        dir="auto"
        placeholder={PLACEHOLDERS[direction]}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {error && <Notice tone="error">The check could not run: {error}</Notice>}
      {result && (
        <div className="gr-try__result" aria-live="polite">
          <p className={`gr-try__echo gr-try__echo--${result.direction}`} dir="auto">
            {segments(result.text, spans).map((s, i) => (s.hit ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
          </p>
          {result.hits.length === 0 ? (
            <p className="gr-try__none">{NO_HIT}</p>
          ) : (
            <ul className="gr-try__hits">
              {result.hits.map((h) => {
                const line = hitLine(h, cards, result.text);
                return (
                  <li key={`${h.direction}-${h.key}`} className={`gr-hit gr-hit--${h.direction}`}>
                    <span className="gr-hit__label">{line.label}</span>
                    <span className="gr-hit__outcome">{line.outcome}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
