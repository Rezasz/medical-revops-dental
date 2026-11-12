// What the treatment list, AR aging and weekly summary views share (FD-52): the header, the notice for a source that could
// not be read, a change arrow in its colour, and a patient's name as a link to the patient's page.

import type { DailyReport } from '@contracts';
import type { ReactNode } from 'react';
import { Link } from '../../app/router';
import { failedSources, preparedWords, type Change } from './kinds-model';
import './daily-reports.css';
import './kinds.css';

export function KindHeader({ report, extra }: { report: DailyReport; extra?: string }) {
  return (
    <header className="rep-head">
      <h3 className="rep-title" dir="auto">{report.name}</h3>
      <span className="rep-tag">READ-ONLY</span>
      <p className="rep-sub">{extra ? `${extra} · ${preparedWords(report)}` : preparedWords(report)}</p>
    </header>
  );
}

/** A source that failed is said, never shown as zero. */
export function FailedSources({ sources }: { sources: DailyReport['sources'] }) {
  const failed = failedSources(sources);
  return failed.length > 0 ? <p className="rep-failed" role="status">Couldn&apos;t be read: {failed.join(', ')}</p> : null;
}

/** "▲ $1.2k" in the colour of its tone; a dash is muted. */
export function Delta({ change, label }: { change: Change; label?: string }) {
  return (
    <span className={`kv-tone kv-tone--${change.tone}`} title={label}>
      {change.text}
    </span>
  );
}

/** A patient's name, or "a patient", as a link to the patient's page. */
export function Patient({ id, name }: { id: string; name: string }) {
  return <Link to={`/patients/${encodeURIComponent(id)}`} className="rep-link" dir="auto">{name}</Link>;
}

export function Chip({ tone, children }: { tone: 'A' | 'B' | 'C' | 'info'; children: ReactNode }) {
  return <span className={`kv-chip kv-chip--${tone}`}>{children}</span>;
}
