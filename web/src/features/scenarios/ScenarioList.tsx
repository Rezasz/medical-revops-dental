import type { ScenarioListItem } from '@contracts';
import { Plus } from 'lucide-react';
import { Link } from '../../app/router';
import { Button, Toggle } from '../../ui';
import { listLine } from './model';

export const scenarioPath = (key: string): string => `/assistant/scenarios/${encodeURIComponent(key)}`;

/**
 * The scenarios as cards: title, when it applies, its actions and runs this week, and its switch (an admin's; staff
 * read On or Off). A card opens the scenario beside the list, or alone on a phone.
 */
export function ScenarioList({
  scenarios,
  selectedKey,
  admin,
  busyKey,
  onToggle,
  onAdd,
}: {
  scenarios: ScenarioListItem[];
  selectedKey: string | null;
  admin: boolean;
  busyKey: string | null;
  onToggle: (s: ScenarioListItem, enabled: boolean) => void;
  /** set only where adding is possible: an admin on a screen wide enough to edit */
  onAdd?: () => void;
}) {
  const on = scenarios.filter((s) => s.enabled).length;
  return (
    <section className="sc-list" aria-label="Scenarios">
      <div className="sc-list__head">
        <p className="sc-list__count">
          {on} of {scenarios.length} scenarios on
        </p>
        {onAdd && (
          <Button onClick={onAdd}>
            <Plus size={15} aria-hidden />
            Add scenario
          </Button>
        )}
      </div>
      <ul className="sc-cards">
        {scenarios.map((s) => (
          <li key={s.key} className={`sc-card${s.key === selectedKey ? ' sc-card--selected' : ''}${s.enabled ? '' : ' sc-card--off'}`}>
            <Link to={scenarioPath(s.key)} className="sc-card__main" aria-current={s.key === selectedKey ? 'true' : undefined}>
              <span className="sc-card__title" dir="auto">
                {s.title}
              </span>
              <span className="sc-card__when" dir="auto">
                {s.when_applies}
              </span>
              <span className="sc-card__line">{listLine(s)}</span>
            </Link>
            <span className="sc-card__switch">
              {admin ? (
                <Toggle checked={s.enabled} disabled={busyKey === s.key} onChange={(v) => onToggle(s, v)} label={<span className="sr-only">{`${s.title} is ${s.enabled ? 'on' : 'off'}`}</span>} />
              ) : (
                <span className={`sc-card__state${s.enabled ? ' sc-card__state--on' : ''}`}>{s.enabled ? 'On' : 'Off'}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
