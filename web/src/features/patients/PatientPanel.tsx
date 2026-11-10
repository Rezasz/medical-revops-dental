import type { PatientRecord } from '@contracts';
import { Pencil, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from '../../app/router';
import { ApiError, api } from '../../lib/api';
import { formatPhone, initials, practiceToday, shortDate, shortTime } from '../../lib/format';
import { DESK_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Notice, Sheet, Spinner, Tag } from '../../ui';
import { EditPatient } from './EditPatient';
import { LABEL_TEXT, PLAN_TYPE_LABELS, TAG_TONES, apiErrorText, balanceText, labelTone, nextVisitText, openTreatmentText, recallStatus, visibleLabels } from './model';

type Load = { state: 'loading' } | { state: 'gone' } | { state: 'error'; text: string } | { state: 'ready'; record: PatientRecord };

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="panel-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Body({ record, actions, onEdit, today }: { record: PatientRecord; actions?: (record: PatientRecord) => ReactNode; onEdit: () => void; today: string }) {
  const { patient: p, practice, sync } = record;
  const recall = recallStatus({ labels: practice.labels, recall: practice.recall }, today);
  const plan = p.insurance ? `${p.insurance.carrier} ${PLAN_TYPE_LABELS[p.insurance.plan_type]}` : null;
  const labels = visibleLabels(practice.labels);
  return (
    <div className="panel">
      <div className="panel__head">
        <span className="patient-avatar patient-avatar--lg" aria-hidden>
          {initials(`${p.first_name} ${p.last_name}`)}
        </span>
        <div className="panel__who">
          <h3 dir="auto">
            {p.first_name} {p.last_name}
          </h3>
          <span className="muted small">
            Patient #{p.id}
            {plan ? ` · ${plan}` : ''}
          </span>
        </div>
      </div>
      {!sync.fresh && <Notice tone="warn">Dentrix didn&apos;t answer — showing the copy from {shortTime(sync.synced_at)}.</Notice>}
      <dl className="panel-list panel-list--contact">
        <Row label="Phone">{formatPhone(p.phone) || '—'}</Row>
        <Row label="Email">{p.email ?? '—'}</Row>
        {/* A birth date always carries its year: the second argument is never in the same year. */}
        <Row label="Born">{shortDate(p.date_of_birth, '')}</Row>
        <Row label="Last contact">{practice.last_contact_at ? shortTime(practice.last_contact_at) : 'None yet'}</Row>
      </dl>
      {p.medical_alert && (
        <div className="tags">
          <Tag tone="red">Medical alert</Tag>
        </div>
      )}
      <div className="btn-row panel__actions">
        <Button small variant="secondary" onClick={onEdit}>
          <Pencil size={14} aria-hidden /> Edit
        </Button>
        <Link to={`/patients/${encodeURIComponent(p.id)}`} className="btn btn--secondary btn--small">
          Open full record
        </Link>
        {actions?.(record)}
      </div>
      <h4 className="section-label panel__label">Practice record</h4>
      <dl className="panel-list">
        <Row label="Next visit">{nextVisitText(practice.next_visit, today)}</Row>
        <Row label="Recall">
          <span className={`tone tone--${recall.tone}`}>{recall.text}</span>
        </Row>
        <Row label="Insurance">{plan ?? 'Self-pay'}</Row>
        <Row label="Labels">
          {labels.length === 0 ? (
            'None'
          ) : (
            <span className="tags panel__tags">
              {labels.map((l) => (
                <Tag key={l} tone={TAG_TONES[labelTone(l)]}>
                  {LABEL_TEXT[l]}
                </Tag>
              ))}
            </span>
          )}
        </Row>
        <Row label="Open treatment">{openTreatmentText(practice.open_treatment)}</Row>
        <Row label="Balance">{balanceText(practice.balance)}</Row>
      </dl>
    </div>
  );
}

/**
 * One patient's record, read from the mirror (opening it is audited by the server, so it loads once per patient, not
 * on every render). A right-hand column from 1100px, a sheet below. `actions` is where Message, Call and the like go.
 * `onChanged` fires after an edit, so the list can reload. `frame: 'none'` gives the record alone, for a caller that
 * frames it itself (the inbox's record panel).
 */
export function PatientPanel({ id, onClose, actions, onChanged, notice, frame = 'auto' }: {
  id: string;
  onClose?: () => void;
  actions?: (record: PatientRecord) => ReactNode;
  onChanged?: () => void;
  /** a message for the top of the record, announced while a sheet covers the rest of the screen */
  notice?: string | null;
  /** 'auto': a column from 1100px and a sheet below it; 'none': no frame */
  frame?: 'auto' | 'none';
}) {
  const wide = useMediaQuery(DESK_SPLIT_QUERY);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [editing, setEditing] = useState(false);
  const attempt = useRef(0);
  const today = practiceToday();

  const fetchRecord = useCallback(
    (quiet: boolean) => {
      const mine = ++attempt.current;
      if (!quiet) setLoad({ state: 'loading' });
      api('GET /api/patients/:id', { params: { id } }).then(
        (record) => {
          if (mine === attempt.current) setLoad({ state: 'ready', record });
        },
        (err: unknown) => {
          if (mine !== attempt.current || quiet) return;
          setLoad(err instanceof ApiError && err.status === 404 ? { state: 'gone' } : { state: 'error', text: apiErrorText(err) });
        },
      );
    },
    [id],
  );

  useEffect(() => {
    fetchRecord(false);
    return () => {
      attempt.current++;
    };
  }, [fetchRecord]);

  const record = load.state === 'ready' ? load.record : null;
  const body = (
    <>
      {notice && (
        <div role="status">
          <Notice tone="ok">{notice}</Notice>
        </div>
      )}
      {load.state === 'loading' && <Spinner />}
      {load.state === 'gone' && <Notice tone="warn">This patient is no longer in Dentrix.</Notice>}
      {load.state === 'error' && (
        <Notice tone="error">
          <span>{load.text}</span>{' '}
          <Button small variant="secondary" onClick={() => fetchRecord(false)}>
            Retry
          </Button>
        </Notice>
      )}
      {record && <Body record={record} actions={actions} today={today} onEdit={() => setEditing(true)} />}
      {record && (
        <EditPatient
          open={editing}
          record={record}
          onClose={() => setEditing(false)}
          onStale={() => {
            // A failed save can have written part of the edit: the record and the list row may both be out of date.
            fetchRecord(true);
            onChanged?.();
          }}
          onSaved={(saved) => {
            setLoad({ state: 'ready', record: saved });
            setEditing(false);
            onChanged?.();
          }}
        />
      )}
    </>
  );

  if (frame === 'none') return body;
  if (!wide) {
    const name = record ? `${record.patient.first_name} ${record.patient.last_name}` : 'Patient';
    return (
      <Sheet open title={name} onClose={onClose ?? (() => {})}>
        {body}
      </Sheet>
    );
  }
  return (
    <aside className="patient-panel" aria-label="Patient record">
      {onClose && (
        <button type="button" className="icon-btn patient-panel__close" aria-label="Close patient record" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      )}
      {body}
    </aside>
  );
}
