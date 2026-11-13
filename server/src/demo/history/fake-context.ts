import type { PracticeProfile } from '../../contracts.js';
import type { AppointmentType } from '../../integrations/contracts/pms.js';
import { createRandom, deriveSeed } from '../../lib/random.js';
import { addDays, type LocalDate } from '../../lib/time.js';
import { instantAt } from './plan.js';
import type { HistoryAction, HistoryBooking, HistoryContext, HistoryPart } from './types.js';

// A context for the planners' tests, built from invented data with no database and no mock Dentrix (the planners are
// pure, so their tests are too). Not part of the build: `fake-*.ts` is left out of `tsconfig.build.json`.

const FIRST_NAMES = ['Alder', 'Birch', 'Cedar', 'Dune', 'Elm', 'Fern', 'Glade', 'Heath', 'Iris', 'Juniper', 'Kestrel', 'Linden', 'Moss', 'Nettle', 'Oriel', 'Pine'];

export const PROFILE: PracticeProfile = {
  name: 'Test Practice',
  phone: '+16025550100',
  email: 'office@example.test',
  website: null,
  address: { line1: '1 Test Way', city: 'Phoenix', state: 'AZ', zip: '85001' },
  hours: {
    mon: { open: '07:30', close: '16:30' },
    tue: { open: '07:30', close: '16:30' },
    wed: { open: '07:30', close: '16:30' },
    thu: { open: '07:30', close: '16:30' },
    fri: { open: '07:30', close: '16:30' },
    sat: null,
    sun: null,
  },
  holidays: [],
};

const SCENARIOS: HistoryContext['scenarios'] = [
  { key: 'running_late', policy: 'auto', team_key: 'front_office' },
  { key: 'cancellation_fill', policy: 'auto', team_key: 'front_office' },
  { key: 'new_patient_intake', policy: 'auto', team_key: 'front_office' },
  { key: 'recall_reply', policy: 'auto', team_key: 'front_office' },
  { key: 'hours_faq', policy: 'auto', team_key: 'front_office' },
  { key: 'insurance_question', policy: 'auto', team_key: 'billing' },
  { key: 'treatment_followup', policy: 'auto', team_key: 'front_office' },
  { key: 'reschedule', policy: 'auto', team_key: 'front_office' },
  { key: 'missed_visit', policy: 'auto', team_key: 'front_office' },
  { key: 'emergency_broken_tooth', policy: 'auto', team_key: 'clinical' },
  { key: 'records_request', policy: 'draft', team_key: 'front_office' },
  { key: 'post_op_checkin', policy: 'draft', team_key: 'clinical' },
  { key: 'balance_reply', policy: 'human', team_key: 'billing' },
  { key: 'cost_financing', policy: 'human', team_key: 'billing' },
  { key: 'clinical_question', policy: 'human', team_key: 'clinical' },
  { key: 'complaint', policy: 'human', team_key: 'front_office' },
  { key: 'review_feedback', policy: 'human', team_key: 'front_office' },
];

const WORKFLOWS: HistoryContext['workflows'] = [
  { id: 11, key: 'recall', kind: 'recall', version: 2 },
  { id: 12, key: 'treatment_followup', kind: 'treatment', version: 1 },
  { id: 13, key: 'balance_reminders', kind: 'balance', version: 1 },
  { id: 14, key: 'reactivation', kind: 'reactivation', version: 1 },
  { id: 15, key: 'no_show_followup', kind: 'no_show', version: 1 },
  { id: 16, key: 'review_requests', kind: 'review', version: 1 },
  { id: 17, key: 'speed_to_lead_followup', kind: 'speed_to_lead', version: 1 },
  { id: 18, key: 'exception_check', kind: null, version: 1 },
];

const TYPES: AppointmentType[] = ['prophy', 'prophy', 'prophy', 'perio_maint', 'new_patient_exam', 'filling', 'crown_prep', 'emergency', 'consult', 'root_canal'];

export interface FakeOptions {
  seed?: number;
  /** the anchor's practice day: the window ends the day before */
  today?: LocalDate;
  days?: number;
  patients?: number;
  /** the share of patients whose text contact is off, for each channel */
  offShare?: number;
  /** invented numbers free to use */
  free?: number;
  /** bookings a day */
  bookingsPerDay?: number;
  taken?: string[];
}

/** 10:00 in Phoenix (UTC-7 all year) on the day. */
const anchorOf = (day: LocalDate): Date => new Date(`${day}T17:00:00.000Z`);

export function fakeContext(o: FakeOptions = {}): HistoryContext {
  const seed = o.seed ?? 20261110;
  const today = o.today ?? '2026-11-10';
  const days = o.days ?? 91;
  const total = o.patients ?? 400;
  const off = o.offShare ?? 0.06;
  const rng = createRandom(deriveSeed('fake-context', seed));
  const pool = ['480', '520', '602', '623'].flatMap((area) => Array.from({ length: 100 }, (_, n) => `+1${area}55501${String(n).padStart(2, '0')}`));
  const phones = pool.slice(0, Math.min(total, pool.length - (o.free ?? 24)));
  const freeNumbers = pool.filter((n) => !phones.includes(n) && n !== PROFILE.phone);

  const patients: HistoryContext['patients'] = Array.from({ length: total }, (_, i) => {
    const phone = i < phones.length && !rng.chance(0.03) ? (phones[i] as string) : null;
    const email = rng.chance(0.85) ? `patient${i}@example.test` : null;
    return {
      id: `pat_${String(i).padStart(4, '0')}`,
      first_name: `${FIRST_NAMES[i % FIRST_NAMES.length]}${i}`,
      phone,
      email,
      lang: rng.chance(0.17) ? 'es' : 'en',
      contact: { sms: phone !== null && !rng.chance(off), email: email !== null && !rng.chance(off) },
    };
  });

  const from = addDays(today, -days);
  const to = addDays(today, -1);
  const bookings: HistoryBooking[] = [];
  let n = 0;
  for (let d = 0; d < days; d++) {
    const day = addDays(from, d);
    for (let i = 0; i < (o.bookingsPerDay ?? 4); i++) {
      const p = rng.pick(patients);
      const minute = rng.chance(0.4) ? rng.pick([rng.int(360, 450), rng.int(1020, 1290)]) : rng.int(480, 1019);
      const created = instantAt(day, minute, rng.int(0, 59));
      const type = rng.pick(TYPES);
      const date = addDays(day, rng.int(1, 30));
      bookings.push({
        appointment_id: `appt_${String(n++).padStart(4, '0')}`,
        patient_id: p.id,
        booked_by: rng.chance(0.12) ? 'online' : 'assistant',
        created_at: created.toISOString(),
        date,
        start: '09:00',
        type,
        end: '10:00',
        provider_id: rng.pick(['prov_1', 'prov_2']),
        operatory_id: rng.pick(['op_1', 'op_2', 'op_3']),
      });
    }
  }
  bookings.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.appointment_id.localeCompare(b.appointment_id));

  return {
    seed,
    anchor: anchorOf(today),
    from,
    to,
    profile: PROFILE,
    patients,
    bookings,
    freeNumbers,
    takenAddresses: new Set(o.taken ?? []),
    teams: [
      { key: 'front_office', staff_ids: [1, 2] },
      { key: 'billing', staff_ids: [3, 4] },
      { key: 'clinical', staff_ids: [5] },
    ],
    scenarios: SCENARIOS,
    workflows: WORKFLOWS,
  };
}

/** The days of the window, oldest first. */
export function windowDays(ctx: HistoryContext): LocalDate[] {
  const out: LocalDate[] = [];
  for (let d = ctx.from; d <= ctx.to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** What the writer will hand a part: its generator comes from the seed, the day and the part's key. */
export const rngFor = (ctx: HistoryContext, day: LocalDate, part: HistoryPart): ReturnType<typeof createRandom> => createRandom(deriveSeed(ctx.seed, day, part.key));

export function planDay(ctx: HistoryContext, day: LocalDate, part: HistoryPart): HistoryAction[] {
  return part.plan(ctx, day, rngFor(ctx, day, part));
}

/** Every day of the window planned by one part. */
export function planAll(ctx: HistoryContext, part: HistoryPart): { day: LocalDate; actions: HistoryAction[] }[] {
  return windowDays(ctx).map((day) => ({ day, actions: planDay(ctx, day, part) }));
}

/** The actions of every episode, grouped by episode id, in time order. */
export function byEpisode(actions: HistoryAction[]): Map<string, HistoryAction[]> {
  const out = new Map<string, HistoryAction[]>();
  for (const a of actions) out.set(a.episode, [...(out.get(a.episode) ?? []), a]);
  return out;
}

/** The thread an episode writes on: its first `open` or `inbound`. */
export function threadOf(list: HistoryAction[]): { channel: string; address: string; patient_id: string | null } | null {
  const first = list.find((a) => a.kind === 'open' || a.kind === 'inbound');
  return first && (first.kind === 'open' || first.kind === 'inbound') ? { channel: first.channel, address: first.address, patient_id: first.patient_id } : null;
}
