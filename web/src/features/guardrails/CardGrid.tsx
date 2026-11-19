import type { GuardrailCardView } from '@contracts';
import { useState } from 'react';
import { Button, Tag, Toggle } from '../../ui';
import { footerParts } from './model';
import { RuleEditor } from './RuleEditor';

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

/** FD-27's cards, three columns on a wide screen: the rule, what it sends and who it hands off to. An admin rewords a rule. */
export function CardGrid({ cards, admin, busy, onSwitch, onSaveRule, onResetRule }: {
  cards: GuardrailCardView[];
  admin: boolean;
  /** the card whose switch is saving */
  busy: string | null;
  onSwitch: (id: string, on: boolean) => void;
  onSaveRule: (id: string, rule: string) => Promise<void>;
  onResetRule: (id: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <ul className="gr-grid" aria-label="Guardrails">
      {cards.map((c) => (
        <li key={c.id} className={`card gr-card ${c.on ? '' : 'gr-card--off'}`}>
          <div className="gr-card__top">
            <span className="gr-card__eyebrow">{c.title}</span>
            <State card={c} admin={admin} busy={busy === c.id} onSwitch={(on) => onSwitch(c.id, on)} />
          </div>
          {editing === c.id ? (
            <RuleEditor
              title={c.title}
              rule={c.rule}
              edited={c.edited}
              onSave={(rule) => onSaveRule(c.id, rule)}
              onReset={() => onResetRule(c.id)}
              onClose={() => setEditing(null)}
            />
          ) : (
            <>
              <h2 className="gr-card__rule">{c.rule}</h2>
              {(c.edited || admin) && (
                <div className="gr-card__edit">
                  {c.edited && <Tag tone="gold">Reworded</Tag>}
                  {admin && !c.rewordable && <Tag>Fixed wording</Tag>}
                  {admin && c.rewordable && (
                    <Button small variant="ghost" aria-label={`Edit the ${c.title} rule`} onClick={() => setEditing(c.id)}>
                      Edit
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
          {c.message !== null && <p className="gr-card__sends">Sends: “{c.message}”</p>}
          <Footer card={c} />
        </li>
      ))}
    </ul>
  );
}
