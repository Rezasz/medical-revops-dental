import type { TreatmentFunnel, TreatmentOpenItem, WorkflowDetail } from '@contracts';
import { useReducer, useState } from 'react';
import { Link } from '../../../app/router';
import { api, errorMessage } from '../../../lib/api';
import { serverNow } from '../../../lib/clock';
import { usePolling } from '../../../lib/usePolling';
import { Button, Empty, Field, Notice, Segmented, Select, Spinner, Tag, useAction } from '../../../ui';
import {
  acceptanceLine,
  attemptSave,
  DAYS_OPTIONS,
  funnelBars,
  NEW_ROW,
  PRIORITY_OPTIONS,
  reasonChips,
  REASON_OPTIONS,
  rowReducer,
  rowView,
  waitingRows,
  type DaysFilter,
  type PriorityFilter,
  type RowState,
  type SaveBody,
} from './model';
import './treatment.css';

const PRIORITY_TONE = { A: 'red', B: 'orange', C: 'muted' } as const;
/** The panel refreshes this often while the tab is visible; saving refreshes at once. */
const REFRESH_MS = 30_000;
const CHOOSE = '' as const;

/** The funnel as six horizontal bars, with the conversion of each step down between them. */
export function FunnelBars({ funnel }: { funnel: TreatmentFunnel }) {
  return (
    <>
      <ol className="tp-bars" aria-label="Acceptance funnel">
        {funnelBars(funnel).map((b) => (
          <li key={b.key} className={`tp-bar ${b.accent ? 'tp-bar--accent' : ''}`}>
            {b.conversion === null ? null : <p className="tp-bar__conv">{b.conversion}</p>}
            <div className="tp-bar__head">
              <span className="tp-bar__label">{b.label}</span>
              <span className="tp-bar__value">{b.value}</span>
            </div>
            <div className="tp-bar__track" aria-hidden>
              <span className="tp-bar__fill" style={{ width: `${Math.round(b.share * 100)}%` }} />
            </div>
          </li>
        ))}
      </ol>
      <p className="tp-accept">{acceptanceLine(funnel)}</p>
    </>
  );
}

/** The reasons given, as chips with their counts. */
export function ReasonChips({ funnel }: { funnel: TreatmentFunnel }) {
  const chips = reasonChips(funnel);
  if (chips.length === 0) return <p className="muted">No reasons recorded in this window.</p>;
  return (
    <ul className="tp-chips" aria-label="Reasons">
      {chips.map((c) => (
        <li key={c.key} className="tp-chip">
          {c.text}
        </li>
      ))}
    </ul>
  );
}

/**
 * One patient waiting on a reason: name (a link), priority, the run's step, a reason to pick, a date for family and wait.
 * The row's state is model.ts's reducer; `initial` is for a test to render a row part way through.
 */
export function WaitingRow({ item, now, onSave, busy, error, initial = NEW_ROW }: { item: TreatmentOpenItem; now: Date; onSave: (body: SaveBody) => void; busy: boolean; error: string | null; initial?: RowState }) {
  const [row, dispatch] = useReducer(rowReducer, initial);
  const view = rowView(row, now);
  const submit = (): void => {
    const attempt = attemptSave(row, item, now);
    dispatch({ type: 'problem', problem: attempt.problem });
    if (attempt.body) onSave(attempt.body);
  };
  return (
    <li className="tp-row">
      <Link to={`/patients/${encodeURIComponent(item.patient_id)}`} className="tp-row__name">
        {item.name ?? item.patient_id}
      </Link>
      <Tag tone={PRIORITY_TONE[item.priority]}>{item.priority}</Tag>
      <span className="tp-row__step">{item.step_label ?? 'No step due'}</span>
      <div className="tp-row__pick">
        <Select
          label="Reason"
          value={row.reason}
          onChange={(reason) => dispatch({ type: 'reason', reason })}
          options={[{ value: CHOOSE, label: 'Choose a reason' }, ...REASON_OPTIONS]}
        />
        {view.showDate ? (
          <Field label="Follow up on" type="date" value={row.date} onChange={(date) => dispatch({ type: 'date', date })} hint={view.hint} error={view.problem} />
        ) : null}
      </div>
      <div className="tp-row__save">
        <Button small busy={busy} disabled={!view.canSave} onClick={submit}>
          Save
        </Button>
      </div>
      {error ? (
        <p className="tp-row__error" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/** Acceptance, under the Treatment follow-up diagram: the funnel, the reasons, and who is waiting on a reason. */
export function TreatmentPanel(_props: { workflow: WorkflowDetail }) {
  const [days, setDays] = useState<DaysFilter>('90');
  const [priority, setPriority] = useState<PriorityFilter>('all');
  const funnel = usePolling(() => api('GET /api/treatment/funnel', { query: { days, ...(priority === 'all' ? {} : { priority }) } }), [days, priority], REFRESH_MS);
  const open = usePolling(() => api('GET /api/treatment/open'), [], REFRESH_MS);
  const [saving, setSaving] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ plan: string; message: string } | null>(null);
  const save = useAction(async (body: SaveBody) => {
    setSaving(body.plan_id);
    setFailed(null);
    try {
      await api('POST /api/treatment/reasons', { body });
      await Promise.all([open.refresh(), funnel.refresh()]);
    } catch (err) {
      setFailed({ plan: body.plan_id, message: errorMessage(err) });
    } finally {
      setSaving(null);
    }
  });
  const now = serverNow();
  const waiting = waitingRows(open.data?.items ?? []);

  return (
    <div className="tp">
      <div className="tp__filters">
        <Segmented<PriorityFilter> label="Priority" value={priority} onChange={setPriority} options={PRIORITY_OPTIONS} />
        <Segmented<DaysFilter> label="Presented within" value={days} onChange={setDays} options={DAYS_OPTIONS} />
      </div>
      {funnel.error ? <Notice tone="error">{funnel.error}</Notice> : null}
      {funnel.data ? (
        <>
          <FunnelBars funnel={funnel.data.funnel} />
          <ReasonChips funnel={funnel.data.funnel} />
        </>
      ) : funnel.error ? null : (
        <Spinner />
      )}
      <section>
        <h4 className="tp__sub">Waiting on a reason</h4>
        {open.error ? <Notice tone="error">{open.error}</Notice> : null}
        {open.data === null ? (
          open.error ? null : <Spinner />
        ) : waiting.length === 0 ? (
          <Empty>Nobody is waiting on a reason.</Empty>
        ) : (
          <ul className="tp-rows">
            {waiting.map((item) => (
              <WaitingRow key={item.plan_id} item={item} now={now} onSave={(body) => void save.run(body)} busy={saving === item.plan_id} error={failed?.plan === item.plan_id ? failed.message : null} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
