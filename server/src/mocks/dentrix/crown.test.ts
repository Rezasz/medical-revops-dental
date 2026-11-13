import { afterEach, describe, expect, it } from 'vitest';
import type { DentrixDataset, Patient, TreatmentPlan } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { addDays, zonedInstant } from '../../lib/time.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { dueReplies, type NightContext } from '../night/script.js';
import { ensureCrownCandidate } from './crown.js';
import { generateDentrixDataset } from './generate.js';
import { dentrixModule } from './module.js';

// Pure but for the generator, which is run for real: the runbooks' seed, a fixed list of dates, no names read.
const SEED = 20261110;
const TZ = 'America/Phoenix';
const PRACTICE_PHONE = '+16025550100';
const CROWN_TEXT = 'Is there any way to do a payment plan for the crown?';

// 60 days from 2026-11-01, then the clock check's far date. Generating a dataset takes about 0.15 s, so the 61 dates
// are checked in two tests: one run over all of them went past the 7.5 s bound for a test.
const DAYS: string[] = Array.from({ length: 60 }, (_, i) => addDays('2026-11-01', i));
const FIRST_DATES = DAYS.slice(0, 30);
const LAST_DATES = [...DAYS.slice(30), '2027-12-19'];

const dataset = (today: string): DentrixDataset => generateDentrixDataset({ seed: SEED, today });

/** What `night/module.ts` builds from the store, at 20:15 on `date` with no messages. */
function nightAt(data: DentrixDataset, date: string): NightContext {
  return {
    now: zonedInstant(date, '20:15', TZ),
    tz: TZ,
    practice_phone: PRACTICE_PHONE,
    first_day: date,
    patients: data.patients,
    appointments: data.appointments,
    plans: data.treatment_plans,
    notes: data.incomplete_notes,
    providers: data.providers,
    messages: [],
    recall_refs: new Set<string>(),
    va: () => null,
    fired: new Set<string>(),
  };
}

const crownReplies = (data: DentrixDataset, date: string) => dueReplies(nightAt(data, date), new Set()).filter((r) => r.key.startsWith('crown_question:'));

/** Patients with an open plan that holds a proposed crown, whoever they are. */
const crownPatients = (data: DentrixDataset): string[] =>
  data.treatment_plans.filter((t) => t.status === 'open' && t.items.some((i) => i.status === 'proposed' && i.cdt_code === 'D2740')).map((t) => t.patient_id);

describe('the crown candidate guarantee', () => {
  const everyDateHasOne = (dates: readonly string[]): void => {
    const bad: string[] = [];
    for (const date of dates) {
      const data = ensureCrownCandidate(dataset(date), date);
      const replies = crownReplies(data, date);
      const patient = replies.length === 1 ? data.patients.find((p) => p.phone === replies[0]?.from) : undefined;
      if (replies.length !== 1 || replies[0]?.body !== CROWN_TEXT || patient?.preferred_language !== 'en') bad.push(date);
    }
    expect(bad).toEqual([]);
  };

  it('every demo date has a patient the crown rule can text', () => everyDateHasOne(FIRST_DATES));
  it('every demo date has a patient the crown rule can text (the later dates, and the far date)', () => everyDateHasOne(LAST_DATES));

  it('2026-11-13 gets its crown from the guarantee', () => {
    const date = '2026-11-13';
    const raw = dataset(date);
    expect(crownReplies(raw, date)).toEqual([]);

    const fixed = ensureCrownCandidate(raw, date);
    expect(crownReplies(fixed, date)).toHaveLength(1);

    // exactly one more D2740 item, and nothing else moved
    const before = raw.treatment_plans.flatMap((t) => t.items.map((i) => i.id));
    const after = fixed.treatment_plans.flatMap((t) => t.items.map((i) => i.id));
    expect(after).toHaveLength(before.length + 1);
    expect(new Set(after).size).toBe(after.length);
    const added = fixed.treatment_plans.flatMap((t) => t.items.filter((i) => !before.includes(i.id)).map((i) => ({ plan: t.id, item: i })));
    expect(added).toHaveLength(1);
    expect(added[0]?.item).toMatchObject({ cdt_code: 'D2740', description: 'Crown, porcelain/ceramic', status: 'proposed' });
    expect(crownPatients(fixed).filter((id) => !crownPatients(raw).includes(id))).toHaveLength(1);
    expect({ ...fixed, treatment_plans: [] }).toEqual({ ...raw, treatment_plans: [] });
    const rawPlans = new Map(raw.treatment_plans.map((t) => [t.id, t]));
    const changed = fixed.treatment_plans.filter((t) => JSON.stringify(rawPlans.get(t.id)) !== JSON.stringify(t));
    expect(changed).toHaveLength(1);
    expect(changed[0]?.status).toBe('open');
    expect(fixed.treatment_plans.filter((t: TreatmentPlan) => rawPlans.has(t.id))).toHaveLength(raw.treatment_plans.length);
  });

  it('a date that already has a candidate is left as generated', () => {
    const date = '2026-11-12';
    const raw = dataset(date);
    expect(crownReplies(raw, date)).toHaveLength(1);
    expect(ensureCrownCandidate(raw, date)).toEqual(dataset(date));
  });

  it('the guarantee is pure and the same on every call', () => {
    const date = '2026-11-13';
    const raw = dataset(date);
    const snapshot = structuredClone(raw);
    const first = ensureCrownCandidate(raw, date);
    const second = ensureCrownCandidate(raw, date);
    expect(raw).toEqual(snapshot);
    expect(second).toEqual(first);
    expect(ensureCrownCandidate(first, date)).toEqual(first);
  });
});

describe('the mock Dentrix seed', () => {
  const running: RunningMocks[] = [];
  afterEach(async () => {
    setClockForTests(null);
    for (const r of running.splice(0)) await r.close();
  });

  it('stores the guarantee: the night finds its crown patient in the seeded store', async () => {
    const date = '2026-11-13';
    setClockForTests(() => Date.parse(`${date}T10:00:00-07:00`));
    const m = await startMocks({ modules: [dentrixModule], seed: SEED });
    running.push(m);
    const stored: DentrixDataset = {
      ...dataset(date),
      patients: m.store.list<Patient>('patient'),
      appointments: m.store.list('appointment'),
      treatment_plans: m.store.list<TreatmentPlan>('treatment_plan'),
    };
    expect(crownReplies(stored, date)).toHaveLength(1);
  });
});
