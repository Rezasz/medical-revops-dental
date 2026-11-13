// What the model may see of a patient (spec §6.6: actions redact balance amounts, clinical note text and medical-alert
// details). overviewForModel builds the model's patient overview field by field from an allowlist, so a field Dentrix
// adds later never reaches the model by default. It lives apart from redact.ts because pms.ts needs it and redact.ts
// reads the catalog: importing it through redact.ts made catalog → pms → redact → catalog a cycle, and a process that
// loaded pms.ts first got a half-built catalog. Import nothing here from catalog.ts, pms.ts or redact.ts.

import type { ToolOutput } from '../connectors/roles.js';
import type { Balance, LocalDate, TreatmentPlan } from '../integrations/contracts/pms.js';
import { DEFAULT_SCHEDULING_RULES } from '../scheduling/rules.js';
import { slotLabel } from './slots.js';

export interface ModelOverview {
  first_name: string;
  upcoming: { appointment_id: string; label: string; type: string; status: string }[];
  last_visit: LocalDate | null;
  recall: { type: string; due: LocalDate } | null;
  open_treatment: string[];
  insurance: { carrier: string; plan_type: string } | null;
  preferred_channel: string;
  preferred_language: string;
  has_balance: boolean;
  has_medical_alert: boolean;
}

// The visit types' plain names. The defaults, not the practice's edited rules: the overview is pure and a type's
// name is what the patient hears, not a rule.
const TYPE_LABELS: ReadonlyMap<string, string> = new Map(DEFAULT_SCHEDULING_RULES.types.map((r) => [r.type, r.label]));
const typeLabel = (type: string): string => TYPE_LABELS.get(type) ?? type;

/**
 * The patient's overview as the model sees it: first name; upcoming visits as id, label, type and status; last visit;
 * recall due and type; open treatment as descriptions; insurance carrier and plan type; preferred channel and
 * language; and whether there is a balance or a medical alert. Never an amount, a fee, note text, an alert's detail,
 * the date of birth, an address, a phone number, an email or a member id.
 */
export function overviewForModel(
  o: ToolOutput<'pms', 'get_patient_overview'>,
  extra: { plans: TreatmentPlan[]; balance: Balance | null; providerNames: Record<string, string>; lang?: 'en' | 'es' },
): ModelOverview {
  const p = o.patient;
  // The turn's language when the assistant's turn sets one (PM consult 42, A); else the patient's preference.
  const lang = extra.lang ?? (p.preferred_language === 'es' ? 'es' : 'en');
  return {
    first_name: p.first_name,
    upcoming: o.upcoming.map((a) => ({
      appointment_id: a.id,
      label: slotLabel(a, Object.hasOwn(extra.providerNames, a.provider_id) ? (extra.providerNames[a.provider_id] ?? '') : '', lang),
      type: typeLabel(a.type),
      status: a.status,
    })),
    last_visit: p.last_visit,
    recall: p.recall_type !== null && p.recall_due !== null ? { type: typeLabel(p.recall_type), due: p.recall_due } : null,
    open_treatment: extra.plans.filter((plan) => plan.status === 'open').flatMap((plan) => plan.items.filter((i) => i.status === 'proposed').map((i) => i.description)),
    insurance: p.insurance ? { carrier: p.insurance.carrier, plan_type: p.insurance.plan_type } : null,
    preferred_channel: p.preferred_channel,
    preferred_language: p.preferred_language,
    has_balance: extra.balance !== null && extra.balance.total_cents > 0,
    has_medical_alert: p.medical_alert,
  };
}
