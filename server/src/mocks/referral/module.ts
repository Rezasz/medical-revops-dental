import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Patient, PatientDocument } from '../../integrations/contracts/pms.js';
import {
  REFERRAL_TOOLS,
  type ReferralPlanType,
  type ReferralStatus,
  type ReferralUrgency,
  type Specialist,
  type Specialty,
} from '../../integrations/contracts/referral.js';
import { nowIso, nowMs } from '../../lib/clock.js';
import { addDays, localParts, weekdayOf, zonedInstant } from '../../lib/time.js';
import type { MockContext, MockModule } from '../app.js';
import { addBusinessDays } from '../businessTime.js';
import { MockToolError, mountMcpServer, type MockTool } from '../mcp.js';

// The mock referral network (spec 6.2, pattern 3): find a specialist, send a referral, follow it. A referral is stored
// once (kind `referral`, cleared by `/admin/reset`); where it stands is a function of the mock clock, so a demo-time
// jump moves it forward: received two hours after it was sent, scheduled a business day after that (about 10% are
// declined instead), completed once the mock date passes the appointment.

interface SpecialistSeed {
  id: string;
  name: string;
  practice: string;
  specialty: Specialty;
  accepts: readonly ReferralPlanType[];
  /** Business days from today to the first opening. */
  lead_days: number;
  distance_miles: number;
  /** The last four digits of a fictional 602 number: 555 01xx. */
  line: string;
}

// Invented people and practices. Every specialty has someone taking each plan type, so a demo never finds an empty list.
const SPECIALISTS: readonly SpecialistSeed[] = [
  { id: 'spec_endo_01', name: 'Dr. Hollis Brandtwood', practice: 'Desert Ridge Endodontics', specialty: 'endodontics', accepts: ['ppo', 'hmo'], lead_days: 6, distance_miles: 3.2, line: '0110' },
  { id: 'spec_endo_02', name: 'Dr. Anika Calloway', practice: 'Camelback Root Care', specialty: 'endodontics', accepts: ['ppo', 'hmo', 'ahcccs', 'va'], lead_days: 2, distance_miles: 5.8, line: '0111' },
  { id: 'spec_endo_03', name: 'Dr. Tomas Verhoeven', practice: 'Northgate Endodontic Group', specialty: 'endodontics', accepts: ['ppo', 'ahcccs'], lead_days: 1, distance_miles: 9.5, line: '0112' },
  { id: 'spec_surg_01', name: 'Dr. Gideon Marlowe', practice: 'Valley Oral and Facial Surgery', specialty: 'oral_surgery', accepts: ['ppo', 'hmo', 'ahcccs'], lead_days: 3, distance_miles: 4.1, line: '0120' },
  { id: 'spec_surg_02', name: 'Dr. Selene Okonkwo', practice: 'Biltmore Oral Surgery', specialty: 'oral_surgery', accepts: ['ppo', 'ahcccs', 'va'], lead_days: 1, distance_miles: 7.4, line: '0121' },
  { id: 'spec_surg_03', name: 'Dr. Bram Teixeira', practice: 'Tempe Surgical Dentistry', specialty: 'oral_surgery', accepts: ['ppo', 'hmo', 'va'], lead_days: 5, distance_miles: 11, line: '0122' },
  { id: 'spec_surg_04', name: 'Dr. Linnea Abernathy', practice: 'North Phoenix Oral Surgery', specialty: 'oral_surgery', accepts: ['ppo', 'hmo', 'ahcccs', 'va'], lead_days: 2, distance_miles: 14.2, line: '0123' },
  { id: 'spec_perio_01', name: 'Dr. Odalys Winterbourne', practice: 'Arcadia Periodontics', specialty: 'periodontics', accepts: ['ppo', 'hmo'], lead_days: 4, distance_miles: 2.9, line: '0130' },
  { id: 'spec_perio_02', name: 'Dr. Rafferty Kuznetsov', practice: 'Gilbert Perio and Implant', specialty: 'periodontics', accepts: ['ppo', 'ahcccs', 'va'], lead_days: 1, distance_miles: 12.6, line: '0131' },
  { id: 'spec_ortho_01', name: 'Dr. Mireille Santoro', practice: 'Sonoran Smiles Orthodontics', specialty: 'orthodontics', accepts: ['ppo', 'hmo', 'ahcccs'], lead_days: 7, distance_miles: 5.5, line: '0140' },
  { id: 'spec_ortho_02', name: 'Dr. Kenji Abernethy', practice: 'Chandler Braces and Aligners', specialty: 'orthodontics', accepts: ['ppo', 'va'], lead_days: 3, distance_miles: 10.3, line: '0141' },
  { id: 'spec_ortho_03', name: 'Dr. Dahlia Prewitt', practice: 'Mesa Orthodontic Studio', specialty: 'orthodontics', accepts: ['ppo', 'hmo', 'ahcccs', 'va'], lead_days: 9, distance_miles: 8, line: '0142' },
  { id: 'spec_peds_01', name: 'Dr. Winnie Oyelaran', practice: 'Little Saguaro Pediatric Dentistry', specialty: 'pediatric', accepts: ['ppo', 'hmo', 'ahcccs', 'va'], lead_days: 2, distance_miles: 3.8, line: '0150' },
  { id: 'spec_peds_02', name: 'Dr. Casimir Dunmore', practice: 'Cactus Kids Dental', specialty: 'pediatric', accepts: ['ppo', 'ahcccs'], lead_days: 5, distance_miles: 6.9, line: '0151' },
  { id: 'spec_pros_01', name: 'Dr. Aurelio Pennington', practice: 'Paradise Valley Prosthodontics', specialty: 'prosthodontics', accepts: ['ppo', 'hmo', 'va'], lead_days: 4, distance_miles: 6.1, line: '0160' },
  { id: 'spec_pros_02', name: 'Dr. Thessaly Granger', practice: 'Ahwatukee Dentures and Implants', specialty: 'prosthodontics', accepts: ['ppo', 'hmo', 'ahcccs', 'va'], lead_days: 2, distance_miles: 9.9, line: '0161' },
];

/** The next weekday `days` weekdays after `from`. */
function weekdaysAfter(from: string, days: number): string {
  let date = from;
  for (let i = 0; i < days; i++) {
    do date = addDays(date, 1);
    while (['sat', 'sun'].includes(weekdayOf(date)));
  }
  return date;
}

function present(seed: SpecialistSeed, today: string): Specialist {
  return {
    id: seed.id,
    name: seed.name,
    practice: seed.practice,
    specialty: seed.specialty,
    accepts: [...seed.accepts],
    next_available: weekdaysAfter(today, seed.lead_days),
    phone: `+1602555${seed.line}`,
    distance_miles: seed.distance_miles,
  };
}

const byDistance = (a: Specialist, b: Specialist): number => a.distance_miles - b.distance_miles || a.id.localeCompare(b.id);
const byOpening = (a: Specialist, b: Specialist): number => a.next_available.localeCompare(b.next_available) || byDistance(a, b);

// ------------------------------------------------------------------------------------------------ referrals

interface StoredReferral {
  id: string;
  patient_id: string;
  specialist_id: string;
  reason: string;
  urgency: ReferralUrgency;
  document_ids: string[];
  sent_at: string;
}

const RECEIVED_AFTER_MS = 2 * 3_600_000;

function hash(ctx: MockContext, purpose: string, id: string): number {
  return createHash('sha256').update(`${ctx.env.MOCKS_SEED}:${purpose}:${id}`).digest().readUInt32BE(0);
}

function referralView(ctx: MockContext, ref: StoredReferral): { status: ReferralStatus; appointment_date: string | null; updated_at: string } {
  const zone = ctx.env.MOCKS_TIME_ZONE;
  const sent = new Date(ref.sent_at);
  const receivedAt = new Date(sent.getTime() + RECEIVED_AFTER_MS);
  const scheduledAt = addBusinessDays(receivedAt, 1, zone);
  const t = nowMs();
  if (t < receivedAt.getTime()) return { status: 'sent', appointment_date: null, updated_at: ref.sent_at };
  if (t < scheduledAt.getTime()) return { status: 'received', appointment_date: null, updated_at: receivedAt.toISOString() };

  const n = hash(ctx, 'referral', ref.id);
  if (n % 100 < 10) return { status: 'declined', appointment_date: null, updated_at: scheduledAt.toISOString() };

  // an urgent referral is seen within days, a routine one within two weeks, always on a weekday
  const offset = ref.urgency === 'urgent' ? 1 + ((n >>> 8) % 3) : 3 + ((n >>> 8) % 10);
  let date = addDays(localParts(scheduledAt, zone).date, offset);
  while (['sat', 'sun'].includes(weekdayOf(date))) date = addDays(date, 1);
  // never before the opening the specialist advertised on the day the referral was sent
  const seed = SPECIALISTS.find((x) => x.id === ref.specialist_id);
  const opening = seed ? present(seed, localParts(sent, zone).date).next_available : date;
  if (opening > date) date = opening;
  const completedAt = zonedInstant(addDays(date, 1), '00:00', zone);
  if (t >= completedAt.getTime()) return { status: 'completed', appointment_date: date, updated_at: completedAt.toISOString() };
  return { status: 'scheduled', appointment_date: date, updated_at: scheduledAt.toISOString() };
}

// ------------------------------------------------------------------------------------------------ tools

type Args<N extends keyof typeof REFERRAL_TOOLS> = z.output<(typeof REFERRAL_TOOLS)[N]['input']>;

const handlers = {
  search_specialists(args: Args<'search_specialists'>, ctx: MockContext) {
    const today = ctx.today();
    const found = SPECIALISTS.filter((s) => s.specialty === args.specialty && (args.plan_type === undefined || s.accepts.includes(args.plan_type))).map((s) =>
      present(s, today),
    );
    return { specialists: found.sort(args.urgency === 'urgent' ? byOpening : byDistance) };
  },

  send_referral(args: Args<'send_referral'>, ctx: MockContext) {
    if (!ctx.store.get<Patient>('patient', args.patient_id)) throw new MockToolError('not_found', 'patient not found');
    if (!SPECIALISTS.some((s) => s.id === args.specialist_id)) throw new MockToolError('not_found', 'specialist not found');
    for (const id of args.document_ids) {
      const doc = ctx.store.get<PatientDocument>('document', id);
      if (!doc || doc.patient_id !== args.patient_id) throw new MockToolError('not_found', 'document not found');
    }
    const id = `ref_${String(ctx.store.list('referral').length + 1).padStart(4, '0')}`;
    const stored: StoredReferral = {
      id,
      patient_id: args.patient_id,
      specialist_id: args.specialist_id,
      reason: args.reason,
      urgency: args.urgency,
      document_ids: args.document_ids,
      sent_at: nowIso(),
    };
    ctx.store.put('referral', id, stored);
    return { referral_id: id, status: 'sent' as const };
  },

  get_referral_status(args: Args<'get_referral_status'>, ctx: MockContext) {
    const ref = ctx.store.get<StoredReferral>('referral', args.referral_id);
    if (!ref) throw new MockToolError('not_found', 'referral not found');
    return referralView(ctx, ref);
  },
};

function toMockTool<N extends keyof typeof handlers & keyof typeof REFERRAL_TOOLS>(name: N): MockTool {
  const def = REFERRAL_TOOLS[name];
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

export const referralModule: MockModule = {
  name: 'referral_network',
  register(app, ctx) {
    mountMcpServer(app, ctx, { path: '/mcp/referral-network', name: 'referral_network', token: ctx.token('referral_network'), tools: TOOLS });
  },
};
