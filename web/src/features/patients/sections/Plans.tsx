import type { CrmPlanRow } from '@contracts';
import { api } from '../../../lib/api';
import { money, practiceToday, shortDate, type Tone } from '../../../lib/format';
import { Tag } from '../../../ui';
import { NONE, openTotal, planRows } from '../page-model';
import { SectionCard, useSection } from './Section';

const loadPlans = (id: string) => api('GET /api/patients/:id/plans', { params: { id } }).then((r) => r.plans);

// Priority A is the most urgent of the three.
const PRIORITY_TONES: Record<'A' | 'B' | 'C', Tone> = { A: 'red', B: 'orange', C: 'muted' };

function Plan({ plan, today }: { plan: CrmPlanRow; today: string }) {
  const open = openTotal(plan);
  return (
    <div className="plan">
      <div className="plan__head">
        <strong>Plan from {shortDate(plan.created_on, today)}</strong>
        <Tag tone={plan.status === 'open' ? 'navy' : 'muted'}>{plan.status === 'open' ? 'Open' : 'Closed'}</Tag>
        {open > 0 && <span className="plan__total">Open total {money(open)}</span>}
      </div>
      <ul className="prows">
        {planRows(plan).map((r, i) => (
          <li key={plan.items[i]?.id ?? i} className="prow">
            <div className="prow__when">
              <strong className="prow__code">{r.code}</strong>
              {r.tooth !== NONE && <span className="muted small">Tooth {r.tooth}</span>}
            </div>
            <div className="prow__what">
              <span dir="auto">{r.description}</span>
              <span className="muted small prow__meta">
                <Tag tone={PRIORITY_TONES[r.priority]}>Priority {r.priority}</Tag> {r.status}
              </span>
            </div>
            <span className="prow__end">{r.fee}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Plans({ patientId }: { patientId: string }) {
  const { state, reload } = useSection(patientId, loadPlans);
  const today = practiceToday();
  return (
    <SectionCard title="Treatment plans" state={state} reload={reload} isEmpty={(d) => d.length === 0} empty="No treatment plans.">
      {(plans) => (
        <div className="plans">
          {plans.map((p) => (
            <Plan key={p.id} plan={p} today={today} />
          ))}
        </div>
      )}
    </SectionCard>
  );
}
