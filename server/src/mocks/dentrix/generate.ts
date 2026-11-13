import {
  LocalDate,
  type Appointment,
  type AppointmentType,
  type Balance,
  type BlockKind,
  type DentrixDataset,
  type IncompleteNote,
  type Insurance,
  type Operatory,
  type Patient,
  type PatientDocument,
  type Practice,
  type Provider,
  type ScheduleBlock,
  type TreatmentItem,
  type TreatmentPlan,
  type WaitlistEntry,
} from '../../integrations/contracts/pms.js';
import { localParts, zonedInstant } from '../../lib/time.js';
import { createRandom, type Random } from '../random.js';
import { FIRST_NAMES, LAST_NAMES } from './names.js';

/**
 * Deterministic, pure generator of Atlantic Dental's fictional Dentrix data (spec §6.14, §6.7).
 *
 * Randomness is split into streams. The people stream depends on the seed only, so moving `today` keeps the same
 * patients (ids, names, dates of birth, contacts); everything that is relative to the date is derived from
 * day offsets drawn without looking at `today`, or from a stream mixed with `today`.
 *
 * Streams, by the number mixed into `derive`: 1 people, 2 window appointments, 3 treatment plans, 4 balances,
 * 5 waitlist, 6 documents, 7 incomplete notes, 91 visit history (FD-91). History draws from its own stream and only
 * reads what the others produced, so it adds `apt_h` appointments and changes no value that exists without it. 95 lapsed
 * patients (FD-95): mixed with the seed only, like the people stream, it picks which overdue patients lapsed and how far
 * back each was last seen; it runs after the window, the plans and the waitlist exist, and before history. 31 photo
 * consents (FD-75): mixed with the seed only, it runs last, reads the finished patients and visits, and only appends
 * documents, so every draw above is unchanged. 78 booking channel (FD-78): mixed with the seed and `today`, it runs
 * after every other stream and the lapse, over the finished appointments, and changes only `booked_by`, `created_at`
 * and (when it was equal) `updated_at` of the bookings made in the last 91 days: 35 % became the assistant's, 5 % the
 * online page's, at a believable practice-local time of their day. No other value, and no other stream's draw, moves.
 */

const DAY_MS = 86_400_000;
/** Dates of birth are anchored here, not on `today`, so they do not move with the date. */
const BIRTH_REFERENCE = { year: 2026, monthDay: '11-10' } as const;
const WINDOW_DAYS = 21;
const PATIENT_COUNT = 400;
const OVERDUE_COUNT = 200;
/** The practice closes at 16:30. */
const CLOSING_MINUTE = 16 * 60 + 30;
const ASHTIANI = 'prov_ashtiani';
const SALES = 'prov_sales';
/** FD-78: the last stretch of bookings that the assistant and the online page took, and their shares. */
const CHANNEL_DAYS = 91;
const ASSISTANT_SHARE = 0.35;
const ONLINE_SHARE = 0.05;

// ---------------------------------------------------------------------------------------------- date helpers

const toMs = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const addDays = (d: string, n: number): string => new Date(toMs(d) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number => Math.round((toMs(to) - toMs(from)) / DAY_MS);
const weekday = (d: string): number => new Date(toMs(d)).getUTCDay();
const isOpenDay = (d: string): boolean => weekday(d) >= 1 && weekday(d) <= 5;
const earliest = (...dates: [string, ...string[]]): string => dates.reduce((a, b) => (a < b ? a : b));
const latest = (...dates: [string, ...string[]]): string => dates.reduce((a, b) => (a > b ? a : b));
const pad2 = (n: number): string => String(n).padStart(2, '0');
const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number): string => `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
const stamp = (d: string, time: string): string => `${d}T${time}.000Z`;

function ageOn(dob: string, day: string): number {
  let age = Number(day.slice(0, 4)) - Number(dob.slice(0, 4));
  if (day.slice(5) < dob.slice(5)) age -= 1;
  return age;
}

function derive(...parts: number[]): number {
  let h = 2166136261;
  for (const part of parts) {
    h ^= part | 0;
    h = Math.imul(h, 16777619);
    h ^= h >>> 13;
  }
  return h >>> 0;
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('unexpected missing value');
  return value;
}

function weighted<T>(rng: Random, entries: readonly (readonly [T, number])[]): T {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rng.next() * total;
  for (const [value, w] of entries) {
    r -= w;
    if (r < 0) return value;
  }
  return must(entries[entries.length - 1])[0];
}

/** Assigns a label to every person, keeping units (households) together. `spec` counts are person targets. */
function allocate<T extends string>(
  rng: Random,
  units: readonly (readonly number[])[],
  spec: readonly (readonly [T, number])[],
  fallback: T,
  size: number,
): T[] {
  const out: (T | undefined)[] = Array.from({ length: size }, () => undefined);
  const order = rng.shuffle(units);
  const taken = new Set<number>();
  spec.forEach(([label, target]) => {
    let count = 0;
    order.forEach((unit, i) => {
      if (taken.has(i) || count + unit.length > target) return;
      taken.add(i);
      count += unit.length;
      unit.forEach((idx) => {
        out[idx] = label;
      });
    });
  });
  return out.map((v) => v ?? fallback);
}

// -------------------------------------------------------------------------------------------------- the people

interface Shell {
  first: string;
  last: string;
  age: number;
  household: number | null;
}

interface People {
  patients: Patient[];
  overdue: ReadonlySet<string>;
}

const AREA_CODES = ['602', '480', '623', '520'] as const;

function buildPeople(seed: number, today: string): People {
  const rng = createRandom(derive(seed, 1));
  const usedNames = new Set<string>();
  const newName = (last?: string): { first: string; last: string } => {
    for (;;) {
      const first = rng.pick(FIRST_NAMES);
      const family = last ?? rng.pick(LAST_NAMES);
      if (!usedNames.has(`${first} ${family}`)) {
        usedNames.add(`${first} ${family}`);
        return { first, last: family };
      }
    }
  };

  const shells: Shell[] = [];
  const householdCount = 45;
  for (let h = 0; h < householdCount; h++) {
    const size = weighted(rng, [[2, 40], [3, 35], [4, 25]] as const);
    const family = rng.pick(LAST_NAMES);
    const adults = size === 2 && rng.chance(0.5) ? 2 : size === 2 ? 1 : 2;
    const kids = size - adults;
    for (let i = 0; i < adults; i++) shells.push({ ...newName(family), age: rng.int(25, 62), household: h });
    for (let i = 0; i < kids; i++) shells.push({ ...newName(family), age: rng.int(4, 17), household: h });
  }
  while (shells.length < PATIENT_COUNT) {
    const band = rng.next();
    const age = band < 0.05 ? rng.int(12, 17) : band < 0.67 ? rng.int(18, 64) : rng.int(65, 89);
    shells.push({ ...newName(), age, household: null });
  }
  const ordered = rng.shuffle(shells);

  // Units: a household stays together, a single person is a unit of one.
  const unitMap = new Map<string, number[]>();
  ordered.forEach((s, i) => {
    const key = s.household === null ? `p${i}` : `h${s.household}`;
    unitMap.set(key, [...(unitMap.get(key) ?? []), i]);
  });
  const units = [...unitMap.values()];
  const singles = ordered.flatMap((s, i) => (s.household === null ? [i] : []));

  // Phones: one number per household, one per single, a few singles with none.
  // The practice's own number is not a patient's: it is dropped after the shuffle so the other draws stay put.
  const numbers = rng
    .shuffle(AREA_CODES.flatMap((a) => Array.from({ length: 100 }, (_, n) => `+1${a}55501${pad2(n)}`)))
    .filter((n) => n !== PRACTICE.phone);
  const noPhone = new Set(rng.shuffle(singles).slice(0, Math.round(PATIENT_COUNT * 0.03)));
  const phones: (string | null)[] = Array.from({ length: PATIENT_COUNT }, () => null);
  let nextNumber = 0;
  for (const unit of units) {
    const first = must(unit[0]);
    if (unit.length === 1 && noPhone.has(first)) continue;
    const number = must(numbers[nextNumber++]);
    unit.forEach((i) => {
      phones[i] = number;
    });
  }

  // Emails: people with no phone always have one; 85% overall.
  const emailTarget = Math.round(PATIENT_COUNT * 0.85);
  const withEmail = new Set<number>(noPhone);
  for (const i of rng.shuffle(ordered.map((_, i) => i))) {
    if (withEmail.size >= emailTarget) break;
    withEmail.add(i);
  }

  const language = allocate<'en' | 'es' | 'fa'>(rng, units, [['fa', 12], ['es', 68]], 'en', PATIENT_COUNT);
  const plan = allocate<'delta' | 'cigna' | 'metlife' | 'guardian' | 'ahcccs' | 'va' | 'none'>(
    rng,
    units,
    [['delta', 120], ['cigna', 60], ['metlife', 40], ['guardian', 20], ['ahcccs', 60], ['va', 20]],
    'none',
    PATIENT_COUNT,
  );
  const indices = ordered.map((_, i) => i);
  const optedOut = new Set(rng.shuffle(indices.filter((i) => phones[i] !== null)).slice(0, Math.round(PATIENT_COUNT * 0.03)));
  const alerts = new Set(rng.shuffle(indices).slice(0, Math.round(PATIENT_COUNT * 0.08)));

  // Recall: exactly OVERDUE_COUNT overdue; of the rest a few are brand new (no recall yet).
  const shuffledForRecall = rng.shuffle(indices);
  const overdueIdx = new Set(shuffledForRecall.slice(0, OVERDUE_COUNT));
  const notOverdue = shuffledForRecall.slice(OVERDUE_COUNT);
  const brandNew = new Set(notOverdue.slice(0, 24));
  const perio = new Set(
    rng
      .shuffle(indices.filter((i) => !brandNew.has(i) && must(ordered[i]).age >= 18))
      .slice(0, Math.round(PATIENT_COUNT * 0.145)),
  );

  const overdue = new Set<string>();
  const patients: Patient[] = ordered.map((shell, i) => {
    const id = `pat_${String(i + 1).padStart(4, '0')}`;
    const dob = addDays(
      `${BIRTH_REFERENCE.year - shell.age}-${BIRTH_REFERENCE.monthDay}`,
      -rng.int(0, 364),
    );
    const phone = phones[i] ?? null;
    const email = withEmail.has(i) ? `${shell.first}.${shell.last}${i + 1}@example.com`.toLowerCase() : null;

    let channel = weighted(rng, [['sms', 70], ['email', 15], ['phone', 10], ['whatsapp', 5]] as const);
    if (optedOut.has(i) && channel === 'sms') channel = 'phone';
    if (phone === null) channel = 'email';
    else if (channel === 'email' && email === null) channel = 'sms';
    if (channel === 'sms' && optedOut.has(i)) channel = 'phone';

    const kind = must(plan[i]);
    let insurance: Insurance | null = null;
    if (kind !== 'none') {
      const carrier: Record<string, [string, Insurance['plan_type']]> = {
        delta: ['Delta Dental', 'ppo'],
        cigna: ['Cigna Dental', 'ppo'],
        metlife: ['MetLife', 'ppo'],
        guardian: ['Guardian', 'hmo'],
        ahcccs: ['AHCCCS', 'ahcccs'],
        va: ['VA Community Care', 'va'],
      };
      const [name, planType] = must(carrier[kind]);
      insurance = { carrier: name, plan_type: planType, member_id_last4: String(rng.int(0, 9999)).padStart(4, '0') };
    }

    const recallType: Patient['recall_type'] = brandNew.has(i) ? null : perio.has(i) ? 'perio_maint' : 'prophy';
    const interval = recallType === 'perio_maint' ? 90 : 180;
    let recallDue: string | null = null;
    let lastVisit: string | null = null;
    let status: Patient['status'] = 'active';
    if (recallType !== null) {
      if (overdueIdx.has(i)) {
        const daysLate = rng.chance(0.45) ? rng.int(90, 400) : rng.int(1, 89);
        recallDue = addDays(today, -daysLate);
        lastVisit = addDays(recallDue, -interval - rng.int(0, 30));
        if (daysLate >= 365) status = 'inactive';
        overdue.add(id);
      } else {
        // Before the window: visits inside it come from the generated appointments, which set last_visit later.
        const ago = rng.int(WINDOW_DAYS + 1, interval - 1);
        lastVisit = addDays(today, -ago);
        recallDue = addDays(lastVisit, interval);
      }
    } else if (overdueIdx.has(i)) {
      // keep the count exact: an overdue patient always has a recall type
      throw new Error('overdue patient without recall type');
    }

    const created = stamp(addDays('2021-01-01', rng.int(0, 1800)), '10:00:00');
    return {
      id,
      first_name: shell.first,
      last_name: shell.last,
      date_of_birth: dob,
      phone,
      email,
      household_id: shell.household === null ? null : `hh_${String(shell.household + 1).padStart(3, '0')}`,
      preferred_channel: channel,
      preferred_language: must(language[i]),
      contact_prefs: { sms: phone !== null && !optedOut.has(i), email: email !== null, phone: phone !== null },
      insurance,
      recall_type: recallType,
      recall_due: recallDue,
      last_visit: lastVisit,
      medical_alert: alerts.has(i),
      status,
      created_at: created,
      updated_at: created,
    };
  });
  return { patients, overdue };
}

// -------------------------------------------------------------------------------------------- practice, blocks

const PRACTICE: Practice = {
  name: 'Atlantic Dental',
  time_zone: 'America/Phoenix',
  phone: '+16025550100',
  email: 'frontdesk@example.com',
  address: { line1: '1250 E Larkspur Ave', city: 'Phoenix', state: 'AZ', zip: '85016' },
};

const PROVIDERS: Provider[] = [
  { id: ASHTIANI, name: 'Dr. Ashtiani', kind: 'dentist', title: 'DDS', color: '#2f6f9f' },
  { id: SALES, name: 'Erika Sales', kind: 'hygienist', title: 'RDH', color: '#2a9d8f' },
];

const OPERATORIES: Operatory[] = [
  { id: 'op_1', name: 'Operatory 1', kind: 'doctor' },
  { id: 'op_2', name: 'Operatory 2', kind: 'doctor' },
  { id: 'op_hyg', name: 'Hygiene', kind: 'hygiene' },
];

type TemplateRow = readonly [provider: string, operatory: string, start: string, end: string, kind: BlockKind, hold: string | null];
/** The roadmap's ideal day (spec §6.7). */
const DAY_TEMPLATE: readonly TemplateRow[] = [
  [ASHTIANI, 'op_1', '08:00', '10:00', 'major_production', null],
  [ASHTIANI, 'op_1', '10:00', '11:00', 'restorative', null],
  [ASHTIANI, 'op_1', '11:00', '12:00', 'emergency_reserve', '13:00'],
  [ASHTIANI, 'op_1', '12:00', '13:00', 'lunch', null],
  [ASHTIANI, 'op_1', '13:00', '15:00', 'major_production', null],
  [ASHTIANI, 'op_1', '15:00', '16:00', 'emergency_reserve', '13:00'],
  [SALES, 'op_hyg', '07:30', '12:00', 'hygiene', null],
  [SALES, 'op_hyg', '12:00', '13:00', 'lunch', null],
  [SALES, 'op_hyg', '13:00', '16:30', 'hygiene', null],
];

function blocksFor(date: string): ScheduleBlock[] {
  const compact = date.replaceAll('-', '');
  return DAY_TEMPLATE.map(([provider, operatory, start, end, kind, hold], i) => ({
    id: `blk_${compact}_${i + 1}`,
    provider_id: provider,
    operatory_id: operatory,
    date,
    start,
    end,
    kind,
    hold_until: hold,
  }));
}

// ------------------------------------------------------------------------------------------ appointment tables

const DURATION: Record<AppointmentType, number> = {
  prophy: 60, perio_maint: 60, new_patient_exam: 60, emergency: 30, crown_prep: 90, crown_seat: 30,
  implant_crown: 60, bridge: 90, denture: 60, filling: 60, root_canal: 90, extraction: 60, consult: 30,
};

/** Type weights per block kind; the keys are the types a block of that kind accepts. */
const BLOCK_TYPES: Record<Exclude<BlockKind, 'lunch'>, readonly (readonly [AppointmentType, number])[]> = {
  hygiene: [['prophy', 70], ['perio_maint', 20], ['new_patient_exam', 10]],
  major_production: [['crown_prep', 25], ['root_canal', 25], ['implant_crown', 15], ['bridge', 15], ['denture', 10], ['crown_seat', 6]],
  restorative: [['filling', 50], ['extraction', 25], ['crown_seat', 8], ['consult', 17]],
  emergency_reserve: [['emergency', 1]],
};

/** Chance of putting an appointment at each 30-minute step of a block; tuned for about 70% filled. */
const PLACE_CHANCE = { hygiene: 0.62, major_production: 0.62, restorative: 0.7 } as const;

const MIN_AGE: Partial<Record<AppointmentType, number>> = {
  perio_maint: 18, crown_prep: 18, crown_seat: 18, implant_crown: 25, bridge: 25, denture: 55,
  root_canal: 14, extraction: 8, consult: 12,
};

const PROCEDURES: Record<AppointmentType, readonly string[]> = {
  prophy: ['D1110'], perio_maint: ['D4910'], new_patient_exam: ['D0150', 'D0210', 'D1110'], emergency: ['D0140'],
  crown_prep: ['D2740', 'D2950'], crown_seat: ['D2740'], implant_crown: ['D6058'], bridge: ['D6240'],
  denture: ['D5110'], filling: ['D2391'], root_canal: ['D3330'], extraction: ['D7140'], consult: ['D9310'],
};

const APPOINTMENT_NOTES = [
  'Prefers early appointments',
  'Bring updated insurance card',
  'Nervous patient, allow extra time at check-in',
  'Parent will accompany',
] as const;

type Draft = Omit<Appointment, 'id'>;

interface Plans {
  plans: TreatmentPlan[];
  planPatients: ReadonlySet<string>;
}

// -------------------------------------------------------------------------------------------- treatment plans

interface ItemTemplate {
  cdt: string;
  description: string;
  fee: number; // cents
  tooth: 'tooth' | 'quadrant' | null;
}

const PLAN_ITEMS: Record<'A' | 'B' | 'C', readonly ItemTemplate[]> = {
  A: [
    { cdt: 'D6010', description: 'Surgical placement of implant body', fee: 380000, tooth: 'tooth' },
    { cdt: 'D2740', description: 'Crown, porcelain/ceramic', fee: 118000, tooth: 'tooth' },
    { cdt: 'D6240', description: 'Bridge pontic, porcelain fused to high noble metal', fee: 285000, tooth: 'tooth' },
    { cdt: 'D5110', description: 'Complete denture, maxillary', fee: 195000, tooth: null },
    { cdt: 'D5213', description: 'Maxillary partial denture, metal framework', fee: 168000, tooth: null },
  ],
  B: [
    { cdt: 'D3330', description: 'Root canal therapy, molar', fee: 105000, tooth: 'tooth' },
    { cdt: 'D3310', description: 'Root canal therapy, anterior', fee: 78000, tooth: 'tooth' },
    { cdt: 'D2391', description: 'Resin composite, one surface, posterior', fee: 22500, tooth: 'tooth' },
    { cdt: 'D2393', description: 'Resin composite, three surfaces, posterior', fee: 35000, tooth: 'tooth' },
    { cdt: 'D4341', description: 'Periodontal scaling and root planing, per quadrant', fee: 28000, tooth: 'quadrant' },
  ],
  C: [
    { cdt: 'D1351', description: 'Sealant, per tooth', fee: 5500, tooth: 'tooth' },
    { cdt: 'D1206', description: 'Topical fluoride varnish', fee: 3500, tooth: null },
    { cdt: 'D9944', description: 'Occlusal guard, hard appliance', fee: 52000, tooth: null },
    { cdt: 'D9972', description: 'External bleaching, per arch', fee: 42000, tooth: null },
  ],
};

function buildPlans(rng: Random, patients: readonly Patient[], today: string): Plans {
  const adults = rng.shuffle(patients.filter((p) => p.status === 'active' && ageOn(p.date_of_birth, today) >= 18));
  const categories = rng.shuffle<'A' | 'B' | 'C'>([
    ...Array.from({ length: 18 }, () => 'A' as const),
    ...Array.from({ length: 18 }, () => 'B' as const),
    ...Array.from({ length: 9 }, () => 'C' as const),
  ]);
  const quadrants = ['UR', 'UL', 'LR', 'LL'] as const;
  const makeItem = (planNo: number, k: number, priority: 'A' | 'B' | 'C', status: TreatmentItem['status']): TreatmentItem => {
    const t = rng.pick(PLAN_ITEMS[priority]);
    const fee = Math.round((t.fee * (1 + (rng.next() - 0.5) * 0.1)) / 500) * 500;
    return {
      id: `ti_${String(planNo).padStart(3, '0')}_${k + 1}`,
      cdt_code: t.cdt,
      description: t.description,
      tooth: t.tooth === 'tooth' ? String(rng.int(1, 32)) : t.tooth === 'quadrant' ? rng.pick(quadrants) : null,
      priority,
      fee_cents: fee,
      status,
    };
  };

  const plans: TreatmentPlan[] = [];
  categories.forEach((category, n) => {
    const patient = must(adults[n]);
    const itemCount = category === 'C' ? rng.int(1, 2) : rng.int(1, 3);
    const items: TreatmentItem[] = [];
    for (let k = 0; k < itemCount; k++) {
      const priority = k === 0 ? category : category === 'A' ? (rng.chance(0.7) ? 'A' : 'B') : category === 'B' ? (rng.chance(0.7) ? 'B' : 'C') : 'C';
      const status = k === 0 ? 'proposed' : weighted(rng, [['proposed', 75], ['declined', 15], ['completed', 10]] as const);
      items.push(makeItem(n + 1, k, priority, status));
    }
    plans.push({
      id: `tp_${String(n + 1).padStart(3, '0')}`,
      patient_id: patient.id,
      created_on: addDays(today, -rng.int(7, 200)),
      status: 'open',
      items,
    });
  });
  const planPatients = new Set(plans.map((p) => p.patient_id));

  // A few finished plans for history.
  const finished = adults.filter((p) => !planPatients.has(p.id)).slice(0, 8);
  finished.forEach((patient) => {
    const n = plans.length + 1;
    const category = rng.pick(['A', 'B', 'C'] as const);
    plans.push({
      id: `tp_${String(n).padStart(3, '0')}`,
      patient_id: patient.id,
      created_on: addDays(today, -rng.int(210, 700)),
      status: 'closed',
      items: [makeItem(n, 0, category, 'completed')],
    });
  });
  return { plans, planPatients };
}

// ----------------------------------------------------------------------------------------------- appointments

interface Booking {
  drafts: Draft[];
  focusDays: string[];
}

function buildAppointments(
  seed: number,
  today: string,
  patients: readonly Patient[],
  overdue: ReadonlySet<string>,
  planPatients: ReadonlySet<string>,
  openDays: readonly string[],
  blocks: readonly ScheduleBlock[],
): Booking {
  const rng = createRandom(derive(seed, toMs(today) / DAY_MS, 2));
  const focusDays = openDays.filter((d) => d >= today).slice(0, 2);
  const ageOf = new Map(patients.map((p) => [p.id, ageOn(p.date_of_birth, today)] as const));
  const age = (p: Patient): number => must(ageOf.get(p.id));

  const busy = new Map<string, Set<string>>();
  const hygieneUsed = new Set<string>();
  const otherUsed = new Set<string>();
  const drafts: Draft[] = [];
  let heldReserveLeftEmpty = false;

  const isBusy = (date: string, p: Patient): boolean => busy.get(date)?.has(p.id) ?? false;

  const pickPatient = (
    wanted: AppointmentType,
    date: string,
    past: boolean,
  ): { patient: Patient; type: AppointmentType } | undefined => {
    const free = (p: Patient): boolean => p.status === 'active' && !isBusy(date, p);
    if (wanted === 'prophy' || wanted === 'perio_maint' || wanted === 'new_patient_exam') {
      if (wanted === 'new_patient_exam') {
        const pool = patients.filter((p) => free(p) && p.recall_type === null && !hygieneUsed.has(p.id));
        if (pool.length > 0) return { patient: rng.pick(pool), type: wanted };
      }
      const order: AppointmentType[] = wanted === 'perio_maint' ? ['perio_maint', 'prophy'] : ['prophy', 'perio_maint'];
      for (const type of order) {
        const pool = patients.filter(
          (p) =>
            free(p) &&
            !hygieneUsed.has(p.id) &&
            p.recall_type === type &&
            overdue.has(p.id) === !past &&
            age(p) >= (MIN_AGE[type] ?? 0),
        );
        if (pool.length > 0) return { patient: rng.pick(pool), type };
      }
      return undefined;
    }
    const minAge = MIN_AGE[wanted] ?? 0;
    const pool = patients.filter(
      (p) =>
        free(p) &&
        age(p) >= minAge &&
        (wanted === 'emergency' || (!otherUsed.has(p.id) && !planPatients.has(p.id))),
    );
    return pool.length > 0 ? { patient: rng.pick(pool), type: wanted } : undefined;
  };

  for (const date of openDays) {
    const past = date < today;
    const focus = focusDays.includes(date);
    for (const block of blocks.filter((b) => b.date === date)) {
      if (block.kind === 'lunch') continue;
      if (block.kind === 'emergency_reserve' && date === focusDays[0] && !heldReserveLeftEmpty) {
        heldReserveLeftEmpty = true; // the held reserve the demo shows on the day
        continue;
      }
      // On the two days the demo opens on, keep an hour of chair time free in each column.
      const forbidden: readonly [number, number] | null = !focus ? null : block.provider_id === ASHTIANI ? [840, 900] : [930, 990];
      const end = toMin(block.end);
      let cursor = toMin(block.start);
      while (cursor < end) {
        const chance = block.kind === 'emergency_reserve' ? (past ? 0.3 : 0.12) : PLACE_CHANCE[block.kind];
        if (!rng.chance(chance)) {
          cursor += 30;
          continue;
        }
        const fits = BLOCK_TYPES[block.kind].filter(([type]) => {
          const finish = cursor + DURATION[type];
          return finish <= end && (forbidden === null || finish <= forbidden[0] || cursor >= forbidden[1]);
        });
        let placed: { patient: Patient; type: AppointmentType } | undefined;
        for (let attempt = 0; attempt < 3 && fits.length > 0 && placed === undefined; attempt++) {
          placed = pickPatient(weighted(rng, fits), date, past);
        }
        if (placed === undefined) {
          cursor += 30;
          continue;
        }
        const { patient, type } = placed;
        const finish = cursor + DURATION[type];
        busy.set(date, (busy.get(date) ?? new Set<string>()).add(patient.id));
        if (block.kind === 'hygiene') hygieneUsed.add(patient.id);
        else otherUsed.add(patient.id);

        const status: Appointment['status'] = past
          ? type === 'emergency'
            ? weighted(rng, [['completed', 90], ['no_show', 5], ['cancelled', 5]] as const)
            : weighted(rng, [['completed', 84], ['no_show', 7], ['cancelled', 9]] as const)
          : weighted(rng, [['confirmed', 70], ['scheduled', 30]] as const);
        const lead = rng.int(3, 40);
        const created = stamp(
          addDays(date, -lead) < addDays(today, -1) ? addDays(date, -lead) : addDays(today, -1),
          '15:00:00',
        );
        const procedures = type === 'prophy' && age(patient) < 14 ? ['D1120'] : [...PROCEDURES[type]];
        drafts.push({
          patient_id: patient.id,
          provider_id: block.provider_id,
          operatory_id: block.operatory_id,
          date,
          start: toTime(cursor),
          end: toTime(finish),
          type,
          procedures,
          status,
          booked_by: 'staff',
          note: rng.chance(0.06) ? rng.pick(APPOINTMENT_NOTES) : null,
          created_at: created,
          updated_at: created,
        });
        cursor = finish;
      }
    }
  }

  // Dates are final for statuses below; touch the demo days up.
  const touch = (d: Draft, status: Appointment['status']): void => {
    d.status = status;
    d.updated_at = status === 'cancelled' ? stamp(today, '16:00:00') : d.updated_at;
  };
  for (const day of focusDays) {
    const live = (): Draft[] => drafts.filter((d) => d.date === day && d.status !== 'cancelled');
    if (!drafts.some((d) => d.date === day && d.status === 'cancelled')) {
      const candidates = live().filter((d) => d.provider_id === SALES && d.type !== 'emergency' && toMin(d.start) >= 540);
      const pool = candidates.length > 0 ? candidates : live().filter((d) => d.type !== 'emergency');
      if (pool.length > 0) touch(rng.pick(pool), 'cancelled');
    }
    const unconfirmed = live().filter((d) => d.status === 'scheduled').length;
    const needed = 3 - unconfirmed;
    if (needed > 0) {
      for (const d of live().filter((x) => x.status === 'confirmed').slice(0, needed)) touch(d, 'scheduled');
    }
  }
  return { drafts, focusDays };
}

// ------------------------------------------------------------------------------------ lapsed patients (FD-95)

const LAPSED_COUNT = 30;
/** A lapsed patient was last seen this many days before `today`: past the 540 days that make a patient dormant. */
const LAPSED_AGO = { min: 541, max: 1000 } as const;
const DORMANT_DAYS = 540;
/** ...and their record already existed this long before that visit. */
const LAPSED_RECORD_DAYS = 30;

/**
 * Lapses LAPSED_COUNT overdue patients, so the Dormant filter and the Reactivation workflow have an audience: they stay
 * `active` (the 365-days-late rule does not apply to them), keep their recall type, and were last seen 541-1,000 days
 * ago, with `recall_due` one interval later. Mutates `patients`, as the recall loop in `generateDentrixDataset` does,
 * and must run after it: it reads the finished window, plans and waitlist and picks only patients none of them touch.
 *
 * Stream 95 depends on the seed only. Every overdue patient is ranked and given a day offset in that one order whether
 * or not they are eligible, so a patient's offset and place in the ranking do not move with `today`; the window decides
 * who is eligible, so another date keeps most of the picks, not all. An offset is drawn over 541-1,000 and scaled into
 * the days the patient's record leaves (a patient created recently cannot have been seen long ago); with a record at
 * least 1,030 days old the scale is one to one.
 *
 * Nobody else may look lapsed. A natural overdue patient last seen a little over 540 days ago, with nothing live from
 * today on, would list as dormant too, so that visit date is held at the 540-day edge. (The default dataset has none.)
 */
function lapsePatients(
  seed: number,
  today: string,
  patients: readonly Patient[],
  overdue: ReadonlySet<string>,
  windowAppointments: readonly Appointment[],
  plans: readonly TreatmentPlan[],
  waitlist: readonly WaitlistEntry[],
): void {
  const rng = createRandom(derive(seed, 95));
  const taken = new Set([...windowAppointments, ...plans, ...waitlist].map((x) => x.patient_id));
  const ranked = rng.shuffle(patients.filter((p) => overdue.has(p.id)));
  const draws = ranked.map(() => rng.int(LAPSED_AGO.min, LAPSED_AGO.max));
  const span = LAPSED_AGO.max - LAPSED_AGO.min + 1;
  const lapsed = new Set<string>();
  ranked.forEach((p, i) => {
    if (lapsed.size >= LAPSED_COUNT || taken.has(p.id) || p.recall_type === null) return;
    const room = daysBetween(addDays(p.created_at.slice(0, 10), LAPSED_RECORD_DAYS), today);
    if (room < LAPSED_AGO.min) return;
    const reach = Math.min(LAPSED_AGO.max, room) - LAPSED_AGO.min + 1;
    const ago = LAPSED_AGO.min + Math.floor(((must(draws[i]) - LAPSED_AGO.min) * reach) / span);
    p.status = 'active';
    p.last_visit = addDays(today, -ago);
    p.recall_due = addDays(p.last_visit, p.recall_type === 'perio_maint' ? 90 : 180);
    p.updated_at = stamp(p.last_visit, '23:00:00');
    lapsed.add(p.id);
  });
  if (lapsed.size < LAPSED_COUNT) throw new Error('too few overdue patients to lapse');

  const live = new Set(windowAppointments.filter((a) => a.date >= today && a.status !== 'cancelled' && a.status !== 'no_show').map((a) => a.patient_id));
  const edge = addDays(today, -DORMANT_DAYS);
  for (const p of patients) {
    if (lapsed.has(p.id) || p.status !== 'active' || p.last_visit === null || p.last_visit >= edge || live.has(p.id)) continue;
    p.last_visit = edge;
  }
}

// ----------------------------------------------------------------------------------------- visit history (FD-91)

/** History reaches back this far, or to the day the patient was created if that is later. */
const HISTORY_DAYS = 1095;
const RECALL_INTERVAL = { prophy: 180, perio_maint: 90 } as const;
/** A recall visit lands within this many days of the interval; placement may drift a few days more. Together ±14. */
const RHYTHM_JITTER = 10;
const MAX_DRIFT = 4;
/** A make-up must still leave this many days before the next visit. */
const MAKE_UP_ROOM = 30;

/** The appointment type that fits a treatment item, by CDT code (the codes `PLAN_ITEMS` uses). */
const TREATMENT_TYPE: Readonly<Record<string, AppointmentType>> = {
  D6010: 'implant_crown', D2740: 'crown_prep', D6240: 'bridge', D5110: 'denture', D5213: 'denture',
  D3330: 'root_canal', D3310: 'root_canal', D2391: 'filling', D2393: 'filling', D4341: 'filling',
  D1351: 'filling', D1206: 'consult', D9944: 'consult', D9972: 'consult',
};

/**
 * The completed visits that led to each patient's `last_visit`, before the window. Pure: it reads the finished
 * patients, plans and window appointments and changes none of them. A `last_visit` that falls on a closed day keeps
 * its date (the patient field cannot move), so that one visit sits on the template's hours of a day the template has
 * no blocks for.
 *
 * Every recall patient's hygiene chain starts from one of three places, whichever is true of them:
 *  - last_visit before the window: a completed visit on last_visit, then back at the recall interval;
 *  - a completed hygiene visit in the window: back from the earliest of those (their pre-window date is gone);
 *  - last seen in the window by another kind of visit: a completed visit on recall_due minus the interval (recall_due
 *    only moves on hygiene, so that is their pre-window hygiene date), then back from it.
 * A new patient (the earliest completed window hygiene visit is their new-patient exam) has no history at all.
 */
function buildHistory(
  seed: number,
  today: string,
  patients: readonly Patient[],
  plans: readonly TreatmentPlan[],
  windowAppointments: readonly Appointment[],
): Draft[] {
  const rng = createRandom(derive(seed, toMs(today) / DAY_MS, 91));
  const windowStart = addDays(today, -WINDOW_DAYS);
  const historyEnd = addDays(windowStart, -1);
  const floor = addDays(today, -HISTORY_DAYS);
  const occupied = new Map<string, (readonly [number, number])[]>();
  const patientDays = new Set<string>();
  const drafts: Draft[] = [];

  /** Free starts on the 30-minute grid; `aligned` ones are whole visit lengths from the block's start (no wasted gap). */
  const slotsFor = (
    provider: string,
    date: string,
    type: AppointmentType,
  ): { minute: number; operatory: string; aligned: boolean }[] => {
    const taken = occupied.get(`${provider}|${date}`) ?? [];
    const out: { minute: number; operatory: string; aligned: boolean }[] = [];
    for (const [who, operatory, start, end, kind] of DAY_TEMPLATE) {
      if (who !== provider || kind === 'lunch' || !BLOCK_TYPES[kind].some(([t]) => t === type)) continue;
      for (let minute = toMin(start); minute + DURATION[type] <= toMin(end); minute += 30) {
        if (!taken.some(([s, e]) => minute < e && s < minute + DURATION[type])) {
          out.push({ minute, operatory, aligned: (minute - toMin(start)) % DURATION[type] === 0 });
        }
      }
    }
    return out;
  };

  const place = (
    patient: Patient,
    provider: string,
    date: string,
    type: AppointmentType,
    status: Appointment['status'],
    procedures: string[],
    packed = false,
  ): boolean => {
    if (patientDays.has(`${patient.id}|${date}`)) return false;
    const slots = slotsFor(provider, date, type);
    if (slots.length === 0) return false;
    // Visits that must land on a given day (last_visit) fill the chair without gaps, so a busy day still fits them all;
    // the rest start off the whole-visit grid one time in five, as the window's do.
    const aligned = slots.filter((s) => s.aligned);
    const { minute, operatory } = rng.pick(aligned.length > 0 && (packed || rng.chance(0.8)) ? aligned : slots);
    const key = `${provider}|${date}`;
    occupied.set(key, [...(occupied.get(key) ?? []), [minute, minute + DURATION[type]] as const]);
    patientDays.add(`${patient.id}|${date}`);
    drafts.push({
      patient_id: patient.id,
      provider_id: provider,
      operatory_id: operatory,
      date,
      start: toTime(minute),
      end: toTime(minute + DURATION[type]),
      type,
      procedures,
      status,
      booked_by: 'staff',
      note: null,
      // the draw is kept; a booking is never stamped before the patient's record exists
      created_at: stamp(latest(addDays(date, -rng.int(3, 40)), patient.created_at.slice(0, 10)), '15:00:00'),
      updated_at: stamp(date, '23:00:00'),
    });
    return true;
  };

  /** Open days of [lo, hi] nearest the target first, the target's own (or next open) day before any other. */
  const openDaysNear = (target: string, lo: string, hi: string, drift: number): string[] => {
    const days: string[] = [];
    // Only the days within `drift` of the target can pass the test below, so the walk starts and ends there
    // (it used to walk all of [lo, hi], which is most of the generator's time). ISO dates compare as text.
    const from = addDays(target, -drift);
    const to = addDays(target, drift);
    for (let d = lo > from ? lo : from; d <= hi && d <= to; d = addDays(d, 1)) if (isOpenDay(d)) days.push(d);
    const first = days.find((d) => d >= target);
    const distance = (d: string): number => Math.abs(daysBetween(target, d));
    return days.sort((a, b) => (a === first ? -1 : b === first ? 1 : 0) || distance(a) - distance(b) || a.localeCompare(b));
  };

  const byId = new Map(patients.map((p) => [p.id, p] as const));
  const hygieneTypes: readonly AppointmentType[] = ['prophy', 'perio_maint', 'new_patient_exam'];
  const firstWindowHygiene = new Map<string, Appointment>();
  for (const a of windowAppointments) {
    const had = firstWindowHygiene.get(a.patient_id);
    if (a.status === 'completed' && hygieneTypes.includes(a.type) && (had === undefined || a.date < had.date)) {
      firstWindowHygiene.set(a.patient_id, a);
    }
  }
  // Read from the window's visits, not from recall_type: the window gives a new patient 'prophy' once their exam is done.
  const isNewPatient = (p: Patient): boolean => firstWindowHygiene.get(p.id)?.type === 'new_patient_exam';

  /** A perio_maint patient is booked as prophy until their 18th birthday, as the window does not book them before. */
  const typeOn = (p: Patient, date: string): 'prophy' | 'perio_maint' =>
    p.recall_type === 'perio_maint' && ageOn(p.date_of_birth, date) >= (MIN_AGE.perio_maint ?? 0) ? 'perio_maint' : 'prophy';
  /** A child's cleaning is coded by age on the visit day, not by age today. */
  const proceduresOn = (p: Patient, type: 'prophy' | 'perio_maint', date: string): string[] =>
    type === 'prophy' && ageOn(p.date_of_birth, date) < 14 ? ['D1120'] : [...PROCEDURES[type]];

  interface Chain {
    patient: Patient;
    /** the date the chain goes back from */
    from: string;
    /** a window patient's first visit before the window may predate their record, as an anchor does */
    first: boolean;
  }
  const chains: Chain[] = [];

  // 1. Each recall patient's anchor, so nothing else takes that day: last_visit itself, or (for a patient last seen in
  //    the window by a non-hygiene visit) the hygiene date recall_due leaves. A window hygiene visit is its own anchor.
  for (const p of patients) {
    if (p.recall_type === null || p.last_visit === null || isNewPatient(p)) continue;
    const window = firstWindowHygiene.get(p.id);
    if (p.last_visit < windowStart) {
      place(p, SALES, p.last_visit, typeOn(p, p.last_visit), 'completed', proceduresOn(p, typeOn(p, p.last_visit), p.last_visit), true);
      chains.push({ patient: p, from: p.last_visit, first: false });
    } else if (window !== undefined) {
      chains.push({ patient: p, from: window.date, first: true });
    } else if (p.recall_due !== null) {
      const target = addDays(p.recall_due, -RECALL_INTERVAL[p.recall_type]);
      const date = openDaysNear(target, floor, historyEnd, MAX_DRIFT).find((d) => {
        const type = typeOn(p, d);
        return place(p, SALES, d, type, 'completed', proceduresOn(p, type, d), true);
      });
      if (date !== undefined) chains.push({ patient: p, from: date, first: false });
    }
  }

  // 2. A completed visit for each completed treatment item of a plan made before the window. It cannot fall after
  //    the patient's last_visit, which stays the date of their latest completed visit. A new patient has none: their
  //    first visit is in the window.
  for (const plan of plans) {
    const patient = byId.get(plan.patient_id);
    if (patient === undefined || plan.created_on >= windowStart || isNewPatient(patient)) continue;
    for (const item of plan.items) {
      if (item.status !== 'completed') continue;
      if (patient.last_visit === null) continue;
      const lo = addDays(plan.created_on, 7);
      const newest = earliest(addDays(plan.created_on, 60), historyEnd, patient.last_visit);
      if (lo > newest) continue;
      const target = addDays(plan.created_on, rng.int(7, 60));
      const aim = target > newest ? newest : target;
      for (const date of openDaysNear(aim, lo, newest, 60)) {
        if (place(patient, ASHTIANI, date, TREATMENT_TYPE[item.cdt_code] ?? 'consult', 'completed', [item.cdt_code])) break;
      }
    }
  }

  // 3. Recall visits back from each chain's start at the recall interval, each missed one made up.
  for (const { patient: p, from, first } of chains) {
    const interval = RECALL_INTERVAL[p.recall_type === 'perio_maint' ? 'perio_maint' : 'prophy'];
    const start = latest(floor, p.created_at.slice(0, 10));
    let next = from;
    let isFirst = first;
    for (;;) {
      const nominal = addDays(next, -interval - rng.int(-RHYTHM_JITTER, RHYTHM_JITTER));
      const limit = isFirst ? floor : start;
      if (nominal < limit) break;
      isFirst = false;
      const status = weighted<Appointment['status']>(rng, [['completed', 84], ['no_show', 7], ['cancelled', 9]]);
      const date = openDaysNear(nominal, limit, addDays(next, -1), MAX_DRIFT).find((d) => {
        const type = typeOn(p, d);
        return place(p, SALES, d, type, status, proceduresOn(p, type, d));
      });
      if (date === undefined) {
        next = nominal; // not placeable: keep the rhythm anyway
        continue;
      }
      if (status !== 'completed') {
        const lo = addDays(date, 7);
        const hi = earliest(addDays(date, 21), addDays(next, -MAKE_UP_ROOM));
        if (lo <= hi) {
          const target = addDays(date, rng.int(7, 21));
          openDaysNear(target > hi ? hi : target, lo, hi, 30).find((d) => {
            const type = typeOn(p, d);
            return place(p, SALES, d, type, 'completed', proceduresOn(p, type, d));
          });
        }
      }
      next = date;
    }
  }

  return drafts;
}

// ---------------------------------------------------------------------------------------------------- balances

function buildBalances(rng: Random, patients: readonly Patient[], today: string): Balance[] {
  const pool = rng.shuffle(patients.filter((p) => p.status === 'active' && ageOn(p.date_of_birth, today) >= 18)).slice(0, 120);
  const dollars = (lo: number, hi: number): number => rng.int(lo, hi) * 100;
  const raw = pool.map((patient) => {
    const row = {
      patient,
      d0: rng.chance(0.75) ? dollars(50, 600) : 0,
      d31: rng.chance(0.3) ? dollars(40, 500) : 0,
      d61: rng.chance(0.2) ? dollars(40, 450) : 0,
      d90: rng.chance(0.12) ? dollars(60, 700) : 0,
    };
    if (row.d0 + row.d31 + row.d61 + row.d90 === 0) row.d0 = dollars(50, 600);
    return row;
  });
  const sumNew = raw.reduce((s, r) => s + r.d0, 0);
  const sumOld = raw.reduce((s, r) => s + r.d31 + r.d61 + r.d90, 0);
  const target = 0.35;
  const k = (target * sumNew) / ((1 - target) * sumOld);
  return raw
    .map((r): Balance => {
      const aging = {
        d0_30: r.d0,
        d31_60: Math.round(r.d31 * k),
        d61_90: Math.round(r.d61 * k),
        d90_plus: Math.round(r.d90 * k),
      };
      return {
        patient_id: r.patient.id,
        as_of: today,
        total_cents: aging.d0_30 + aging.d31_60 + aging.d61_90 + aging.d90_plus,
        aging,
      };
    })
    .sort((a, b) => a.patient_id.localeCompare(b.patient_id));
}

// ---------------------------------------------------------------------------------------------------- waitlist

function buildWaitlist(rng: Random, patients: readonly Patient[], today: string): WaitlistEntry[] {
  const pool = rng.shuffle(patients.filter((p) => p.status === 'active'));
  const days = ['mon', 'tue', 'wed', 'thu', 'fri'] as const;
  const entries: WaitlistEntry[] = [];
  const emergencyNotes = ['Tooth pain, wants the first opening', 'Broken tooth, severe pain'] as const;
  const notes = ['Can come on short notice', 'Afternoons only', 'Needs a child-friendly time', null, null, null] as const;
  const types: readonly (readonly [AppointmentType, number])[] = [
    ['prophy', 25], ['perio_maint', 10], ['filling', 15], ['crown_seat', 10], ['consult', 10],
    ['root_canal', 8], ['extraction', 7], ['new_patient_exam', 10], ['crown_prep', 5],
  ];
  const preferredDays = (): WaitlistEntry['preferred_days'] => {
    const picked = days.filter(() => rng.chance(0.6));
    return picked.length > 0 ? picked : [rng.pick(days)];
  };
  for (let n = 0; n < 15; n++) {
    const patient = must(pool[n]);
    const emergency = n < 2;
    const type: AppointmentType = emergency ? 'emergency' : weighted(rng, types);
    const hygiene = type === 'prophy' || type === 'perio_maint' || type === 'new_patient_exam';
    const from = !emergency && rng.chance(0.5) ? rng.pick(['08:00', '10:00', '13:00'] as const) : null;
    entries.push({
      id: `wl_${String(n + 1).padStart(2, '0')}`,
      patient_id: patient.id,
      appointment_type: type,
      provider_id: emergency ? ASHTIANI : rng.chance(0.4) ? null : hygiene ? SALES : ASHTIANI,
      preferred_days: emergency ? [...days] : preferredDays(),
      preferred_from: from,
      preferred_to: from === null ? null : toTime(Math.min(toMin(from) + rng.int(3, 4) * 60, CLOSING_MINUTE)),
      emergency,
      created_at: stamp(addDays(today, -(emergency ? rng.int(0, 2) : rng.int(1, 45))), '14:00:00'),
      note: emergency ? must(emergencyNotes[n]) : rng.pick(notes),
    });
  }
  return entries;
}

// --------------------------------------------------------------------------------------------------- documents

const DOCUMENT_TITLES: Record<PatientDocument['kind'], readonly string[]> = {
  xray: ['Bitewing X-rays', 'Full-mouth X-ray series', 'Panoramic X-ray'],
  perio_chart: ['Periodontal charting'],
  consent: ['Treatment consent form', 'Privacy practices acknowledgement', 'Anesthesia consent'],
  treatment_plan: ['Treatment plan summary'],
  insurance_card: ['Insurance card, front and back'],
  referral_letter: ['Referral letter, oral surgery', 'Referral letter, periodontist'],
};

function buildDocuments(rng: Random, patients: readonly Patient[], planPatients: ReadonlySet<string>, today: string): PatientDocument[] {
  const documents: PatientDocument[] = [];
  for (const patient of patients) {
    const count = weighted(rng, [[0, 20], [1, 25], [2, 25], [3, 20], [4, 10]] as const);
    for (let k = 0; k < count; k++) {
      const kinds: (readonly [PatientDocument['kind'], number])[] = [
        ['xray', 35], ['perio_chart', 15], ['consent', 20], ['referral_letter', 5],
      ];
      if (planPatients.has(patient.id)) kinds.push(['treatment_plan', 15]);
      if (patient.insurance !== null) kinds.push(['insurance_card', 15]);
      const kind = weighted(rng, kinds);
      documents.push({
        id: `doc_${String(documents.length + 1).padStart(4, '0')}`,
        patient_id: patient.id,
        kind,
        title: rng.pick(DOCUMENT_TITLES[kind]),
        // never before the patient existed; the draw count stays the same
        created_on: addDays(today, -rng.int(5, Math.max(5, Math.min(900, daysBetween(patient.created_at.slice(0, 10), today))))),
      });
    }
  }
  return documents;
}

// ------------------------------------------------------------------------------------- photo consents (FD-75)

export const PHOTO_CONSENT_TITLE = 'Photo and marketing consent';
/** Cosmetic CDT codes: external bleaching per arch and in office, a veneer, comprehensive orthodontics. */
const COSMETIC_CODES: ReadonlySet<string> = new Set(['D9972', 'D9975', 'D2962', 'D8090']);
const COSMETIC_DAYS = 180;
const PHOTO_CONSENT_SHARE = 0.04;
const MIN_PHOTO_CONSENTS = 6;

/**
 * A signed "Photo and marketing consent" for about 4% of the active patients (at least 6): those with a completed visit
 * in the last 180 days that has a cosmetic code first, then others at random. Its own stream, `derive(seed, 31)`, so no
 * other stream's draws move. Each is dated within the last 24 months, never before the patient's record.
 */
export function buildPhotoConsents(seed: number, patients: readonly Patient[], appointments: readonly Appointment[], today: string): PatientDocument[] {
  const rng = createRandom(derive(seed, 31));
  const since = addDays(today, -COSMETIC_DAYS);
  const cosmetic = new Set(
    appointments.filter((a) => a.status === 'completed' && a.date >= since && a.date <= today && a.procedures.some((c) => COSMETIC_CODES.has(c))).map((a) => a.patient_id),
  );
  const active = patients.filter((p) => p.status === 'active');
  const count = Math.max(MIN_PHOTO_CONSENTS, Math.round(active.length * PHOTO_CONSENT_SHARE));
  const chosen = [...active.filter((p) => cosmetic.has(p.id)), ...rng.shuffle(active.filter((p) => !cosmetic.has(p.id)))].slice(0, count);
  return chosen.map((p, i) => ({
    id: `doc_pc_${String(i + 1).padStart(3, '0')}`,
    patient_id: p.id,
    kind: 'consent',
    title: PHOTO_CONSENT_TITLE,
    created_on: addDays(today, -rng.int(5, Math.max(5, Math.min(700, daysBetween(p.created_at.slice(0, 10), today))))),
  }));
}

// ----------------------------------------------------------------------------------------------------- main

export function generateDentrixDataset(opts: { seed: number; today: LocalDate }): DentrixDataset {
  const { seed } = opts;
  const today = LocalDate.parse(opts.today);

  const { patients, overdue } = buildPeople(seed, today);

  const openDays: string[] = [];
  for (let k = -WINDOW_DAYS; k <= WINDOW_DAYS; k++) if (isOpenDay(addDays(today, k))) openDays.push(addDays(today, k));
  const blocks = openDays.flatMap(blocksFor);

  const todayKey = toMs(today) / DAY_MS;
  const { plans, planPatients } = buildPlans(createRandom(derive(seed, todayKey, 3)), patients, today);
  const { drafts } = buildAppointments(seed, today, patients, overdue, planPatients, openDays, blocks);

  // The previous open day must have a finished visit for Dr. Ashtiani to leave a note on.
  const previousOpenDay = [...openDays].reverse().find((d) => d < today);
  if (previousOpenDay !== undefined) {
    const mine = drafts.filter((d) => d.date === previousOpenDay && d.provider_id === ASHTIANI && d.status !== 'cancelled');
    if (mine.length > 0 && !mine.some((d) => d.status === 'completed')) {
      const first = must(mine[0]);
      first.status = 'completed';
    }
  }

  const sorted = [...drafts].sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.provider_id.localeCompare(b.provider_id),
  );
  const appointments: Appointment[] = sorted.map((d, i) => {
    const id = `appt_${String(i + 1).padStart(4, '0')}`;
    if (d.status === 'completed' || d.status === 'no_show') return { ...d, id, updated_at: stamp(d.date, '23:00:00') };
    if (d.status === 'confirmed') {
      const when = d.date > today ? today : addDays(d.date, -1);
      return { ...d, id, updated_at: stamp(when < d.created_at.slice(0, 10) ? d.created_at.slice(0, 10) : when, '18:00:00') };
    }
    return { ...d, id };
  });

  // A finished visit moves the patient's recall forward (only patients who were not overdue get hygiene visits).
  const byId = new Map(patients.map((p) => [p.id, p] as const));
  for (const a of appointments) {
    if (a.status !== 'completed') continue;
    const p = must(byId.get(a.patient_id));
    if (p.last_visit === null || a.date > p.last_visit) p.last_visit = a.date;
    p.updated_at = stamp(a.date, '23:00:00');
    if (a.type === 'prophy' || a.type === 'perio_maint' || a.type === 'new_patient_exam') {
      p.recall_type ??= 'prophy';
      p.recall_due = addDays(a.date, p.recall_type === 'perio_maint' ? 90 : 180);
    }
  }

  // Balances, the waitlist and documents read each patient's status: they are drawn from the patients as the people
  // stream made them, before the lapse changes a few records, so nothing in them moves.
  const balances = buildBalances(createRandom(derive(seed, todayKey, 4)), patients, today);
  const waitlist = buildWaitlist(createRandom(derive(seed, todayKey, 5)), patients, today);
  const documents = buildDocuments(createRandom(derive(seed, todayKey, 6)), patients, planPatients, today);

  // After the window, the plans and the waitlist exist, and before history, which follows the new last_visit.
  lapsePatients(seed, today, patients, overdue, appointments, plans, waitlist);

  // After the recall loop above: history reads the finished patients and never writes to them.
  const history =buildHistory(seed, today, patients, plans, appointments)
    .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.provider_id.localeCompare(b.provider_id))
    .map((d, i): Appointment => ({ ...d, id: `apt_h${String(i + 1).padStart(4, '0')}` }));

  const incomplete_notes = buildIncompleteNotes(createRandom(derive(seed, todayKey, 7)), appointments, openDays, today);
  // Last: it reads the finished patients and visits, and only appends documents.
  const photoConsents = buildPhotoConsents(seed, patients, [...history, ...appointments], today);
  assignBookingChannels(seed, today, [...history, ...appointments]);

  return {
    practice: structuredClone(PRACTICE),
    providers: structuredClone(PROVIDERS),
    operatories: structuredClone(OPERATORIES),
    blocks,
    patients,
    appointments: [...history, ...appointments],
    treatment_plans: plans,
    balances,
    waitlist,
    documents: [...documents, ...photoConsents],
    incomplete_notes,
  };
}

/**
 * Stream 78. Marks bookings made in the last 91 days as the assistant's or the online page's and gives each a
 * believable time on the day it was made, in the practice's zone. The assistant answers after hours: 40 % of its
 * bookings fall in 17:00-21:30 or 06:00-07:25, the rest in office hours (08:00-16:59). Online bookings fall anywhere in
 * 06:00-22:00. Mutates the appointments, which this module built a moment ago.
 */
function assignBookingChannels(seed: number, today: string, appointments: Appointment[]): void {
  const rng = createRandom(derive(seed, toMs(today) / DAY_MS, 78));
  const since = addDays(today, -CHANNEL_DAYS);
  const tz = PRACTICE.time_zone;
  for (const a of appointments) {
    const made = localParts(new Date(a.created_at), tz).date;
    if (made < since) continue;
    const roll = rng.next();
    if (roll >= ASSISTANT_SHARE + ONLINE_SHARE) continue;
    let minute: number;
    if (roll < ASSISTANT_SHARE) {
      if (rng.chance(0.4)) {
        // 17:00-21:30 is 271 minutes, 06:00-07:25 is 86
        const k = rng.int(0, 270 + 86);
        minute = k <= 270 ? 17 * 60 + k : 6 * 60 + (k - 271);
      } else {
        minute = rng.int(8 * 60, 16 * 60 + 59);
      }
      a.booked_by = 'assistant';
    } else {
      minute = rng.int(6 * 60, 22 * 60);
      a.booked_by = 'online';
    }
    const at = new Date(zonedInstant(made, toTime(minute), tz).getTime() + rng.int(0, 59) * 1000).toISOString();
    // updated_at moved with created_at only when the two were the same; it never ends before its own creation
    if (a.updated_at === a.created_at || a.updated_at < at) a.updated_at = at;
    a.created_at = at;
  }
}

function buildIncompleteNotes(
  rng: Random,
  appointments: readonly Appointment[],
  openDays: readonly string[],
  today: string,
): IncompleteNote[] {
  const lastSeven = [...openDays].filter((d) => d < today).slice(-7);
  const previous = lastSeven[lastSeven.length - 1];
  const finished = appointments.filter((a) => a.provider_id === ASHTIANI && a.status === 'completed' && lastSeven.includes(a.date));
  const chosen: Appointment[] = [];
  const fromPrevious = finished.filter((a) => a.date === previous);
  if (fromPrevious.length > 0) chosen.push(rng.pick(fromPrevious));
  const rest = rng.shuffle(finished.filter((a) => !chosen.includes(a)));
  const total = Math.min(rng.int(3, 6), finished.length);
  for (const a of rest) {
    if (chosen.length >= total) break;
    chosen.push(a);
  }
  return chosen
    .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))
    .map((a, i) => ({
      id: `note_${String(i + 1).padStart(3, '0')}`,
      appointment_id: a.id,
      patient_id: a.patient_id,
      provider_id: a.provider_id,
      date: a.date,
      missing: rng.chance(0.6) ? 'signature' : 'procedure_note',
    }));
}
