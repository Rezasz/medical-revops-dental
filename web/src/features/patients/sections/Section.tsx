import type { PatientRecord } from '@contracts';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Card, Empty, Notice, Spinner } from '../../../ui';
import { apiErrorText } from '../model';

// What every patient-page section shares: a load of its own, and a Card that shows it loading, empty, failed (with
// Retry) or ready. One section failing therefore never blanks the page.

export type SectionState<T> = { state: 'loading' } | { state: 'error'; text: string } | { state: 'ready'; data: T };

/** The page's own copy of the patient (GET /api/patients/:id, read once when the page opens), for sections that need it. */
export const PatientRecordContext = createContext<{ state: SectionState<PatientRecord>; reload: () => void } | null>(null);

export function usePatientRecord(): { state: SectionState<PatientRecord>; reload: () => void } {
  const ctx = useContext(PatientRecordContext);
  if (!ctx) throw new Error('usePatientRecord needs the patient page around it');
  return ctx;
}

/**
 * Loads one section's data. `load` must be a stable function (declared at module level): a new one starts a new load.
 * An answer to an older load, or to a patient the page has moved on from, is dropped.
 */
export function useSection<T>(patientId: string, load: (id: string) => Promise<T>): { state: SectionState<T>; reload: () => void } {
  const [state, setState] = useState<SectionState<T>>({ state: 'loading' });
  const attempt = useRef(0);

  const reload = useCallback(() => {
    const mine = ++attempt.current;
    setState({ state: 'loading' });
    load(patientId).then(
      (data) => {
        if (mine === attempt.current) setState({ state: 'ready', data });
      },
      (err: unknown) => {
        if (mine === attempt.current) setState({ state: 'error', text: apiErrorText(err) });
      },
    );
  }, [patientId, load]);

  useEffect(() => {
    reload();
    return () => {
      attempt.current++;
    };
  }, [reload]);

  return { state, reload };
}

/** A section's Card. `isEmpty` decides when `empty` shows in place of the body. */
export function SectionCard<T>({ title, action, state, reload, isEmpty, empty, children }: {
  title: string;
  action?: ReactNode;
  state: SectionState<T>;
  reload: () => void;
  isEmpty: (data: T) => boolean;
  empty: string;
  children: (data: T) => ReactNode;
}) {
  return (
    <Card title={title} action={action} className="psection">
      {state.state === 'loading' && <Spinner />}
      {state.state === 'error' && (
        <Notice tone="error">
          <span>{state.text}</span>{' '}
          <Button small variant="secondary" onClick={reload}>
            Retry
          </Button>
        </Notice>
      )}
      {state.state === 'ready' && (isEmpty(state.data) ? <Empty>{empty}</Empty> : children(state.data))}
    </Card>
  );
}
