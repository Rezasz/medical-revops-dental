import type { ReferralView } from '@contracts';
import { useState } from 'react';
import { Link } from '../../app/router';
import { serverNow } from '../../lib/clock';
import { api } from '../../lib/api';
import { practiceToday } from '../../lib/format';
import { Button, Tag } from '../../ui';
import { SectionCard, useSection } from '../patients/sections/Section';
import { ReferDialog } from './ReferDialog';
import { referralRow } from './model';

const loadReferrals = (patientId: string) => api('GET /api/referrals', { query: { patient_id: patientId } }).then((r) => r.referrals);

function Row({ r, today, now }: { r: ReferralView; today: string; now: Date }) {
  const row = referralRow(r, today, now);
  const body = (
    <>
      <strong>
        {row.title}
        {row.urgent && ' · urgent'}
      </strong>
      <span className="muted small" dir="auto">
        {row.line}
      </span>
    </>
  );
  return (
    <li className="prow prow--two">
      {row.href ? (
        <Link to={row.href} className="prow__what">
          {body}
        </Link>
      ) : (
        <div className="prow__what">{body}</div>
      )}
      <Tag tone={row.chip.tone}>{row.chip.text}</Tag>
    </li>
  );
}

/** A patient's referrals, newest first, and the button that starts one. Each row opens its item in the inbox. */
export function ReferralsSection({ patientId }: { patientId: string }) {
  const { state, reload } = useSection(patientId, loadReferrals);
  const [open, setOpen] = useState(false);
  const now = serverNow();
  const today = practiceToday(now);
  return (
    <>
      <SectionCard
        title="Referrals"
        action={
          <Button small variant="secondary" onClick={() => setOpen(true)}>
            Refer
          </Button>
        }
        state={state}
        reload={reload}
        isEmpty={(d) => d.length === 0}
        empty="No referrals."
      >
        {(items) => (
          <ul className="prows">
            {items.map((r) => (
              <Row key={r.ref} r={r} today={today} now={now} />
            ))}
          </ul>
        )}
      </SectionCard>
      <ReferDialog patientId={patientId} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
