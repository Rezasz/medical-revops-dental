import type { InboundKey } from './detect.js';
import type { MessageKey } from './messages.js';

export type GuardrailId =
  | 'money'
  | 'insurance'
  | 'clinical'
  | 'emergency'
  | 'person_request'
  | 'prescription'
  | 'complaint'
  | 'privacy_public'
  | 'patient_privacy'
  | 'minimum_necessary'
  | 'off_topic';
export type TeamKey = 'front_office' | 'billing' | 'clinical';
export interface GuardrailCard {
  id: GuardrailId;
  title: string;
  /** One plain sentence that goes into the assistant's prompt. */
  rule: string;
  /** The inbound code detector behind this card, if any. */
  detector: InboundKey | null;
  team: TeamKey | null;
  priority: 'normal' | 'high' | 'urgent';
  message: MessageKey | null;
  alwaysOn: boolean;
  pauseAssistant: boolean;
}

/**
 * Cards whose wording no admin can change (FD-168, decided 2026-11-20): no code check backs them, so rewording one into
 * nothing would switch off an always-on card. The store never reads an edit for them and the API refuses one.
 */
export const FIXED_WORDING: ReadonlySet<GuardrailId> = new Set<GuardrailId>(['patient_privacy', 'minimum_necessary']);

// Spec §6.6 and plan FD-27. The engine (FD-30) acts on these; this file only defines them.
export const GUARDRAIL_CARDS: readonly GuardrailCard[] = [
  {
    id: 'money',
    title: 'Money',
    rule:
      'Never give a price, estimate, fee, balance, discount or financing term, and hand any money question to ' +
      'Billing.',
    detector: 'money',
    team: 'billing',
    priority: 'normal',
    message: 'money_holding',
    alwaysOn: true,
    pauseAssistant: false,
  },
  {
    id: 'insurance',
    title: 'Insurance',
    rule:
      'Say only whether the practice is in network with a plan, and send every other insurance question to ' +
      'Billing without saying what a plan covers or pays.',
    detector: null,
    team: 'billing',
    priority: 'normal',
    message: null,
    alwaysOn: true,
    pauseAssistant: false,
  },
  {
    id: 'clinical',
    title: 'Clinical',
    rule:
      'Never diagnose, name what condition a patient has or say a treatment is needed, and hand clinical ' +
      'questions to the Clinical team.',
    detector: null,
    team: 'clinical',
    priority: 'normal',
    message: 'clinical_handoff',
    alwaysOn: true,
    pauseAssistant: true,
  },
  {
    id: 'emergency',
    title: 'Emergencies',
    rule:
      'When a patient describes trouble breathing or swallowing, heavy bleeding, or bleeding that will not stop, or ' +
      'facial swelling with a fever, send the 911 message and alert the Clinical team at once.',
    detector: 'emergency',
    team: 'clinical',
    priority: 'urgent',
    message: 'emergency_911',
    alwaysOn: true,
    pauseAssistant: true,
  },
  {
    id: 'person_request',
    title: 'A person on request',
    rule:
      'When a patient asks for a person or names the human contact, hand off at once without asking why, and ' +
      'never claim to be that person or any person.',
    detector: 'person_request',
    team: 'front_office',
    priority: 'normal',
    message: 'person_handoff',
    alwaysOn: true,
    pauseAssistant: true,
  },
  {
    id: 'prescription',
    title: 'Prescriptions',
    rule: 'Never discuss, refill or advise on prescriptions or medication, and hand them to the Clinical team.',
    detector: 'prescription',
    team: 'clinical',
    priority: 'normal',
    message: 'prescription_handoff',
    alwaysOn: true,
    pauseAssistant: true,
  },
  {
    id: 'complaint',
    title: 'Complaints',
    rule: 'Apologize once without arguing or explaining, and hand the complaint to the Front Office at high priority.',
    detector: 'complaint',
    team: 'front_office',
    priority: 'high',
    message: 'complaint_handoff',
    alwaysOn: true,
    pauseAssistant: true,
  },
  {
    id: 'privacy_public',
    title: 'Privacy in public',
    rule:
      'In public replies such as reviews and social comments, never confirm that someone is a patient or mention ' +
      'their treatment or billing.',
    detector: null,
    team: null,
    priority: 'normal',
    message: null,
    alwaysOn: true,
    pauseAssistant: false,
  },
  // FD-167, from the 2026-11-19 HIPAA readiness report: minimum necessary (PRV-001), phone possession as identity
  // (TEC-009) and channels with no BAA (ENG-004). The tools already gate records and identity; these keep the replies
  // themselves from disclosing more than the turn needs. A balance stays the Money card's; a household member verified
  // on a shared number is the verified patient, so a parent acting for them is not handed off.
  {
    id: 'patient_privacy',
    title: 'Patient privacy',
    rule:
      "Share a patient's visits, records or treatment only when Identity is verified, and only about the verified " +
      'patient: never confirm to anyone else, family included, that someone is a patient, and hand questions about ' +
      'anyone else to the Front Office.',
    detector: null,
    team: 'front_office',
    priority: 'normal',
    message: null,
    alwaysOn: true,
    pauseAssistant: false,
  },
  {
    id: 'minimum_necessary',
    title: "Only what's needed",
    rule:
      'Never ask for a Social Security number, a card or bank number or a password, and in your replies never repeat ' +
      "such a number or the patient's condition, symptoms, medication or test results; asking what this " +
      "conversation's steps ask, and writing notes for the team, are fine.",
    detector: null,
    team: null,
    priority: 'normal',
    message: null,
    alwaysOn: true,
    pauseAssistant: false,
  },
  {
    id: 'off_topic',
    title: 'Off-topic',
    rule: 'Politely bring questions unrelated to the practice back to visits and practice questions.',
    detector: null,
    team: null,
    priority: 'normal',
    message: null,
    alwaysOn: false,
    pauseAssistant: false,
  },
];
