import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ELIGIBILITY_TOOLS,
  type BenefitPlan,
  type CoverageLine,
  type EligibilityPlanType,
  type EligibilityResult,
  type FrequencyLine,
} from '../../integrations/contracts/eligibility.js';
import type { Appointment, Patient } from '../../integrations/contracts/pms.js';
import { nowIso, nowMs } from '../../lib/clock.js';
import { addDays } from '../../lib/time.js';
import type { MockContext, MockModule } from '../app.js';
import { fold } from '../dentrix/insurance.js';
import { MockToolError, mountMcpServer, type MockTool } from '../mcp.js';

// The mock clearinghouse (spec 6.2, pattern 3). It answers from the Dentrix mock's store: the patient's insurance and
// the completed appointments (kinds `patient` and `appointment`), so its frequency counts agree with the chart. What is
// random about a patient is a hash of (MOCKS_SEED, patient id), so the same patient always gets the same answer.
// The one thing it remembers is a payer outage (kind `elig_outage`, which `/admin/reset` clears).

const PAYERS = [
  { id: 'delta_dental', name: 'Delta Dental', plan_types: ['ppo'] },
  { id: 'cigna_dental', name: 'Cigna Dental', plan_types: ['ppo'] },
  { id: 'metlife', name: 'MetLife', plan_types: ['ppo'] },
  { id: 'guardian', name: 'Guardian', plan_types: ['hmo', 'ppo'] },
  { id: 'ahcccs', name: 'AHCCCS', plan_types: ['ahcccs'] },
  { id: 'va_community_care', name: 'VA Community Care', plan_types: ['va'] },
] as const satisfies readonly { id: string; name: string; plan_types: readonly EligibilityPlanType[] }[];

/**
 * What the plan limits, per code. Every window ends on the date of service: a visit after it never counts. A
 * calendar-year limit starts on 1 January of that year. A `3_years` limit is rolling, [date of service - 3 years + 1
 * day, date of service], so a service exactly three years before the date no longer counts and the limit reopens
 * three years after the service that is holding it.
 */
const FREQUENCIES = [
  { code: 'D0120', label: 'Periodic exam', per: 'calendar_year', allowed: 2 },
  { code: 'D1110', label: 'Prophylaxis (adult cleaning)', per: 'calendar_year', allowed: 2 },
  { code: 'D0274', label: 'Bitewing x-rays (four)', per: 'calendar_year', allowed: 1 },
  { code: 'D0330', label: 'Panoramic x-ray', per: '3_years', allowed: 1 },
] as const satisfies readonly Omit<FrequencyLine, 'used' | 'next_eligible_on'>[];

interface PlanShape {
  annual_max: readonly number[];
  deductible: readonly number[];
  /** preventive, basic, major */
  percent: readonly [number, number, number];
}

const PLAN_SHAPES: Record<EligibilityPlanType, PlanShape> = {
  ppo: { annual_max: [100_000, 150_000, 200_000], deductible: [5_000, 5_000, 7_500], percent: [100, 80, 50] },
  hmo: { annual_max: [100_000, 120_000], deductible: [0, 5_000], percent: [100, 90, 60] },
  ahcccs: { annual_max: [100_000], deductible: [0], percent: [100, 100, 100] },
  va: { annual_max: [250_000], deductible: [0], percent: [100, 100, 100] },
};

/** An outage clears this long after the first answer that reported it. */
const OUTAGE_MS = 10 * 60_000;

interface Outage {
  patient_id: string;
  first_at: string;
}

/** A number in [0, 2^32) that depends on the seed, a purpose and the patient only. */
function hash(ctx: MockContext, purpose: string, patientId: string): number {
  return createHash('sha256').update(`${ctx.env.MOCKS_SEED}:${purpose}:${patientId}`).digest().readUInt32BE(0);
}

const pick = <T>(items: readonly T[], n: number): T => items[n % items.length] as T;

/** The same day `years` on; 29 February has no such day in a common year, so it rolls to 1 March. */
function addYears(date: string, years: number): string {
  return new Date(Date.UTC(Number(date.slice(0, 4)) + years, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))).toISOString().slice(0, 10);
}

function frequenciesFor(completed: readonly Appointment[], date: string, only: readonly string[] | undefined): FrequencyLine[] {
  return FREQUENCIES.filter((f) => only === undefined || only.includes(f.code)).map((f) => {
    const from = f.per === 'calendar_year' ? `${date.slice(0, 4)}-01-01` : addDays(addYears(date, -3), 1);
    const counted = completed
      .filter((a) => a.date >= from && a.date <= date && a.procedures.includes(f.code))
      .map((a) => a.date)
      .sort();
    const used = counted.length;
    if (used < f.allowed) return { ...f, used, next_eligible_on: null };
    // A calendar-year limit reopens on 1 January. A rolling one reopens when enough of the oldest services have aged out
    // to leave the count below the limit: the (used - allowed + 1)-th oldest, plus three years.
    const next_eligible_on = f.per === 'calendar_year' ? `${Number(date.slice(0, 4)) + 1}-01-01` : addYears(counted[used - f.allowed] as string, 3);
    return { ...f, used, next_eligible_on };
  });
}

function planFor(ctx: MockContext, patient: Patient, planType: EligibilityPlanType): { plan: BenefitPlan; coverage: CoverageLine[] } {
  const shape = PLAN_SHAPES[planType];
  const annualMax = pick(shape.annual_max, hash(ctx, 'plan-max', patient.id));
  const deductible = pick(shape.deductible, hash(ctx, 'plan-deductible', patient.id));
  // up to 60% of the maximum already paid out this year, in whole dollars
  const spent = Math.round((annualMax * (hash(ctx, 'plan-spent', patient.id) % 61)) / 100 / 100) * 100;
  const met = pick([0, Math.floor(deductible / 2 / 100) * 100, deductible], hash(ctx, 'plan-met', patient.id));
  const [preventive, basic, major] = shape.percent;
  return {
    plan: { annual_max_cents: annualMax, remaining_cents: Math.max(0, annualMax - spent), deductible_cents: deductible, deductible_met_cents: met },
    coverage: [
      { category: 'preventive', percent: preventive },
      { category: 'basic', percent: basic },
      { category: 'major', percent: major },
    ],
  };
}

type Outcome = 'inactive' | 'no_subscriber' | 'outage' | 'active';

/** About 8% inactive, 4% without a subscriber on file, 3% down for a while, the rest active. */
function outcomeOf(ctx: MockContext, patientId: string): Outcome {
  const n = hash(ctx, 'eligibility', patientId) % 100;
  if (n < 8) return 'inactive';
  if (n < 12) return 'no_subscriber';
  if (n < 15) return 'outage';
  return 'active';
}

/** True while the payer is still down for this patient; the first call that finds them in an outage starts the clock. */
function outageHolds(ctx: MockContext, patientId: string): boolean {
  const id = `elig_${patientId}`;
  const seen = ctx.store.get<Outage>('elig_outage', id);
  if (seen === null) {
    ctx.store.put<Outage>('elig_outage', id, { patient_id: patientId, first_at: nowIso() });
    return true;
  }
  return nowMs() < Date.parse(seen.first_at) + OUTAGE_MS;
}

function answer(over: Partial<EligibilityResult> & Pick<EligibilityResult, 'status' | 'messages'>): EligibilityResult {
  return { checked_at: nowIso(), payer: null, subscriber_on_file: false, plan: null, coverage: [], frequencies: [], ...over };
}

type Args<N extends keyof typeof ELIGIBILITY_TOOLS> = z.output<(typeof ELIGIBILITY_TOOLS)[N]['input']>;

const handlers = {
  list_supported_payers: () => ({ payers: PAYERS.map((p) => ({ id: p.id, name: p.name, plan_types: [...p.plan_types] })) }),

  check_eligibility(args: Args<'check_eligibility'>, ctx: MockContext): EligibilityResult {
    const patient = ctx.store.get<Patient>('patient', args.patient_id);
    if (!patient) throw new MockToolError('not_found', 'patient not found');
    const insurance = patient.insurance;
    if (insurance === null) return answer({ status: 'inactive', messages: ['No insurance on file for this patient.'] });

    const payer = PAYERS.find((p) => fold(p.name) === fold(insurance.carrier));
    if (!payer || !(payer.plan_types as readonly string[]).includes(insurance.plan_type)) {
      return answer({ status: 'inactive', payer: insurance.carrier, messages: ['This payer is not supported by the clearinghouse.'] });
    }

    let outcome = outcomeOf(ctx, patient.id);
    if (outcome === 'outage') outcome = outageHolds(ctx, patient.id) ? 'outage' : 'active';
    if (outcome === 'outage') return answer({ status: 'payer_unavailable', payer: payer.name, messages: ['The payer did not respond; try again later.'] });
    if (outcome === 'inactive') return answer({ status: 'inactive', payer: payer.name, messages: ['Coverage has ended; no active plan at the payer.'] });
    if (outcome === 'no_subscriber') {
      return answer({ status: 'active', payer: payer.name, messages: ['Subscriber not found at the payer; confirm the member id with the patient.'] });
    }

    const completed = ctx.store.list<Appointment>('appointment').filter((a) => a.patient_id === patient.id && a.status === 'completed');
    const { plan, coverage } = planFor(ctx, patient, insurance.plan_type);
    const frequencies = frequenciesFor(completed, args.date_of_service, args.procedures);
    return answer({
      status: 'active',
      payer: payer.name,
      subscriber_on_file: true,
      plan,
      coverage,
      frequencies,
      messages: frequencies.filter((f) => f.used >= f.allowed).map((f) => `${f.code} has reached its limit for the period.`),
    });
  },
};

function toMockTool<N extends keyof typeof handlers & keyof typeof ELIGIBILITY_TOOLS>(name: N): MockTool {
  const def = ELIGIBILITY_TOOLS[name];
  const run = handlers[name] as (args: Args<N>, ctx: MockContext) => unknown;
  return {
    name,
    description: def.description,
    input: def.input,
    // The answer is held to the contract's own output schema, so the mock cannot drift from what the app parses.
    handler: (args, ctx) => def.output.parse(run(def.input.parse(args) as Args<N>, ctx)),
  };
}

const TOOLS: readonly MockTool[] = (Object.keys(handlers) as (keyof typeof handlers)[]).map((name) => toMockTool(name));

export const eligibilityModule: MockModule = {
  name: 'eligibility',
  register(app, ctx) {
    mountMcpServer(app, ctx, { path: '/mcp/eligibility', name: 'eligibility', token: ctx.token('eligibility'), tools: TOOLS });
  },
};
