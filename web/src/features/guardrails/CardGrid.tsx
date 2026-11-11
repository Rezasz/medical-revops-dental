import type { GuardrailCardView } from '@contracts';
import { Toggle } from '../../ui';
import { footerParts } from './model';

function Footer({ card }: { card: GuardrailCardView }) {
  const p = footerParts(card);
  return (
    <p className={`gr-card__footer ${p.missing ? 'gr-card__footer--missing' : ''}`}>
      {p.before}
      {p.team !== null && <strong>{p.team}</strong>}
      {p.after}
    </p>
  );
}

function State({ card, admin, busy, onSwitch }: { card: GuardrailCardView; admin: boolean; busy: boolean; onSwitch: (on: boolean) => void }) {
  if (card.always_on) return <span className="gr-card__state">Always on</span>;
  if (!admin) return <span className="gr-card__state">{card.on ? 'On' : 'Off'}</span>;
  return <Toggle checked={card.on} disabled={busy} onChange={onSwitch} label={<span className="sr-only">{`${card.title} ${card.on ? 'on' : 'off'}`}</span>} />;
}

/** FD-27's cards, three columns on a wide screen: the rule, what it sends and who it hands off to. */
export function CardGrid({ cards, admin, busy, onSwitch }: {
  cards: GuardrailCardView[];
  admin: boolean;
  /** the card whose switch is saving */
  busy: string | null;
  onSwitch: (id: string, on: boolean) => void;
}) {
  return (
    <ul className="gr-grid" aria-label="Guardrails">
      {cards.map((c) => (
        <li key={c.id} className={`card gr-card ${c.on ? '' : 'gr-card--off'}`}>
          <div className="gr-card__top">
            <span className="gr-card__eyebrow">{c.title}</span>
            <State card={c} admin={admin} busy={busy === c.id} onSwitch={(on) => onSwitch(c.id, on)} />
          </div>
          <h2 className="gr-card__rule">{c.rule}</h2>
          {c.message !== null && <p className="gr-card__sends">Sends: “{c.message}”</p>}
          <Footer card={c} />
        </li>
      ))}
    </ul>
  );
}
