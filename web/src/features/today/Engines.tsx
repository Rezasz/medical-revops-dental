import type { TodayResponse } from '@contracts';
import { Link } from '../../app/router';
import { liveTotalLine, pillOf } from './model';
import { TweenText } from './useTween';

/** Your engines: three cards, each line with its state pill and detail, and the live total under them. */
export function Engines({ engines }: { engines: TodayResponse['engines'] }) {
  return (
    <section className="today-engines" aria-labelledby="today-engines-h">
      <h2 id="today-engines-h" className="today-engines__title">
        Your engines
      </h2>
      <div className="today-engines__cards">
        {engines.cards.map((card) => (
          <div key={card.key} className="today-engine">
            <div className="today-engine__head">
              <span className="today-engine__number">{card.number}</span>
              <h3>{card.name}</h3>
            </div>
            <ul className="today-engine__lines">
              {card.lines.map((line) => {
                const pill = pillOf(line.state);
                return (
                  <li key={line.key} className="today-engine__line">
                    <span className="today-engine__text">
                      {line.href ? (
                        <Link to={line.href} className="today-engine__label">
                          {line.label}
                        </Link>
                      ) : (
                        <span className="today-engine__label">{line.label}</span>
                      )}
                      {line.detail && (
                        <span className="today-engine__detail muted small">
                          <TweenText text={line.detail} />
                        </span>
                      )}
                    </span>
                    <span className={`today-pill today-pill--${pill.tone}`}>
                      {pill.pulse && <span className="today-pill__dot" aria-hidden />}
                      {pill.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <p className="today-engines__total muted">{liveTotalLine(engines.live_total)}</p>
    </section>
  );
}
