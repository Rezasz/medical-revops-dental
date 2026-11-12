import type { DailyReport, HuddleBody } from '@contracts';
import { useState } from 'react';
import { FillTheOpenTime, HUDDLE_FOOTER, HuddleLines, HuddleTiles } from './HuddleView';
import { huddleLines, preparedLine } from './model';
import './daily-reports.css';

/**
 * The compact morning huddle (the design's right column on Today; FD-58 places it). Three tiles, the fill-the-open-time
 * rows, and "All 15 lines" to open the rest. Before it is prepared it says when it will be. `at` is the schedule's time.
 */
export function HuddleCard({ report, at = '07:00' }: { report: DailyReport | null; at?: string }) {
  const [open, setOpen] = useState(false);
  if (!report) {
    return (
      <section className="rep-card" aria-label="Morning huddle">
        <header className="rep-head">
          <h3 className="rep-title">Morning huddle</h3>
          <span className="rep-tag">READ-ONLY</span>
        </header>
        <p className="rep-none">The huddle is prepared at {at} on open days.</p>
      </section>
    );
  }
  const body = report.body as HuddleBody;
  const lines = huddleLines(body, report.sources);
  return (
    <section className="rep-card" aria-label={report.name}>
      <header className="rep-head">
        <h3 className="rep-title" dir="auto">{report.name}</h3>
        <span className="rep-tag">READ-ONLY</span>
        <p className="rep-sub">{preparedLine(report)}</p>
      </header>
      <HuddleTiles body={body} sources={report.sources} />
      <FillTheOpenTime body={body} sources={report.sources} />
      <button type="button" className="rep-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? `Hide the ${lines.length} lines` : `All ${lines.length} lines`}
      </button>
      {open && <HuddleLines lines={lines} />}
      <p className="rep-footer">{HUDDLE_FOOTER(report.team?.name ?? 'The front office')}</p>
    </section>
  );
}
