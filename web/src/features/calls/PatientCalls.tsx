import { PhoneCall } from 'lucide-react';
import { useState } from 'react';
import { Link } from '../../app/router';
import { clockTime, practiceToday, shortDate } from '../../lib/format';
import { Button, Tag } from '../../ui';
import { SectionCard, useSection } from '../patients/sections/Section';
import { callsClient } from './api';
import { BookedToast, CallBackDialog } from './CallBackDialog';
import './calls.css';
import { outcomeLabel, outcomeTone, rowMeta } from './model';

/** At most this many rows; the rest are on the Calls page. */
const SHOWN = 10;

// A module-level loader: the section reads once when it opens. It never polls and never reads again on focus, because
// each read writes one `patient.view` (plan FD-65, brief decision 2).
const loadCalls = (id: string) => callsClient.list({ patient_id: id }).then((r) => r.calls);

const TAG_TONE = { success: 'green', accent: 'navy', warn: 'gold', danger: 'red', muted: 'muted' } as const;

/** The patient's calls as compact rows linking to `/calls?id=<id>`, newest first, with "See all on Calls". */
export function PatientCalls({ patientId }: { patientId: string }) {
  const { state, reload } = useSection(patientId, loadCalls);
  const today = practiceToday();
  return (
    <SectionCard
      title="Calls"
      state={state}
      reload={reload}
      isEmpty={(d) => d.length === 0}
      empty="No calls yet."
      action={
        state.state === 'ready' && state.data.length > 0 ? (
          <Link to="/calls" className="small">
            See all on Calls
          </Link>
        ) : undefined
      }
    >
      {(calls) => (
        <ul className="prows">
          {calls.slice(0, SHOWN).map((c) => {
            const m = rowMeta(c);
            return (
              <li key={c.id} className="prow prow--two calls-prow">
                <Link to={`/calls?id=${c.id}`} className="calls-prow__link">
                  <strong>
                    {shortDate(practiceDay(c.started_at), today)} · {clockTime(c.started_at).toLowerCase()}
                  </strong>
                  <span className="muted small">
                    {c.direction === 'inbound' ? 'In' : 'Out'} · {m.handler}
                    {m.duration ? ` · ${m.duration}` : ''}
                  </span>
                </Link>
                <Tag tone={TAG_TONE[outcomeTone(c.outcome)]}>{outcomeLabel(c.outcome)}</Tag>
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}

const practiceDay = (iso: string): string => practiceToday(new Date(iso));

/** The patient panel's **Call back**: the dialog for this patient, a toast when it is booked. Off with no number on file. */
export function PatientCallBack({ patient }: { patient: { id: string; phone: string | null } }) {
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  return (
    <>
      <Button small variant="secondary" disabled={patient.phone === null} title={patient.phone === null ? 'No phone number on file' : undefined} onClick={() => setOpen(true)}>
        <PhoneCall size={14} aria-hidden /> Call back
      </Button>
      {open && <CallBackDialog target={{ patient_id: patient.id }} onClose={() => setOpen(false)} onBooked={setToast} />}
      {toast && <BookedToast onClose={() => setToast(null)}>{toast}</BookedToast>}
    </>
  );
}
