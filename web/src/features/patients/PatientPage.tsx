import type { PatientRecord } from '@contracts';
import { Pencil } from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { formatPhone, initials, practiceToday, shortDate, shortTime } from '../../lib/format';
import { Button, Card, Notice, Spinner, Tag } from '../../ui';
import { EditPatient } from './EditPatient';
import { apiErrorText } from './model';
import { ageOn, insuranceLine, preferenceText } from './page-model';
import { Row } from './PatientPanel';
import { PATIENT_SECTIONS } from './sections';
import { PatientRecordContext, type SectionState } from './sections/Section';
import './patients.css';

type Load = SectionState<PatientRecord> | { state: 'gone' };

function Header({ record, onEdit, today }: { record: PatientRecord; onEdit: () => void; today: string }) {
  const { patient: p, sync } = record;
  return (
    <Card className="patient-head">
      <div className="panel">
        <div className="panel__head patient-head__who">
          <span className="patient-avatar patient-avatar--lg" aria-hidden>
            {initials(`${p.first_name} ${p.last_name}`)}
          </span>
          <div className="panel__who">
            <h2 dir="auto">
              {p.first_name} {p.last_name}
            </h2>
            <span className="muted small">Patient #{p.id}</span>
          </div>
        </div>
        {!sync.fresh && <Notice tone="warn">Dentrix didn&apos;t answer — showing the copy from {shortTime(sync.synced_at)}.</Notice>}
        <dl className="panel-list panel-list--contact">
          {/* A birth date always carries its year: the second argument is never in the same year. */}
          <Row label="Born">
            {shortDate(p.date_of_birth, '')} · {ageOn(p.date_of_birth, today)} years
          </Row>
          <Row label="Insurance">{insuranceLine(p.insurance)}</Row>
          <Row label="Phone">{formatPhone(p.phone) || '—'}</Row>
          <Row label="Email">{p.email ?? '—'}</Row>
          <Row label="Prefers">{preferenceText(p)}</Row>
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
        </div>
      </div>
    </Card>
  );
}

/**
 * The full patient page (spec §6.8). Opening it reads the record once, which refreshes the patient from Dentrix and is
 * audited by the server; every section then loads on its own, so one failing never blanks the others.
 */
export function PatientPage({ id }: { id: string }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [editing, setEditing] = useState(false);
  const attempt = useRef(0);
  const today = practiceToday();

  const fetchRecord = useCallback(
    (quiet: boolean) => {
      const mine = ++attempt.current;
      if (!quiet) setLoad({ state: 'loading' });
      api('GET /api/patients/:id', { params: { id } }).then(
        (data) => {
          if (mine === attempt.current) setLoad({ state: 'ready', data });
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

  const record = load.state === 'ready' ? load.data : null;
  // The sections that read the record (the balance) see "loading" or the error; a missing patient shows no sections.
  const shared = useMemo(() => ({ state: load.state === 'gone' ? ({ state: 'loading' } as const) : load, reload: () => fetchRecord(false) }), [load, fetchRecord]);

  return (
    <div className="patient-page">
      <div className="patient-page__head">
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
        {record && <Header record={record} today={today} onEdit={() => setEditing(true)} />}
      </div>
      {load.state !== 'gone' && (
        <PatientRecordContext.Provider value={shared}>
          <div className="patient-page__sections">
            {PATIENT_SECTIONS.map((s) => (
              <Fragment key={`${id}:${s.id}`}>{s.render(id)}</Fragment>
            ))}
          </div>
        </PatientRecordContext.Provider>
      )}
      {record && (
        <EditPatient
          open={editing}
          record={record}
          onClose={() => setEditing(false)}
          // A failed save can have written part of the edit: the copy on screen may be out of date.
          onStale={() => fetchRecord(true)}
          onSaved={(saved) => {
            setLoad({ state: 'ready', data: saved });
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}
