import type { SetupCheckView, SetupScore } from '@contracts';
import { Check } from 'lucide-react';
import { Link } from '../../app/router';
import { Notice } from '../../ui';
import { fixLink, scoreTone } from './model';

/** The page's own path: a fix link into one of its sections scrolls there instead of navigating. */
export const SETUP_PATH = '/assistant/setup';

function Row({ check, patterns, onGo }: { check: SetupCheckView; patterns: string[]; onGo: (section: string) => void }) {
  const fix = check.done ? null : fixLink(check, patterns);
  const [path, hash] = fix ? fix.path.split('#') : [];
  return (
    <li className="su-check">
      <span className={`su-box ${check.done ? 'su-box--done' : ''}`} aria-hidden>
        {check.done && <Check size={13} strokeWidth={3} />}
      </span>
      <span className="su-check__text">
        <span className="su-check__label">{check.label}</span>
        <span className="su-check__detail">{check.detail}</span>
      </span>
      {fix &&
        (path === SETUP_PATH && hash ? (
          <a
            className="su-fix"
            href={fix.path}
            onClick={(e) => {
              e.preventDefault();
              onGo(hash);
            }}
          >
            {fix.label}
          </a>
        ) : (
          <Link className="su-fix" to={fix.path}>
            {fix.label}
          </Link>
        ))}
    </li>
  );
}

/** The setup score (design 23's step card): the score and its bar, what is still missing with where to fix it, and what is done. */
export function ScoreCard({ score, patterns, onGo, error }: { score: SetupScore | null; patterns: string[]; onGo: (section: string) => void; error: string | null }) {
  if (!score) return <section className="card su-score">{error ? <Notice tone="error">The setup score could not load: {error}</Notice> : <p className="su-note">Checking your setup…</p>}</section>;
  const missing = score.checks.filter((c) => !c.done);
  const done = score.checks.filter((c) => c.done);
  const tone = scoreTone(score.score);
  return (
    <section className="card su-score" aria-label="Setup score">
      <div className="su-score__top">
        <p className="su-score__number">
          <span className={`su-score__value su-tone--${tone}`}>{score.score}</span>
          <span className="su-score__max">/{score.max}</span>
        </p>
        <div
          className="su-bar"
          role="progressbar"
          aria-label="Setup score"
          aria-valuemin={0}
          aria-valuemax={score.max}
          aria-valuenow={score.score}
        >
          <span className={`su-bar__fill su-bar__fill--${tone}`} style={{ width: `${score.score}%` }} />
        </div>
      </div>
      <h2 className="su-score__title">What&rsquo;s missing</h2>
      {missing.length === 0 ? (
        <p className="su-note">Nothing missing.</p>
      ) : (
        <ul className="su-checks">
          {missing.map((c) => (
            <Row key={c.id} check={c} patterns={patterns} onGo={onGo} />
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <details className="su-done">
          <summary>{done.length} done</summary>
          <ul className="su-checks">
            {done.map((c) => (
              <Row key={c.id} check={c} patterns={patterns} onGo={onGo} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
