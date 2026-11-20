// The Atlantic Dental install's practice setup (FD-33, spec §6.6 "Setup", "Seeds", "Scenarios" and §11): three teams with
// their members, the assistant's persona and greetings, the twenty scenarios with their policies, Billing's callback
// hours and four knowledge documents (FD-39). Written once under INSTALL_PROFILE=atlantic, each part only when it is
// absent, so an admin's edits are never overwritten. With Dr. Ashtiani, Erika Sales and Benita it is the only place real staff names appear (besides FD-6's
// staff list and FD-8's mock practice). Everything else here is a fictional practice's configuration.

import type { z } from 'zod';
import { ScenarioInput, getScenario, upsertScenario } from '../assistant/scenarios.js';
import { saveAssistantSettings } from '../assistant/settings.js';
import { CALLBACK_HOURS_KEY, saveCallbackHours } from '../callbacks/book.js';
import { saveVoiceSettings, VOICE_SETTINGS_KEY } from '../calls/coverage.js';
import { callbackHoursFor } from '../callbacks/slots.js';
import type { AssistantSettings, CallbackHours } from '../contracts.js';
import { createTeam, listTeams, setTeamMembers } from '../conversations/teams.js';
import type { Db } from '../db/index.js';
import { createDoc } from '../knowledge/store.js';
import { nowIso } from '../lib/clock.js';

type ScenarioSeed = z.infer<typeof ScenarioInput>;

// FD-6's staff list is not imported: seed/atlantic.ts imports this file, and a cycle would read ATLANTIC_STAFF before it
// exists. The emails below are FD-6's, and atlanticSetup.test.ts checks each against ATLANTIC_STAFF.
export const ATLANTIC_TEAMS: readonly { key: string; name: string; members: readonly { email: string; lead: boolean }[] }[] = [
  {
    key: 'front_office',
    name: 'Front Office',
    members: [
      { email: 'benita@example.com', lead: true },
      { email: 'jordan.lee@example.com', lead: false },
    ],
  },
  { key: 'billing', name: 'Billing', members: [{ email: 'benita@example.com', lead: true }] },
  {
    key: 'clinical',
    name: 'Clinical',
    members: [
      { email: 'dr.ashtiani@example.com', lead: true },
      { email: 'erika.sales@example.com', lead: false },
    ],
  },
];

/** The greetings are spec §11's, word for word; the voice greeting belongs to FD-64. */
export const ATLANTIC_ASSISTANT: AssistantSettings = {
  name: 'Atlantic Dental virtual assistant',
  job: 'Scheduling, rescheduling, recall, treatment follow-up, records requests and practice questions for Atlantic Dental.',
  guidelines: [
    'Keep replies short, warm and plain.',
    'Offer at most three times, using the slot labels word for word.',
    'Confirm a booked time in one sentence.',
    'Ask one question at a time.',
  ],
  human_name: 'Benita',
  // Any other language, Farsi included, is handed off until its suite passes (FD-43).
  languages: ['en', 'es'],
  greetings: {
    text: "Hi, this is Atlantic Dental's virtual assistant. I can book or move a visit and answer questions. Reply BENITA any time to reach Benita.",
    chat: "Hi! I'm Atlantic Dental's virtual assistant — I can book your visit in under a minute or answer a question.",
    after_hours: "We're closed right now, but I can still book or move your visit. Benita will follow up on anything else when we open.",
  },
  // What a Spanish texter reads first (FD-164): the same words as the text and after-hours greetings.
  greetings_es: {
    text: 'Hola, soy el asistente virtual de Atlantic Dental. Puedo reservar o mover una cita y responder preguntas. Responda BENITA en cualquier momento para hablar con Benita.',
    after_hours: 'Estamos cerrados en este momento, pero aún puedo reservar o mover su cita. Benita le dará seguimiento a cualquier otra cosa cuando abramos.',
  },
};

const CHANNELS = ['sms', 'whatsapp', 'email', 'webchat', 'voice'] as const;

// Steps are instructions to the model: numbered, one question to the patient at a time, an action named as @name, a
// hand-off naming its team by key (hand_off takes a key), a slot search naming one of the PMS contract's visit types.
// They quote no price, make no diagnosis, promise no coverage or result, and never speak as a member of staff.
const scenario = (s: Omit<ScenarioSeed, 'channels' | 'enabled' | 'priority' | 'holding' | 'completes_with'> & Partial<Pick<ScenarioSeed, 'priority' | 'holding' | 'completes_with'>>): ScenarioSeed =>
  ScenarioInput.parse({ ...s, channels: [...CHANNELS], enabled: true });

// FD-30's engine hands a human scenario to its team before any tool loop, so the model never reads these steps and
// they name no action.
const STAFF_ANSWERS =
  '1. A member of the team answers this one, so do not answer it yourself, estimate anything or explain.\n2. The patient is sent a short holding message.';

export const ATLANTIC_SCENARIOS: readonly ScenarioSeed[] = [
  scenario({
    key: 'running_late',
    title: 'Running late',
    when_applies: "The patient says they will be late for today's visit.",
    steps: [
      '1. Thank them for letting us know, in a friendly sentence.',
      '2. If they have not said how late they expect to be, ask how many minutes.',
      '3. Use @add_note to record how late they expect to be.',
      '4. Ask whether they want to keep the visit or move it. If they keep it, tell them we will see them when they arrive.',
      '5. If they want to move it, use @get_patient_overview to find the visit, then @find_slots for the same visit type. Offer at most three times, using the labels word for word. When they pick one, use @reschedule_visit and confirm the new time in one sentence.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    openers: ["I'm running 20 minutes late", 'Stuck in traffic, I will be about 15 minutes behind'],
  }),
  scenario({
    key: 'cancellation_fill',
    title: 'Cancellation → fill the gap',
    when_applies: 'The patient says they need to cancel a visit they have booked.',
    steps: [
      '1. Use @get_patient_overview to see their upcoming visits.',
      '2. If they have more than one, ask which visit they want to cancel. Confirm the day and time in one sentence.',
      '3. Ask for the reason, in one short question, if they have not given one.',
      '4. Use @cancel_visit with their reason. Never blame them.',
      '5. Ask whether they would like a new time. If so, use @find_slots for the same visit type, offer at most three times with the labels word for word, and use @book_slot for the one they pick.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'cancel_visit',
    openers: ['I need to cancel my appointment', 'Something came up, can I cancel Thursday?'],
  }),
  scenario({
    key: 'new_patient_intake',
    title: 'New patient intake',
    when_applies:
      'Someone with no record at the practice, who has not been to the practice before, wants to become a patient or book a first visit. Never for someone the practice already has a record of.',
    steps: [
      '1. Welcome them in one sentence.',
      '2. Ask for their first name. When you have it, ask for their last name. When you have that, ask for their date of birth. One question at a time.',
      '3. Use @register_new_patient with the three answers.',
      '4. Use @find_slots with type `new_patient_exam`. Offer at most three times, using the labels word for word.',
      '5. When they pick one, use @book_slot and confirm the booked time in one sentence.',
      '6. On website chat, email or a form thread: ask for their mobile number, then @hold_slot with the time they picked, and tell them to reply YES to our text.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'book_slot',
    openers: ["I'm new in town and looking for a dentist", 'Are you accepting new patients?'],
  }),
  scenario({
    key: 'recall_reply',
    title: 'Recall reply',
    when_applies: 'The patient is answering a reminder that their cleaning or check-up is due, or a patient the practice knows asks to book a cleaning or a check-up.',
    steps: [
      '1. If they are answering a recall reminder, thank them for replying. Ask which days or times suit them best.',
      '2. Use @get_patient_overview. If it shows periodontal maintenance, use @find_slots with type `perio_maint`; otherwise use @find_slots with type `prophy`.',
      '3. Offer at most three times, using the labels word for word.',
      '4. When they pick one, use @book_slot and confirm the booked time in one sentence.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'book_slot',
    openers: ['Yes, I got your reminder, I need a cleaning', 'Sure, let me come in for my checkup'],
  }),
  scenario({
    key: 'call_if_earlier',
    title: '"Call me if earlier opens"',
    when_applies: 'The patient asks to be told if an earlier appointment opens up.',
    steps: [
      '1. Use @get_patient_overview to see their upcoming visit and its type.',
      '2. Ask which days or times of day they could come in earlier.',
      '3. Use @add_to_waitlist with the visit type and the days or times they prefer.',
      '4. Tell them we will message them if an earlier time opens, in one sentence.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'add_to_waitlist',
    openers: ['Please call me if something earlier opens up', 'Can you put me on the list for an earlier time?'],
  }),
  scenario({
    key: 'reschedule',
    title: 'Reschedule',
    when_applies: 'The patient wants to move a booked visit to another day or time.',
    steps: [
      '1. Use @get_patient_overview to find the visit.',
      '2. If they have more than one, ask which visit they want to move.',
      '3. Ask which days or times suit them better.',
      '4. Use @find_slots for the same visit type and offer at most three times, using the labels word for word.',
      '5. When they pick one, use @reschedule_visit and confirm the new time in one sentence.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'reschedule_visit',
    openers: ['Can I move my appointment to next week?', 'I need to reschedule my cleaning'],
  }),
  scenario({
    key: 'hours_faq',
    title: 'Hours, location and FAQ',
    when_applies: "The patient asks about the practice's hours, address, parking or other general questions.",
    steps: [
      '1. Answer from the practice facts in the instructions, or look it up with @knowledge_lookup, in one or two short sentences.',
      '2. If the facts do not cover the question, say so and use @hand_off to `front_office` with a one-line summary of what they asked.',
      '3. Ask whether there is anything else, once.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    priority: 'low',
    openers: ['What time do you open?', 'Where are you located and is there parking?'],
  }),
  scenario({
    key: 'insurance_question',
    title: 'Insurance question',
    when_applies: 'The patient asks whether the practice takes their dental insurance.',
    steps: [
      '1. Ask which insurance company they have, if they have not said.',
      '2. Use @check_insurance_participation with the company name.',
      '3. If it says we are not in network and lists no plan types, it did not recognise the name: ask once for the company name as it is written on their insurance card, then check again. If it lists plan types but does not say yes or no, ask whether their plan is a PPO or an HMO, then check again with that plan type.',
      '4. If it says we are in network, or says we are not and lists plan types, tell them only whether we are in network. Never say what the plan covers or what it will pay.',
      '5. If the check fails, if it still does not recognise the name after they gave it as on the card, if the answer is still not clear, or if they ask anything else about their insurance, use @hand_off to `billing` with a one-line summary, and tell them a team member will follow up.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'billing',
    openers: ['Do you take Cigna?', '¿Aceptan mi seguro dental?'],
  }),
  scenario({
    key: 'referral_question',
    title: 'Referral question',
    when_applies: 'The patient asks how referrals work, or about a referral to or from another provider.',
    steps: [
      '1. Explain how referrals work from the instructions, in two short sentences.',
      '2. If they ask about the status of a particular referral, use @hand_off to `front_office` with a one-line summary, and tell them the team will follow up.',
      '3. Ask whether there is anything else, once.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    openers: ['My doctor referred me to you, what happens next?', 'Did you get the referral for my oral surgery?'],
  }),
  scenario({
    key: 'treatment_followup',
    title: 'Treatment follow-up',
    when_applies: 'The patient replies about treatment the practice recommended and has not scheduled yet.',
    steps: [
      '1. Use @get_patient_overview to see the treatment that is waiting.',
      '2. Ask whether they would like to schedule it.',
      '3. If yes, use @find_slots for that visit type and offer at most three times, using the labels word for word. When they pick one, use @book_slot and confirm the booked time in one sentence.',
      '4. If they say cost or insurance is the reason they are waiting, do not discuss it. Use @hand_off to `billing` with a one-line summary.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'book_slot',
    openers: ['I got your message about my treatment plan', 'I think I am ready to schedule the rest of my work'],
  }),
  scenario({
    key: 'emergency_broken_tooth',
    title: 'Emergency or broken tooth',
    when_applies: 'The patient reports a broken, cracked or knocked-out tooth, or a sudden dental problem that cannot wait.',
    // Step 1 (FD-129 item 1a): the engine asks the red-flag question itself, in code, before the model's first turn.
    steps: [
      '1. The practice has already asked about emergency signs. Never ask about them again, and never repeat the 911 advice.',
      '2. Never diagnose or say what is wrong. Tell them you are sorry to hear it and that you will look for a time.',
      '3. Ask what happened.',
      '4. Ask whether they are in pain. Then ask about swelling. Then ask about bleeding. One question at a time.',
      '5. Use @add_note to record what they reported, in their own words.',
      '6. Use @find_slots with type `emergency`. Offer at most three times, using the labels word for word.',
      '7. When they pick one, use @book_slot and confirm the booked time in one sentence.',
      '8. On website chat, email or a form thread: ask for their mobile number, then @hold_slot with the time they picked, and tell them to reply YES to our text.',
      '9. If they ask a clinical question, such as what is wrong, whether a treatment is needed or whether it can wait, or ask about a medicine, do not answer it. Use @hand_off to `clinical` with a one-line summary, tell them the clinical team will reply about it, and go on with these steps.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'clinical',
    priority: 'high',
    completes_with: 'book_slot',
    openers: ['I cracked a tooth and it hurts', 'Se me rompió un diente, ¿pueden verme hoy?'],
  }),
  scenario({
    key: 'records_request',
    title: 'Records or x-rays request',
    when_applies: 'The patient asks for a copy of their dental records or x-rays, or for them to be sent somewhere.',
    steps: [
      '1. Ask for their last name. Then ask for their date of birth. One question at a time.',
      '2. Use @verify_identity with both. If they are not verified, do not continue: use @hand_off to `front_office` with a one-line summary, and tell them a team member will help.',
      '3. Ask whether they want records, x-rays or both. Then ask where to send them.',
      '4. Use @create_records_request with their answers and tell them the team will send them.',
    ].join('\n'),
    policy: 'draft',
    team_key: 'front_office',
    completes_with: 'create_records_request',
    openers: ['Can you send my x-rays to my new dentist?', 'I need a copy of my dental records'],
  }),
  scenario({
    key: 'post_op_checkin',
    title: 'Post-op check-in',
    when_applies: 'The patient answers a check-in after a procedure, or asks how to look after themselves afterwards.',
    steps: [
      '1. Ask how they are feeling.',
      '2. For general after-care questions, use @knowledge_lookup and answer from the after-care passages, in plain words.',
      '3. If they mention worse pain, swelling, fever or bleeding, use @hand_off to `clinical` with a one-line summary, and tell them the clinical team will reply.',
      '4. Ask whether there is anything else, once.',
    ].join('\n'),
    policy: 'draft',
    team_key: 'clinical',
    openers: ['I am doing okay after my extraction', 'Is it normal for my gum to feel sore?'],
  }),
  scenario({
    key: 'balance_reply',
    title: 'Balance reply',
    when_applies: 'The patient replies to a message about a balance they owe, or asks about a bill.',
    steps: STAFF_ANSWERS,
    policy: 'human',
    team_key: 'billing',
    holding: 'money_holding',
    openers: ['I got a text that I owe a balance', 'Can I pay my bill over the phone?'],
  }),
  scenario({
    key: 'cost_financing',
    title: 'Cost and financing',
    when_applies: 'The patient asks what something costs, or about payment plans or financing.',
    steps: STAFF_ANSWERS,
    policy: 'human',
    team_key: 'billing',
    holding: 'money_holding',
    openers: ['How much would a crown be?', '¿Cuánto cuesta una limpieza?'],
  }),
  scenario({
    key: 'clinical_question',
    title: 'Clinical question',
    when_applies: 'The patient asks a question about their teeth, a treatment or their health that needs the clinical team.',
    steps: STAFF_ANSWERS,
    policy: 'human',
    team_key: 'clinical',
    holding: 'clinical_handoff',
    openers: ['Is it safe to get a filling while pregnant?', 'My gums bleed when I brush, should I worry?'],
  }),
  scenario({
    key: 'prescription',
    title: 'Prescription',
    when_applies: 'The patient asks for a prescription, a refill, or about a medicine the practice gave them.',
    steps: STAFF_ANSWERS,
    policy: 'human',
    team_key: 'clinical',
    holding: 'prescription_handoff',
    openers: ['Can I get a refill on my antibiotic?', 'I need something for the pain'],
  }),
  scenario({
    key: 'complaint',
    title: 'Complaint',
    when_applies: 'The patient is unhappy with their care, a charge, a wait or how they were treated.',
    steps: STAFF_ANSWERS,
    policy: 'human',
    team_key: 'front_office',
    priority: 'high',
    holding: 'complaint_handoff',
    openers: ['I am not happy with my last visit', 'I was kept waiting for an hour and nobody told me why'],
  }),
  scenario({
    key: 'missed_visit',
    title: 'Missed visit',
    when_applies: 'The patient says they missed a visit, or replies after the practice reached out about one.',
    steps: [
      '1. They missed a visit. Never blame them: say it happens and that we are glad to help.',
      '2. Use @get_patient_overview to see the visit they missed and its type.',
      '3. Use @find_slots with type `prophy` unless they ask for another kind of visit. Offer at most three times, using the labels word for word.',
      '4. When they pick one, use @book_slot and confirm the booked time in one sentence.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    completes_with: 'book_slot',
    openers: ['Sorry I missed my appointment, can I rebook?', 'Perdón, no pude ir a mi cita. ¿Puedo cambiarla?'],
  }),
  // FD-71: the reply to a review request is private feedback. A person reads every one, so the policy is human and no
  // holding message is named (the engine's general hand-off line goes out). FD-27's complaint and emergency cards run first.
  scenario({
    key: 'review_feedback',
    title: 'Review feedback',
    when_applies: 'A patient replies to a review request with feedback about the practice',
    steps: '1. Hand off to the front office so a person reads it and replies.',
    policy: 'human',
    team_key: 'front_office',
    openers: ['The hygienist was rushed and I would rather tell you here', 'Todo estuvo bien, gracias por preguntar'],
  }),
  // FD-170: the catch-all. The classifier never picks it; a turn no other scenario places falls to it.
  scenario({
    key: 'anything_else',
    title: 'Anything else',
    when_applies: 'Any message no other scenario covers.',
    steps: [
      '1. Work out what they want. If it is unclear, ask one short question about what they need help with, never about their health.',
      '2. Answer from the practice facts in the instructions, or look it up with @knowledge_lookup, in one or two short sentences. Never guess.',
      '3. If the facts do not cover it, or it needs something you cannot do here, say a team member will follow up and use @hand_off to `front_office` with a one-line summary of what they asked.',
    ].join('\n'),
    policy: 'auto',
    team_key: 'front_office',
    openers: ['Do you have a lost and found?', 'Can I bring my kids along to my visit?'],
  }),
];

/** Billing, Monday to Friday, inside the practice's 07:30-16:30. FD-32 reads it. */
const BILLING_DAY: [string, string][] = [
  ['09:00', '12:00'],
  ['13:00', '16:00'],
];
export const ATLANTIC_CALLBACK_HOURS: CallbackHours = {
  teams: { billing: { days: { mon: BILLING_DAY, tue: BILLING_DAY, wed: BILLING_DAY, thu: BILLING_DAY, fri: BILLING_DAY }, per_slot: 1 } },
  lead_minutes: 30,
};

/**
 * The practice's knowledge documents (FD-39): fictional, with no amounts, no digits, no staff names and no promise of
 * what a plan covers. Each passes detectOutbound (atlanticSetup.test.ts and knowledge/routes.test.ts check it).
 */
export const ATLANTIC_KNOWLEDGE: readonly { title: string; body: string }[] = [
  {
    title: 'Location and parking',
    body: [
      '# Where we are',
      'Atlantic Dental is in a single-storey building on a quiet street in central Phoenix, beside a small pharmacy. The front door faces the street, and our sign is lit in the evening.',
      '',
      '# Parking',
      'Visitor parking is in the lot behind the building. The spaces closest to the back door are kept for patients who would like step-free access. Street parking nearby is limited during the day.',
      '',
      '# Getting here',
      'A bus stop is a short walk away on the main road. With a ride service, ask to be dropped at the front door.',
      '',
      '# Access',
      'The entrance has no steps, and every treatment room is on the ground floor. Tell the front desk if you would like a hand getting from the car to the chair.',
    ].join('\n'),
  },
  {
    title: 'New patients — what to bring',
    body: [
      '# Before your first visit',
      'Please arrive a little early, so there is time to check in without rushing.',
      '',
      '# What to bring',
      '- A photo ID.',
      '- Your dental insurance card, if there is one.',
      '- A list of the medicines you take.',
      '- Recent x-rays from another dentist, or their contact details so we can ask for a copy.',
      '- For a child, a parent or guardian who can sign the forms.',
      '',
      '# Forms',
      'The new patient forms take a few minutes. You can fill them in at the front desk on a tablet.',
      '',
      '# Insurance questions',
      'The front desk can check whether the practice works with your plan. Questions about what a plan pays go to our billing team.',
    ].join('\n'),
  },
  {
    title: 'After-care: extractions',
    body: [
      '# The first day',
      'Bite gently on the gauze pad for a while after the visit, and change it when it soaks through. Rest, and keep your head raised when lying down.',
      '',
      '# Eating and drinking',
      'Choose soft, cool foods such as yogurt, mashed potatoes or soup that is not hot. Drink plenty of water. Skip straws, and wait for the numbness to wear off before a hot drink.',
      '',
      '# Keeping it clean',
      'Do not rinse hard or spit on the first day. From the next day, rinse gently with warm salt water after meals. Brush the other teeth as usual and keep the brush away from the healing area.',
      '',
      '# Things to avoid',
      'Do not smoke or vape while the area heals. Avoid hard, crunchy or spicy food for a few days.',
      '',
      '# When to contact us',
      'Call or message the practice when bleeding does not slow down, when swelling keeps growing after the first few days, with a fever, or when the soreness gets worse instead of better. The clinical team will reply.',
    ].join('\n'),
  },
  {
    title: 'Cancellation and late arrivals',
    body: [
      '# Changing or cancelling a visit',
      'Please tell us at least a day ahead when a visit no longer works for you. Reply to your reminder text, or ask here, and we will help you pick a new time.',
      '',
      '# Running late',
      'Running late? Let us know as soon as you can. We will do our best to see you, but a late start may mean a shorter visit or a new time on another day.',
      '',
      '# Missed visits',
      'A visit missed without word holds a time another patient could have used. After a missed visit we will reach out to book a new time.',
      '',
      '# Same-day changes',
      'Same-day changes are sometimes possible. Ask the front desk and they will look at the schedule.',
    ].join('\n'),
  },
];

/**
 * §11's voice greeting, word for word (FD-64). It says "her" for the human contact, against FD-27's no-pronoun rule:
 * §11 is binding, and an admin can edit it.
 */
export const ATLANTIC_VOICE_GREETING =
  "Hi, you've reached Atlantic Dental. I'm Atlantic's virtual assistant. I can help you schedule, reschedule, answer common questions, or connect you with Benita. You can say 'Benita' at any time and I'll get you to her.";

/** Set in the seed's transaction, whether it wrote the documents or not: a deleted seed document never returns. */
export const ATLANTIC_KNOWLEDGE_KEY = 'seed.atlantic_knowledge';

// FD-30's settings key for the assistant (assistant/settings.ts, not exported). The seed reads the store, never
// getAssistantSettings or getCallbackHours: those answer the default when the key is unset, so they cannot tell an
// unset key from a saved one.
const ASSISTANT_KEY = 'assistant';
const isSet = (db: Db, key: string): boolean => db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key) !== undefined;

/**
 * Writes what is absent: each team by key (members only to a team made here), each scenario by key, the assistant and
 * the callback hours and the voice agent when their settings keys are unset, and the knowledge documents once (their ledger key). Returns
 * what this call created; a second call returns zeros.
 * One transaction, so a failure leaves nothing half-written, and it nests as a savepoint inside the install's.
 */
export function seedAtlanticSetup(db: Db): { teams: number; scenarios: number; assistant: boolean; callback_hours: boolean; knowledge: number; voice: boolean } {
  const seed = db.transaction((t: Db) => {
    const report = { teams: 0, scenarios: 0, assistant: false, callback_hours: false, knowledge: 0, voice: false };

    const have = new Set(listTeams(t).map((x) => x.key));
    const byEmail = t.prepare('SELECT id FROM agents WHERE lower(email) = lower(?)').pluck();
    for (const team of ATLANTIC_TEAMS) {
      if (have.has(team.key)) continue;
      const row = createTeam(t, { key: team.key, name: team.name });
      report.teams += 1;
      // A member whose email an admin changed is skipped; the team is still made.
      const members = team.members.flatMap((m) => {
        const id = byEmail.get(m.email) as number | undefined;
        return id === undefined ? [] : [{ staff_id: id, is_lead: m.lead }];
      });
      if (members.length > 0) setTeamMembers(t, row.id, members);
    }

    for (const s of ATLANTIC_SCENARIOS) {
      if (getScenario(t, s.key) !== null) continue;
      upsertScenario(t, s);
      report.scenarios += 1;
    }

    if (!isSet(t, ASSISTANT_KEY)) {
      saveAssistantSettings(t, ATLANTIC_ASSISTANT);
      report.assistant = true;
    }

    if (!isSet(t, CALLBACK_HOURS_KEY)) {
      // saveCallbackHours checks only the shape; the team keys are checked here, against the teams just written. A
      // misspelt key throws and rolls the whole install back.
      saveCallbackHours(t, callbackHoursFor(listTeams(t).map((x) => x.key)).parse(ATLANTIC_CALLBACK_HOURS));
      report.callback_hours = true;
    }

    if (!isSet(t, VOICE_SETTINGS_KEY)) {
      saveVoiceSettings(t, { coverage: 'after_hours_overflow', greeting: ATLANTIC_VOICE_GREETING });
      report.voice = true;
    }

    // Once, by its ledger key: the install seed runs on every boot, so "when the table is empty" alone would bring back
    // documents an admin deleted. Nor over an admin's own documents, when the key is unset but the table is not empty.
    if (!isSet(t, ATLANTIC_KNOWLEDGE_KEY)) {
      if (t.prepare('SELECT 1 FROM knowledge_docs LIMIT 1').get() === undefined) {
        for (const d of ATLANTIC_KNOWLEDGE) {
          const made = createDoc(t, { ...d, source: 'text', source_name: null, enabled: true, review_every_days: 180 }, null);
          if (made === 'full') throw new Error('knowledge seed over the limits');
          report.knowledge += 1;
        }
      }
      t.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(ATLANTIC_KNOWLEDGE_KEY, JSON.stringify(nowIso()));
    }
    return report;
  });
  return seed.immediate(db);
}
