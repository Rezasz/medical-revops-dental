import type { PatientRecord } from '@contracts';
import { money } from '../../../lib/format';
import { balanceBars } from '../page-model';
import { SectionCard, usePatientRecord, type SectionState } from './Section';

type Balance = PatientRecord['practice']['balance'];

/** Aging in four buckets: a bar of their shares, then each bucket's amount. The record the page loaded carries it. */
export function Balance() {
  const { state: record, reload } = usePatientRecord();
  const state: SectionState<Balance> = record.state === 'ready' ? { state: 'ready', data: record.data.practice.balance } : record;
  return (
    <SectionCard title="Balance" state={state} reload={reload} isEmpty={(b) => balanceBars(b).length === 0} empty="No balance.">
      {(b) => (
        <div className="balance">
          <p className="balance__total">{money(b?.total_cents ?? 0)}</p>
          <div className="balance__bar" aria-hidden>
            {balanceBars(b).map((bar, i) => bar.share > 0 && <span key={bar.label} className={`balance__seg balance__seg--${i}`} style={{ flexGrow: bar.share }} />)}
          </div>
          <ul className="balance__legend">
            {balanceBars(b).map((bar, i) => (
              <li key={bar.label}>
                <span className={`balance__swatch balance__seg--${i}`} aria-hidden />
                <span className="muted">{bar.label}</span>
                <strong>{money(bar.cents)}</strong>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SectionCard>
  );
}
