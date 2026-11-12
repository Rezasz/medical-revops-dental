import type { TodayResponse } from '@contracts';
import type { ReactNode } from 'react';
import { Link } from '../../app/router';
import { eyebrow, headlineParts } from './model';
import { useTween } from './useTween';

/** "Good morning, Benita — 3 items need you": the count in the accent colour, run up from 0 on load. */
function Headline({ text }: { text: string }) {
  const { lead, count, tail } = headlineParts(text);
  const shown = useTween(count ?? 0, 0);
  if (count === null) return <>{lead}</>;
  return (
    <>
      {lead}
      <span className="today-greeting__count" aria-label={String(count)}>
        {shown}
      </span>
      {tail}
    </>
  );
}

/** The header: the eyebrow, the headline and subline the server worded, and the buttons (`extra` is the admin's Pause). */
export function Greeting({ today, extra }: { today: TodayResponse; extra?: ReactNode }) {
  return (
    <header className="today-head">
      <div className="today-head__text">
        <p className="today-eyebrow">{eyebrow(today.now, today.office)}</p>
        <h1 className="today-greeting">
          <Headline text={today.greeting.headline} />
        </h1>
        <p className="today-summary">{today.greeting.subline}</p>
      </div>
      <div className="today-head__actions">
        <Link to="/playground" className="btn btn--secondary">
          Test the assistant
        </Link>
        {extra}
        <Link to="/inbox" className="btn">
          Open inbox
        </Link>
      </div>
    </header>
  );
}
