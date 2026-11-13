import type { SubmissionView } from '@contracts';
import { Link } from '../../../app/router';
import { serverNow } from '../../../lib/clock';
import { Avatar, Tag } from '../../../ui';
import { submissionRow, WORDS } from './model';

/**
 * Latest submissions (PM consult 49, ruling 5): the initial, the name ("Maria G."), the form, the time ago on the
 * server's clock, and a status chip that opens the conversation when there is one.
 */
export function Submissions({ submissions }: { submissions: SubmissionView[] }) {
  const now = serverNow();
  const rows = submissions.map((s) => submissionRow(s, now));
  return (
    <div className="booking-section">
      <h3 className="booking-section__title">{WORDS.submissionsTitle}</h3>
      {rows.length === 0 ? (
        <p className="booking-row__meta">No submissions yet.</p>
      ) : (
        <ul className="booking-rows">
          {rows.map((r) => {
            const chip = <Tag tone={r.chip.tone}>{r.chip.text}</Tag>;
            return (
              <li key={r.id} className="booking-row booking-sub">
                <Avatar name={r.initial} size={32} />
                <span className="booking-row__text">
                  <span className="booking-row__name">{r.name}</span>
                  <span className="booking-row__meta">
                    {r.form} · {r.ago}
                  </span>
                </span>
                {r.chip.href !== null ? (
                  <Link to={r.chip.href} className="booking-sub__chip" title="Open the conversation">
                    {chip}
                  </Link>
                ) : (
                  chip
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
