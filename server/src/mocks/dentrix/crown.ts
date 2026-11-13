import type { DentrixDataset, Patient, TreatmentItem, TreatmentPlan } from '../../integrations/contracts/pms.js';

// The night's crown question (mocks/night/script.ts) is texted by an English patient with an open plan that holds a
// proposed crown. The generator draws its plans from a stream mixed with the date, so on some dates no such patient
// exists. This adds the one crown that makes the demo reliable. The conditions below are copies of the script's, not
// imports (the mock Dentrix never reads the night's code); crown.test.ts ties the two together by running the rule.

const UNDELIVERABLE_SUFFIX = '0199'; // the mock carrier's "cannot deliver" numbers
const CROWN_CODE = 'D2740';
// The generator's own wording for D2740 (generate.ts' PLAN_ITEMS), its middle fee and a fixed tooth: no randomness here.
const CROWN_DESCRIPTION = 'Crown, porcelain/ceramic';
const CROWN_FEE_CENTS = 118000;
const CROWN_TOOTH = '14';

const isVa = (p: Patient): boolean => p.insurance?.plan_type === 'va';
const deliverable = (p: Patient): boolean => p.phone !== null && !p.phone.endsWith(UNDELIVERABLE_SUFFIX);
/** The night's recall rules take these first, so a crown given to one could be spent on a recall reply. */
const recallMember = (p: Patient): boolean => p.status === 'active' && p.recall_due !== null && !isVa(p);

const isProposedCrown = (i: TreatmentItem): boolean => i.status === 'proposed' && (/^D27\d\d$/.test(i.cdt_code) || /crown/i.test(i.description));

/** Everything the crown rule asks of a patient but the crown: a number only they hold, and SMS allowed. */
function textable(p: Patient, holders: ReadonlyMap<string, number>): boolean {
  return p.status === 'active' && p.preferred_language === 'en' && !isVa(p) && deliverable(p) && p.contact_prefs.sms && holders.get(p.phone ?? '') === 1;
}

/** The number after a prefix in an id such as `tp_012` or `ti_012_3`, or 0. */
const numberAfter = (id: string, prefix: string): number => {
  const m = new RegExp(`^${prefix}_(\\d+)`).exec(id);
  return m ? Number(m[1]) : 0;
};

/**
 * Gives the dataset a patient the night's crown rule can text, when it has none: one proposed D2740 on the first
 * patient (by id) who meets the rule's other conditions and whom the earlier rules cannot take. The dataset comes back
 * as it is when it already has one. Pure: no clock, no randomness, and the input is never changed.
 */
export function ensureCrownCandidate(data: DentrixDataset, _today: string): DentrixDataset {
  const holders = new Map<string, number>();
  for (const p of data.patients) if (p.phone) holders.set(p.phone, (holders.get(p.phone) ?? 0) + 1);

  const withCrown = new Set(data.treatment_plans.filter((t) => t.status === 'open' && t.items.some(isProposedCrown)).map((t) => t.patient_id));
  if (data.patients.some((p) => textable(p, holders) && withCrown.has(p.id))) return data;

  const lastVisit = new Map<string, string>();
  for (const a of data.appointments) {
    if (a.status === 'completed' && a.date > (lastVisit.get(a.patient_id) ?? '')) lastVisit.set(a.patient_id, a.date);
  }
  const hasOpenPlan = (id: string): boolean => data.treatment_plans.some((t) => t.patient_id === id && t.status === 'open');

  const host = [...data.patients]
    .sort((a, b) => a.id.localeCompare(b.id))
    .find((p) => textable(p, holders) && !recallMember(p) && (hasOpenPlan(p.id) || lastVisit.has(p.id)));
  if (!host) return data;

  const taken = new Set(data.treatment_plans.flatMap((t) => [t.id, ...t.items.map((i) => i.id)]));
  const itemFor = (planNo: number, from: number): TreatmentItem => {
    let k = from;
    while (taken.has(`ti_${String(planNo).padStart(3, '0')}_${k}`)) k += 1;
    return { id: `ti_${String(planNo).padStart(3, '0')}_${k}`, cdt_code: CROWN_CODE, description: CROWN_DESCRIPTION, tooth: CROWN_TOOTH, priority: 'A', fee_cents: CROWN_FEE_CENTS, status: 'proposed' };
  };

  const open = data.treatment_plans.find((t) => t.patient_id === host.id && t.status === 'open');
  if (open) {
    const item = itemFor(numberAfter(open.id, 'tp'), open.items.length + 1);
    return { ...data, treatment_plans: data.treatment_plans.map((t): TreatmentPlan => (t === open ? { ...t, items: [...t.items, item] } : t)) };
  }

  let planNo = Math.max(0, ...data.treatment_plans.map((t) => numberAfter(t.id, 'tp'))) + 1;
  while (taken.has(`tp_${String(planNo).padStart(3, '0')}`)) planNo += 1;
  const plan: TreatmentPlan = {
    id: `tp_${String(planNo).padStart(3, '0')}`,
    patient_id: host.id,
    created_on: lastVisit.get(host.id) as string,
    status: 'open',
    items: [itemFor(planNo, 1)],
  };
  return { ...data, treatment_plans: [...data.treatment_plans, plan] };
}
