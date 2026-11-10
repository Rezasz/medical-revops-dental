import type { VisitItem } from '@contracts';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../../lib/api';
import { practiceToday } from '../../../lib/format';
import { Button, Notice } from '../../../ui';
import { apiErrorText } from '../model';
import { visitRow } from '../page-model';
import { SectionCard, useSection } from './Section';

const PAGE = 20;

const loadFirst = (id: string) => api('GET /api/patients/:id/visits', { params: { id }, query: { limit: PAGE } });

function VisitRow({ v, today, procedures }: { v: VisitItem; today: string; procedures: boolean }) {
  const row = visitRow(v, today);
  return (
    <li className="prow">
      <div className="prow__when">
        <strong>{row.date}</strong>
        <span className="muted small">{row.time}</span>
      </div>
      <div className="prow__what">
        <span>{row.type}</span>
        <span className="muted small" dir="auto">
          {row.provider}
        </span>
        {procedures && <span className="muted small prow__codes">{row.procedures}</span>}
      </div>
      <span className={`tone tone--${row.status.tone} prow__end`}>{row.status.text}</span>
    </li>
  );
}

/** Upcoming appointments and the visit history: one request, two cards; "Show older" pages back through the history. */
export function Visits({ patientId }: { patientId: string }) {
  const { state, reload } = useSection(patientId, loadFirst);
  const [older, setOlder] = useState<{ rows: VisitItem[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const today = practiceToday();

  const next = older ? older.next : state.state === 'ready' ? state.data.next_before : null;
  const showOlder = async () => {
    if (!next) return;
    setBusy(true);
    setMoreError(null);
    try {
      const page = await api('GET /api/patients/:id/visits', { params: { id: patientId }, query: { before: next, limit: PAGE } });
      if (alive.current) setOlder((prev) => ({ rows: [...(prev?.rows ?? []), ...page.visits], next: page.next_before }));
    } catch (err) {
      if (alive.current) setMoreError(apiErrorText(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <>
      <SectionCard title="Upcoming" state={state} reload={reload} isEmpty={(d) => d.upcoming.length === 0} empty="Nothing booked.">
        {(d) => (
          <ul className="prows">
            {d.upcoming.map((v) => (
              <VisitRow key={v.id} v={v} today={today} procedures={false} />
            ))}
          </ul>
        )}
      </SectionCard>
      <SectionCard title="Visit history" state={state} reload={reload} isEmpty={(d) => d.visits.length === 0} empty="No visits on record.">
        {(d) => (
          <>
            <ul className="prows">
              {[...d.visits, ...(older?.rows ?? [])].map((v) => (
                <VisitRow key={v.id} v={v} today={today} procedures />
              ))}
            </ul>
            {moreError && (
              <Notice tone="error">
                <span>{moreError}</span>
              </Notice>
            )}
            {next && (
              <div className="psection__more">
                <Button variant="secondary" busy={busy} onClick={() => void showOlder()}>
                  Show older
                </Button>
              </div>
            )}
          </>
        )}
      </SectionCard>
    </>
  );
}
