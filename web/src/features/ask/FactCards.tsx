import type { FactCard } from '@contracts';
import { Link } from '../../app/router';
import { Count, TweenText } from '../today/useTween';
import { huddleLines } from './model';

/** A whole number counts up from 0 as the card arrives; other text tweens its numbers when they change. */
function Value({ value }: { value: string }) {
  return /^\d+$/.test(value) ? <Count to={Number(value)} from={0} /> : <TweenText text={value} />;
}

function Figures({ figures }: { figures: { label: string; value: string }[] }) {
  return (
    <dl className="ask-figures">
      {figures.map((f) => (
        <div key={f.label} className="ask-figure">
          <dd className="ask-figure__value">
            <Value value={f.value} />
          </dd>
          <dt className="ask-figure__label">{f.label}</dt>
        </div>
      ))}
    </dl>
  );
}

/** The facts behind an answer, drawn from the server's own figures: a number here is never the model's. */
export function FactCards({ cards, onNavigate }: { cards: FactCard[]; onNavigate?: () => void }) {
  if (cards.length === 0) return null;
  return (
    <div className="ask-cards">
      {cards.map((card, i) => {
        if (card.type === 'today') {
          return (
            <section key={i} className="ask-card" aria-label="Today">
              <h4 className="ask-card__title">Today</h4>
              <Figures figures={card.figures} />
            </section>
          );
        }
        if (card.type === 'list') {
          return (
            <section key={i} className="ask-card" aria-label={card.title}>
              <h4 className="ask-card__title">{card.title}</h4>
              {card.rows.length === 0 ? (
                <p className="muted small">Nothing to show.</p>
              ) : (
                <ul className="ask-rows">
                  {card.rows.map((row, j) => (
                    <li key={j} className="ask-row">
                      {row.cite ? (
                        <Link to={row.cite.href} className="ask-row__label" onClick={onNavigate}>
                          {row.label}
                        </Link>
                      ) : (
                        <span className="ask-row__label">{row.label}</span>
                      )}
                      {row.detail && <span className="ask-row__detail">{row.detail}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        }
        if (card.type === 'huddle') {
          const { figures, gaps } = huddleLines(card.report.body);
          return (
            <section key={i} className="ask-card" aria-label={card.report.name}>
              <h4 className="ask-card__title">{card.report.name}</h4>
              <Figures figures={figures} />
              {gaps.length > 0 && (
                <>
                  <p className="ask-card__sub">Open time to fill</p>
                  <ul className="ask-rows">
                    {gaps.map((g, j) => (
                      <li key={j} className="ask-row">
                        <span className="ask-row__label">{g.label}</span>
                        <span className="ask-row__detail">{g.detail}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          );
        }
        return (
          <section key={i} className="ask-card" aria-label={card.name}>
            <h4 className="ask-card__title">
              {card.name} <span className="ask-card__state">{card.status === 'on' ? 'On' : 'Off'}</span>
            </h4>
            <Figures figures={card.figures} />
          </section>
        );
      })}
    </div>
  );
}
