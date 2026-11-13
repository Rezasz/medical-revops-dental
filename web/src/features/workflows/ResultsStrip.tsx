import type { CadenceLive, ExitCondition } from '@contracts';
import { useState } from 'react';
import { serverNowMs } from '../../lib/clock';
import { DemoDataNote } from '../demo/DemoDataNote';
import { useDemoNotice } from '../demo/useDemoNotice';
import { resultsNoticeRange, resultsStrip } from './model';
import { CountText } from './useTween';

/** The last 30 days as Sent, Replied and the goal: big mono numbers, each with its conversion and a thin bar to scale. */
export function ResultsStrip({ live, goal }: { live: CadenceLive | null; goal: ExitCondition | null }) {
  // Before the first counts arrive the strip reads in dashes.
  const strip = resultsStrip(live, goal);
  // The window is the 30 days up to the page's opening: the note says whether any of them is generated
  const [opened] = useState(() => serverNowMs());
  const notice = useDemoNotice(resultsNoticeRange(opened));
  const cells = strip.cells;
  return (
    <section className="wf-strip" aria-label="Results, last 30 days">
      <div className="wf-strip__cells">
        {cells.map((c) => (
          <div key={c.label} className="wf-strip__cell">
            <span className="wf-strip__label">{c.label}</span>
            <span className="wf-strip__value">
              <CountText text={c.value} />
            </span>
            <span className="wf-strip__conv">{c.conversion === null ? ' ' : `${c.conversion} of the step before`}</span>
            <span className="wf-strip__bar" aria-hidden>
              <span className="wf-strip__fill" style={{ width: `${Math.round(c.bar * 100)}%` }} />
            </span>
          </div>
        ))}
      </div>
      <p className="wf-strip__by muted">{strip.by || ' '}</p>
      <DemoDataNote notice={notice} />
    </section>
  );
}
