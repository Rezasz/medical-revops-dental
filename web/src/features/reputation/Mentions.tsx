import type { ReputationSummary } from '@contracts';
import { REPLY_RULES } from '@contracts';
import { deltaText, RULES_FOOT } from './model';

/** What patients mention: the summary's top topics, each with its share of the last 30 days and its change in points. */
export function Mentions({ topics }: { topics: ReputationSummary['topics'] }) {
  return (
    <section className="repu-side-card" aria-labelledby="repu-mentions">
      <h2 id="repu-mentions" className="repu-side-card__title">
        What patients mention
      </h2>
      {topics.length === 0 ? (
        <p className="small muted">Not enough reviews in the last 30 days.</p>
      ) : (
        <ul className="repu-topics">
          {topics.map((t) => {
            const d = deltaText(t.delta);
            const pct = Math.round(t.share * 100);
            return (
              <li key={t.key} className="repu-topic">
                <span className="repu-topic__label">{t.label}</span>
                <span className={`repu-topic__delta repu-topic__delta--${d.tone}`} aria-label={`${d.tone === 'up' ? 'up' : d.tone === 'down' ? 'down' : 'no change'} ${Math.abs(t.delta)} points`}>
                  {d.text}
                </span>
                <span className="repu-topic__bar" role="img" aria-label={`${pct}% of reviews`}>
                  <i style={{ width: `${Math.max(2, pct)}%` }} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The three public reply rules, as the drafting prompt reads them. */
export function ReplyRules() {
  return (
    <section className="repu-side-card" aria-labelledby="repu-rules">
      <h2 id="repu-rules" className="repu-side-card__title">
        Reply rules
      </h2>
      <ul className="repu-rules">
        {REPLY_RULES.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      <p className="small muted">{RULES_FOOT}</p>
    </section>
  );
}
