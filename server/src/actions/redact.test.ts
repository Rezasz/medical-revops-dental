import { describe, expect, it } from 'vitest';
import type { ToolOutput } from '../connectors/roles.js';
import type { Appointment, Balance, Patient, TreatmentPlan } from '../integrations/contracts/pms.js';
import { maskArgs, overviewForModel } from './redact.js';

const AT = '2026-11-10T17:00:00.000Z';
// An invented patient with every kind of detail the model must not see.
const patient: Patient = {
  id: 'pat_r1',
  first_name: 'Wrenna',
  last_name: 'Calloway',
  date_of_birth: '1981-03-09',
  phone: '+16025550177',
  email: 'wrenna.calloway@example.com',
  household_id: 'hh_900',
  preferred_channel: 'whatsapp',
  preferred_language: 'en',
  contact_prefs: { sms: true, email: true, phone: false },
  insurance: { carrier: 'Saguaro Mutual', plan_type: 'hmo', member_id_last4: '9921' },
  recall_type: 'perio_maint',
  recall_due: '2027-02-01',
  last_visit: '2026-08-01',
  medical_alert: true,
  status: 'active',
  created_at: AT,
  updated_at: AT,
};
const visit = (over: Partial<Appointment>): Appointment => ({
  id: 'appt_r1',
  patient_id: patient.id,
  provider_id: 'prov_d9',
  operatory_id: 'op_1',
  date: '2026-11-17',
  start: '13:00',
  end: '14:30',
  type: 'crown_prep',
  procedures: ['D2740'],
  status: 'confirmed',
  booked_by: 'staff',
  note: 'Pre-medicate: heart valve',
  created_at: AT,
  updated_at: AT,
  ...over,
});
const plans: TreatmentPlan[] = [
  {
    id: 'tp_r1',
    patient_id: patient.id,
    created_on: '2026-08-01',
    status: 'open',
    items: [
      { id: 'ti_1', cdt_code: 'D2740', description: 'Crown, lower right', tooth: '30', priority: 'A', fee_cents: 131_500, status: 'proposed' },
      { id: 'ti_2', cdt_code: 'D1110', description: 'Cleaning done', tooth: null, priority: 'C', fee_cents: 9_900, status: 'completed' },
      { id: 'ti_3', cdt_code: 'D0330', description: 'Panoramic image', tooth: null, priority: 'B', fee_cents: 12_000, status: 'declined' },
    ],
  },
];
const balance: Balance = { patient_id: patient.id, as_of: '2026-11-10', total_cents: 7_725, aging: { d0_30: 0, d31_60: 7_725, d61_90: 0, d90_plus: 0 } };
const overview = (over: Partial<ToolOutput<'pms', 'get_patient_overview'>> = {}): ToolOutput<'pms', 'get_patient_overview'> => ({
  patient,
  upcoming: [visit({})],
  recent: [visit({ id: 'appt_r0', date: '2026-08-01', status: 'completed', note: 'Gag reflex' })],
  open_plans: plans,
  balance,
  waitlist: [],
  documents_count: 4,
  ...over,
});

describe('redaction', () => {
  it('the model sees descriptions, labels and booleans: no amount, note, alert detail or contact detail', () => {
    const seen = overviewForModel(overview(), { plans, balance, providerNames: { prov_d9: 'Dr. Vale' } });
    expect(seen).toEqual({
      first_name: 'Wrenna',
      upcoming: [{ appointment_id: 'appt_r1', label: 'Tue, Nov 17 at 1:00 PM with Dr. Vale', type: 'Crown preparation', status: 'confirmed' }],
      last_visit: '2026-08-01',
      recall: { type: 'Periodontal maintenance', due: '2027-02-01' },
      open_treatment: ['Crown, lower right'],
      insurance: { carrier: 'Saguaro Mutual', plan_type: 'hmo' },
      preferred_channel: 'whatsapp',
      preferred_language: 'en',
      has_balance: true,
      has_medical_alert: true,
    });
    const text = JSON.stringify(seen);
    for (const hidden of ['7725', '77.25', '131500', '1315', 'Pre-medicate', 'Gag', '9921', 'Calloway', '1981', '6025550177', 'wrenna.calloway', 'hh_900', 'D2740']) {
      expect(text, hidden).not.toContain(hidden);
    }
  });

  it('nothing to say is said as nothing', () => {
    const plain = overviewForModel(overview({ patient: { ...patient, insurance: null, recall_type: null, recall_due: null, last_visit: null, medical_alert: false }, upcoming: [] }), {
      plans: [],
      balance: { ...balance, total_cents: 0 },
      providerNames: {},
    });
    expect(plain).toMatchObject({ upcoming: [], recall: null, last_visit: null, insurance: null, open_treatment: [], has_balance: false, has_medical_alert: false });
    expect(overviewForModel(overview(), { plans, balance: null, providerNames: {} }).has_balance).toBe(false);
    // A provider the names do not cover still gets a time; a Spanish speaker gets the Spanish label.
    const es = overviewForModel(overview({ patient: { ...patient, preferred_language: 'es' } }), { plans, balance, providerNames: {} });
    expect(es.upcoming[0]?.label).toBe('mar 17 nov a la 1:00 p. m.');
  });

  it("the overview labels visits in the turn's language when one is set, else in the patient's preference", () => {
    const SPANISH = 'mar 17 nov a la 1:00 p. m.';
    const english = overviewForModel(overview(), { plans, balance, providerNames: {} }).upcoming[0]?.label;
    expect(english).not.toBe(SPANISH);
    // An English-preferring patient on a Spanish turn, and a Spanish-preferring one on an English turn.
    expect(overviewForModel(overview(), { plans, balance, providerNames: {}, lang: 'es' }).upcoming[0]?.label).toBe(SPANISH);
    const es = overview({ patient: { ...patient, preferred_language: 'es' } });
    expect(overviewForModel(es, { plans, balance, providerNames: {}, lang: 'en' }).upcoming[0]?.label).toBe(english);
    expect(overviewForModel(es, { plans, balance, providerNames: {} }).upcoming[0]?.label).toBe(SPANISH);
  });

  it('trace arguments keep keys and ids, and mask what identifies a person', () => {
    expect(
      maskArgs('register_new_patient', { first_name: 'Wrenna', last_name: 'Calloway', date_of_birth: '1981-03-09', email: 'wrenna.calloway@example.com' }),
    ).toEqual({ first_name: 'W…', last_name: 'C…', date_of_birth: '••••-••-••', email: 'w…@example.com' });
    expect(maskArgs('text_number_on_file', { phone: '+16025550177' })).toEqual({ phone: '0177' });
    expect(maskArgs('hand_off', { team: 'billing', summary: 'Asked about a refund', priority: 'high' })).toEqual({ team: 'billing', summary: 20, priority: 'high' });
    expect(maskArgs('find_slots', { type: 'prophy', from: '2026-11-10', prefer: { days: ['mon'], from: '09:00' }, exclude_slot_ids: ['a.b'] })).toEqual({
      type: 'prophy',
      from: '2026-11-10',
      prefer: { days: ['mon'], from: '09:00' },
      exclude_slot_ids: ['a.b'],
    });
    // Anything not known to be safe is its length or its kind, never its value; keys the action does not have are
    // counted, never named.
    expect(maskArgs('add_note', { body: 'Call after 5', extra: { nested: 'Wrenna' }, n: 4 })).toEqual({ body: 12, '(other keys)': 2 });
    expect(maskArgs('add_note', 'Wrenna Calloway')).toBe(15);
    expect(maskArgs('add_note', null)).toBeNull();
    expect(maskArgs('add_note', ['Wrenna'])).toBe('array');
    expect(maskArgs('verify_identity', { first_name: '', email: 'not-an-email' })).toEqual({ first_name: '', '(other keys)': 1 });
    expect(maskArgs('unknown', { 'Wrenna Calloway': 1 })).toEqual({ '(other keys)': 1 });
  });
});
