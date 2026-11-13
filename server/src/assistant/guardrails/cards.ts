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
