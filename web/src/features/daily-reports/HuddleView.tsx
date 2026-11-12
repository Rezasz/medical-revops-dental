import type { DailyReport, HuddleBody } from '@contracts';
import { Link } from '../../app/router';
import { fillRows, huddleLines, huddleTiles, preparedLine, type Line, type LineRow } from './model';
import './daily-reports.css';

/** A name that is a patient is a link to the patient's page. */
function Who({ text, patientId }: { text: string; patientId: string | null }) {
  return patientId ? <Link to={`/patients/${encodeURIComponent(patientId)}`} className="rep-link" dir="auto">{text}</Link> : <span dir="auto">{text}</span>;
}

function Row({ row }: { row: LineRow }) {
  return (
    <li className="rep-row">
      {row.time && <span className="rep-row__time">{row.time}</span>}
      <Who text={row.text} patientId={row.patient_id} />
    </li>
  );
}

/** Three numbers; a source that failed reads its words in place of the number. */
export function HuddleTiles({ body, sources }: { body: HuddleBody; sources: DailyReport['sources'] }) {
  return (
    <div className="rep-tiles">
      {huddleTiles(body, sources).map((t) => (
        <div key={t.id} className={`rep-tile${t.failed ? ' rep-tile--failed' : ''}`}>
          <span className="rep-tile__value">{t.failed ? '—' : t.value}</span>
          <span className="rep-tile__label">{t.label}</span>
        </div>
      ))}
    </div>
  );
}

/** "FILL THE OPEN TIME": the longest gaps, who to call first for each, and the emergency block's state. */
export function FillTheOpenTime({ body, sources }: { body: HuddleBody; sources: DailyReport['sources'] }) {
  const book = sources.find((s) => s.id === 'book');
  const rows = fillRows(body);
  return (
    <section className="rep-fill" aria-label="Fill the open time">
      <h4 className="rep-eyebrow">Fill the open time</h4>
      {book?.ok === false ? (
        <p className="rep-failed">Dentrix didn&apos;t answer</p>
      ) : rows.length === 0 ? (
        <p className="rep-none">None</p>
      ) : (
        <ul className="rep-list">
          {rows.map((r, i) => (
            <li key={i} className="rep-fill__row">
              <span className="rep-row__time">{r.time}</span>
              <span className="rep-fill__what">
                <span dir="auto">{r.who}</span>
                {r.call && <Who text={r.call} patientId={r.patient_id} />}
                {r.note && <span className="rep-fill__note">{r.note}</span>}
              </span>
              <span className="rep-fill__minutes">{r.minutes}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** All fifteen lines as label-value rows: a list as rows with their times, a count as its number, a failed source as its words. */
export function HuddleLines({ lines }: { lines: Line[] }) {
  return (
    <dl className="rep-lines">
      {lines.map((l) => (
        <div key={l.id} className={`rep-line${l.failed ? ' rep-line--failed' : ''}`}>
          <dt>{l.label}</dt>
          <dd>
            {l.failed ? (
              <span className="rep-failed">{l.failed}</span>
            ) : l.rows.length > 0 ? (
              <>
                <ul className="rep-list">{l.rows.map((r, i) => <Row key={i} row={r} />)}</ul>
                {l.more > 0 && <span className="rep-more">and {l.more} more</span>}
              </>
            ) : (
              <span>{l.text}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export const HUDDLE_FOOTER = (team: string): string => `No patient is contacted from the huddle. ${team} decides who to call.`;

/** The full morning huddle of one day (the workflow page's day picker draws this). */
export function HuddleView({ report }: { report: DailyReport }) {
  const body = report.body as HuddleBody;
  return (
    <article className="rep-view" aria-label={`${report.name}, ${report.day}`}>
      <header className="rep-head">
        <h3 className="rep-title" dir="auto">{report.name}</h3>
        <span className="rep-tag">READ-ONLY</span>
        <p className="rep-sub">{preparedLine(report)}</p>
      </header>
      <HuddleTiles body={body} sources={report.sources} />
      <FillTheOpenTime body={body} sources={report.sources} />
      <HuddleLines lines={huddleLines(body, report.sources)} />
      <p className="rep-footer">{HUDDLE_FOOTER(report.team?.name ?? 'The front office')}</p>
    </article>
  );
}
