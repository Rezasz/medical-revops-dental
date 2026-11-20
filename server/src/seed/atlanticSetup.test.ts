import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { ACTIONS } from '../actions/catalog.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { actionsIn, getScenario, listScenarios, ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS, getAssistantSettings, humanFirstName, saveAssistantSettings } from '../assistant/settings.js';
import { CALLBACK_HOURS_KEY, getCallbackHours, saveCallbackHours } from '../callbacks/book.js';
import { openSlots } from '../callbacks/slots.js';
import { listTeams, setTeamMembers } from '../conversations/teams.js';
import { AppointmentType } from '../integrations/contracts/pms.js';
import { getPracticeProfile } from '../practice/profile.js';
import { ATLANTIC_STAFF, seedAtlanticStaff, seedInstallProfile } from './atlantic.js';
import { ATLANTIC_ASSISTANT, ATLANTIC_CALLBACK_HOURS, ATLANTIC_SCENARIOS, ATLANTIC_TEAMS, ATLANTIC_VOICE_GREETING, seedAtlanticSetup } from './atlanticSetup.js';
import { getVoiceSettings, saveVoiceSettings, VOICE_SETTINGS_KEY } from '../calls/coverage.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

/** A fresh database with FD-6's staff seeded, as the boot path has it. */
function seededDb(): TmpDb {
  tmp = tmpDb();
  seedAtlanticStaff(tmp.db);
  return tmp;
}

// The staff are found by title, so this file spells no name.
const emailOfTitle = (title: string): string => ATLANTIC_STAFF.find((m) => m.title === title)!.email;
const idOfEmail = (t: TmpDb, email: string): number => t.db.prepare('SELECT id FROM agents WHERE lower(email) = lower(?)').pluck().get(email) as number;
const settingsRow = (t: TmpDb, key: string) => t.db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(key);

const TEAM_SHAPE = [
  { key: 'front_office', name: 'Front Office', members: [{ title: 'Office manager', lead: true }, { title: 'Front desk', lead: false }] },
  { key: 'billing', name: 'Billing', members: [{ title: 'Office manager', lead: true }] },
  { key: 'clinical', name: 'Clinical', members: [{ title: 'Dentist (owner)', lead: true }, { title: 'Hygienist (RDH)', lead: false }] },
] as const;

// Where each scenario's hand-off goes, by team key.
const HAND_OFF_TO: Record<string, string> = {
  anything_else: 'front_office',
  hours_faq: 'front_office',
  insurance_question: 'billing',
  referral_question: 'front_office',
  treatment_followup: 'billing',
  records_request: 'front_office',
  post_op_checkin: 'clinical',
  emergency_broken_tooth: 'clinical',
};

const ALL_CHANNELS = ['sms', 'whatsapp', 'email', 'webchat', 'voice'];

interface Row {
  key: string;
  policy: 'auto' | 'draft' | 'human';
  team: string;
  priority: 'normal' | 'low' | 'high';
  holding: string | null;
  completes: string | null;
  actions: string[];
}
// The plan's table (FD-33), spelled out here on purpose: the seed's data is checked against it, not against itself.
// Each row's actions are exactly the ones its steps name, in the order they first name them (actionsIn's order).
const TABLE: Row[] = [
  { key: 'running_late', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: null, actions: ['add_note', 'get_patient_overview', 'find_slots', 'reschedule_visit'] },
  { key: 'cancellation_fill', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: 'cancel_visit', actions: ['get_patient_overview', 'cancel_visit', 'find_slots', 'book_slot'] },
  { key: 'new_patient_intake', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: 'book_slot', actions: ['register_new_patient', 'find_slots', 'book_slot', 'hold_slot'] },
  { key: 'recall_reply', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: 'book_slot', actions: ['get_patient_overview', 'find_slots', 'book_slot'] },
  { key: 'call_if_earlier', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: 'add_to_waitlist', actions: ['get_patient_overview', 'add_to_waitlist'] },
  { key: 'reschedule', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: 'reschedule_visit', actions: ['get_patient_overview', 'find_slots', 'reschedule_visit'] },
  { key: 'hours_faq', policy: 'auto', team: 'front_office', priority: 'low', holding: null, completes: null, actions: ['knowledge_lookup', 'hand_off'] },
  { key: 'insurance_question', policy: 'auto', team: 'billing', priority: 'normal', holding: null, completes: null, actions: ['check_insurance_participation', 'hand_off'] },
  { key: 'referral_question', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: null, actions: ['hand_off'] },
  { key: 'treatment_followup', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: 'book_slot', actions: ['get_patient_overview', 'find_slots', 'book_slot', 'hand_off'] },
  { key: 'emergency_broken_tooth', policy: 'auto', team: 'clinical', priority: 'high', holding: null, completes: 'book_slot', actions: ['add_note', 'find_slots', 'book_slot', 'hold_slot', 'hand_off'] },
  { key: 'records_request', policy: 'draft', team: 'front_office', priority: 'normal', holding: null, completes: 'create_records_request', actions: ['verify_identity', 'hand_off', 'create_records_request'] },
  { key: 'post_op_checkin', policy: 'draft', team: 'clinical', priority: 'normal', holding: null, completes: null, actions: ['knowledge_lookup', 'hand_off'] },
  { key: 'balance_reply', policy: 'human', team: 'billing', priority: 'normal', holding: 'money_holding', completes: null, actions: [] },
  { key: 'cost_financing', policy: 'human', team: 'billing', priority: 'normal', holding: 'money_holding', completes: null, actions: [] },
  { key: 'clinical_question', policy: 'human', team: 'clinical', priority: 'normal', holding: 'clinical_handoff', completes: null, actions: [] },
  { key: 'prescription', policy: 'human', team: 'clinical', priority: 'normal', holding: 'prescription_handoff', completes: null, actions: [] },
  { key: 'complaint', policy: 'human', team: 'front_office', priority: 'high', holding: 'complaint_handoff', completes: null, actions: [] },
  { key: 'missed_visit', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: 'book_slot', actions: ['get_patient_overview', 'find_slots', 'book_slot'] },
  { key: 'review_feedback', policy: 'human', team: 'front_office', priority: 'normal', holding: null, completes: null, actions: [] },
  { key: 'anything_else', policy: 'auto', team: 'front_office', priority: 'normal', holding: null, completes: null, actions: ['knowledge_lookup', 'hand_off'] },
];

describe('the Atlantic install setup', () => {
  it("the atlantic install seeds three teams, the assistant, twenty-one scenarios and Billing's callback hours", () => {
    const t = seededDb();
    expect(seedAtlanticSetup(t.db)).toEqual({ teams: 3, scenarios: 21, assistant: true, callback_hours: true, knowledge: 4, voice: true });

    const teams = listTeams(t.db);
    expect(teams.map((x) => [x.key, x.name])).toEqual(TEAM_SHAPE.map((x) => [x.key, x.name]));
    for (const want of TEAM_SHAPE) {
      const got = teams.find((x) => x.key === want.key)!;
      const expected = want.members.map((m) => ({ staff_id: idOfEmail(t, emailOfTitle(m.title)), is_lead: m.lead })).sort((a, b) => a.staff_id - b.staff_id);
      expect(got.members).toEqual(expected);
    }
    expect(ATLANTIC_TEAMS.map((x) => x.key)).toEqual(TEAM_SHAPE.map((x) => x.key));
    // The data names members by FD-6's emails.
    for (const team of ATLANTIC_TEAMS) for (const m of team.members) expect(ATLANTIC_STAFF.map((s) => s.email)).toContain(m.email);

    expect(listScenarios(t.db)).toHaveLength(21);

    // The human contact is the first name of exactly one staff member FD-6 seeds, pinned once.
    expect(ATLANTIC_STAFF.filter((m) => m.first_name === ATLANTIC_ASSISTANT.human_name)).toHaveLength(1);
    expect(getAssistantSettings(t.db)).toEqual(ATLANTIC_ASSISTANT);
    expect(ATLANTIC_ASSISTANT).toMatchObject({
      name: 'Atlantic Dental virtual assistant',
      job: 'Scheduling, rescheduling, recall, treatment follow-up, records requests and practice questions for Atlantic Dental.',
      guidelines: [
        'Keep replies short, warm and plain.',
        'Offer at most three times, using the slot labels word for word.',
        'Confirm a booked time in one sentence.',
        'Ask one question at a time.',
      ],
      languages: ['en', 'es'],
    });

    expect(getCallbackHours(t.db)).toEqual(ATLANTIC_CALLBACK_HOURS);
    const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri'];
    expect(ATLANTIC_CALLBACK_HOURS).toEqual({
      teams: {
        billing: {
          days: Object.fromEntries(weekdays.map((d) => [d, [['09:00', '12:00'], ['13:00', '16:00']]])),
          per_slot: 1,
        },
      },
      lead_minutes: 30,
    });
  });

  it('a second boot writes nothing', () => {
    const t = seededDb();
    seedAtlanticSetup(t.db);
    expect(seedAtlanticSetup(t.db)).toEqual({ teams: 0, scenarios: 0, assistant: false, callback_hours: false, knowledge: 0, voice: false });
    expect(listTeams(t.db)).toHaveLength(3);
    expect(listScenarios(t.db)).toHaveLength(21);
  });

  it("an admin's edits survive the next boot", () => {
    const t = seededDb();
    seedAtlanticSetup(t.db);

    const scenario = getScenario(t.db, 'hours_faq');
    expect(scenario).toMatchObject({ policy: 'auto', enabled: true });
    upsertScenario(t.db, { ...scenario!, policy: 'human', enabled: false });
    const edited = getScenario(t.db, 'hours_faq');

    const settings = { ...getAssistantSettings(t.db), guidelines: ['Only ever one short sentence.'] };
    saveAssistantSettings(t.db, settings);

    const clinical = listTeams(t.db).find((x) => x.key === 'clinical')!;
    setTeamMembers(t.db, clinical.id, [{ staff_id: clinical.members[0]!.staff_id, is_lead: true }]);
    const members = listTeams(t.db).find((x) => x.key === 'clinical')!.members;
    expect(members).toHaveLength(1);

    const hours = { teams: { billing: { days: { tue: [['10:00', '11:00']] as [string, string][] }, per_slot: 2 } }, lead_minutes: 60 };
    saveCallbackHours(t.db, hours);

    expect(seedAtlanticSetup(t.db)).toEqual({ teams: 0, scenarios: 0, assistant: false, callback_hours: false, knowledge: 0, voice: false });
    expect(getScenario(t.db, 'hours_faq')).toEqual(edited);
    expect(getAssistantSettings(t.db)).toEqual(settings);
    expect(listTeams(t.db).find((x) => x.key === 'clinical')!.members).toEqual(members);
    expect(getCallbackHours(t.db)).toEqual(hours);
  });

  it('a member an admin re-addressed is skipped, and the team is still made', () => {
    tmp = tmpDb();
    seedAtlanticStaff(tmp.db);
    const gone = emailOfTitle('Hygienist (RDH)');
    tmp.db.prepare('UPDATE agents SET email = ? WHERE lower(email) = lower(?)').run('moved.on@example.com', gone);

    expect(seedAtlanticSetup(tmp.db)).toMatchObject({ teams: 3, scenarios: 21 });
    const clinical = listTeams(tmp.db).find((x) => x.key === 'clinical')!;
    expect(clinical.members).toEqual([{ staff_id: idOfEmail(tmp, emailOfTitle('Dentist (owner)')), is_lead: true }]);
  });

  it('policies, teams, priorities, holding messages and completing actions match the table', () => {
    const t = seededDb();
    seedAtlanticSetup(t.db);
    const got = listScenarios(t.db);
    expect(got.map((s) => s.key)).toEqual(TABLE.map((r) => r.key));
    for (const row of TABLE) {
      const s = got.find((x) => x.key === row.key)!;
      expect({ policy: s.policy, team: s.team_key, priority: s.priority, holding: s.holding, completes: s.completes_with }, row.key).toEqual({
        policy: row.policy,
        team: row.team,
        priority: row.priority,
        holding: row.holding,
        completes: row.completes,
      });
      expect(s.enabled, row.key).toBe(true);
      expect(s.channels, row.key).toEqual(expect.arrayContaining(ALL_CHANNELS));
      expect(s.channels, row.key).toHaveLength(ALL_CHANNELS.length);
    }
  });

  it('every seeded scenario is valid and names its actions', () => {
    expect(ATLANTIC_SCENARIOS.map((s) => s.key)).toEqual(TABLE.map((r) => r.key));
    for (const s of ATLANTIC_SCENARIOS) {
      const row = TABLE.find((r) => r.key === s.key)!;
      expect(ScenarioInput.safeParse(s).success, s.key).toBe(true);
      expect(s.steps.length, s.key).toBeLessThanOrEqual(1200);
      const named = actionsIn(s.steps);
      for (const name of named) expect(Object.keys(ACTIONS), `${s.key} @${name}`).toContain(name);
      expect(named, s.key).toEqual(row.actions);

      // A hand-off names its team by key, because hand_off takes a key; a slot search names a visit type of the PMS contract.
      const handOffs = [...s.steps.matchAll(/@hand_off`? to `([a-z_]+)`/g)].map((m) => m[1]);
      expect(handOffs, s.key).toEqual(named.includes('hand_off') ? [HAND_OFF_TO[s.key]] : []);
      for (const m of s.steps.matchAll(/@find_slots[^.\n]*?type `([a-z_]+)`/g)) expect(AppointmentType.options, s.key).toContain(m[1]);
      expect(s.when_applies, s.key).not.toMatch(/\n/);
      expect(s.openers.length, s.key).toBeGreaterThanOrEqual(1);
      expect(s.openers.length, s.key).toBeLessThanOrEqual(3);
    }
    const stepsOf = (key: string) => ATLANTIC_SCENARIOS.find((s) => s.key === key)!.steps;
    expect(stepsOf('new_patient_intake')).toContain('type `new_patient_exam`');
    expect(stepsOf('recall_reply')).toContain('type `prophy`');
    expect(stepsOf('emergency_broken_tooth')).toContain('type `emergency`');
    expect(stepsOf('missed_visit')).toContain('type `prophy`');
    // Spanish openers are the ones the Playground tags es: they hold ¿, ¡, ñ or an accented vowel.
    const spanish = (o: string) => /[¿¡ñÑáéíóúÁÉÍÓÚüÜ]/.test(o);
    for (const key of ['insurance_question', 'emergency_broken_tooth', 'cost_financing', 'missed_visit']) {
      expect(ATLANTIC_SCENARIOS.find((s) => s.key === key)!.openers.some(spanish), key).toBe(true);
    }
    expect(ATLANTIC_SCENARIOS.find((s) => s.key === 'missed_visit')!.openers).toEqual([
      'Sorry I missed my appointment, can I rebook?',
      'Perdón, no pude ir a mi cita. ¿Puedo cambiarla?',
    ]);
  });

  it("no scenario's steps trip detectOutbound", () => {
    const humanName = humanFirstName(ATLANTIC_ASSISTANT);
    expect(humanName).not.toBe('');
    expect(ATLANTIC_SCENARIOS).toHaveLength(21);
    for (const s of ATLANTIC_SCENARIOS) expect(detectOutbound(s.steps, { humanName }), s.key).toEqual([]);
  });

  it('the greetings are word for word', () => {
    const name = humanFirstName(ATLANTIC_ASSISTANT);
    expect(ATLANTIC_ASSISTANT.greetings).toEqual({
      text: `Hi, this is Atlantic Dental's virtual assistant. I can book or move a visit and answer questions. Reply ${name.toUpperCase()} any time to reach ${name}.`,
      chat: "Hi! I'm Atlantic Dental's virtual assistant — I can book your visit in under a minute or answer a question.",
      after_hours: `We're closed right now, but I can still book or move your visit. ${name} will follow up on anything else when we open.`,
    });
    const t = seededDb();
    seedAtlanticSetup(t.db);
    expect(getAssistantSettings(t.db).greetings).toEqual(ATLANTIC_ASSISTANT.greetings);
  });

  it("the Spanish greetings say what the sender is, name the human contact and pass the outbound checks (FD-164)", () => {
    const name = humanFirstName(ATLANTIC_ASSISTANT);
    expect(ATLANTIC_ASSISTANT.greetings_es).toEqual({
      text: `Hola, soy el asistente virtual de Atlantic Dental. Puedo reservar o mover una cita y responder preguntas. Responda ${name.toUpperCase()} en cualquier momento para hablar con ${name}.`,
      after_hours: `Estamos cerrados en este momento, pero aún puedo reservar o mover su cita. ${name} le dará seguimiento a cualquier otra cosa cuando abramos.`,
    });
    for (const text of Object.values(ATLANTIC_ASSISTANT.greetings_es!)) expect(detectOutbound(text, { humanName: name }), text).toEqual([]);
    const t = seededDb();
    seedAtlanticSetup(t.db);
    expect(getAssistantSettings(t.db).greetings_es).toEqual(ATLANTIC_ASSISTANT.greetings_es);
  });

  it("the voice greeting is §11's word for word, passes detectOutbound and is never written over an edit", () => {
    const name = humanFirstName(ATLANTIC_ASSISTANT);
    expect(ATLANTIC_VOICE_GREETING).toBe(
      `Hi, you've reached Atlantic Dental. I'm Atlantic's virtual assistant. I can help you schedule, reschedule, answer common questions, or connect you with ${name}. You can say '${name}' at any time and I'll get you to her.`,
    );
    expect(detectOutbound(ATLANTIC_VOICE_GREETING, { humanName: name })).toEqual([]);
    const t = seededDb();
    expect(settingsRow(t, VOICE_SETTINGS_KEY)).toBeUndefined();
    expect(seedAtlanticSetup(t.db).voice).toBe(true);
    expect(getVoiceSettings(t.db)).toEqual({ coverage: 'after_hours_overflow', greeting: ATLANTIC_VOICE_GREETING });

    const edited = { coverage: 'always' as const, greeting: "Hello, you've reached the practice's virtual assistant." };
    saveVoiceSettings(t.db, edited);
    expect(seedAtlanticSetup(t.db).voice).toBe(false);
    expect(getVoiceSettings(t.db)).toEqual(edited);
  });

  it('review_feedback hands a private reply to a person, is seeded once, and an edit survives the next boot', () => {
    const wanted = {
      key: 'review_feedback',
      policy: 'human',
      team_key: 'front_office',
      priority: 'normal',
      holding: null,
      when_applies: 'A patient replies to a review request with feedback about the practice',
      steps: '1. Hand off to the front office so a person reads it and replies.',
    };
    const t = seededDb();
    seedAtlanticSetup(t.db);
    expect(getScenario(t.db, 'review_feedback')).toMatchObject(wanted);
    expect(ATLANTIC_SCENARIOS.find((s) => s.key === 'review_feedback')).toMatchObject(wanted);

    // An admin edits it; the boot that follows leaves the edit alone, and a deleted one is the admin's to bring back.
    const edited = { ...getScenario(t.db, 'review_feedback')!, policy: 'draft' as const, when_applies: 'An edited line' };
    upsertScenario(t.db, edited);
    expect(seedAtlanticSetup(t.db).scenarios).toBe(0);
    expect(getScenario(t.db, 'review_feedback')).toMatchObject({ policy: 'draft', when_applies: 'An edited line' });
  });

  it('only the atlantic profile seeds', () => {
    tmp = tmpDb();
    expect(seedInstallProfile(tmp.db, 'none')).toEqual({ created: 0, skipped: [] });
    expect(listTeams(tmp.db)).toEqual([]);
    expect(listScenarios(tmp.db)).toEqual([]);
    expect(getAssistantSettings(tmp.db)).toEqual(DEFAULT_ASSISTANT_SETTINGS);
    expect(settingsRow(tmp, CALLBACK_HOURS_KEY)).toBeUndefined();

    // The boot path: the atlantic profile runs the staff seed and then the setup, and returns the staff report.
    expect(seedInstallProfile(tmp.db, 'atlantic')).toEqual({ created: 4, skipped: [] });
    expect(listTeams(tmp.db).map((x) => x.key)).toEqual(['front_office', 'billing', 'clinical']);
    expect(listScenarios(tmp.db)).toHaveLength(21);
    expect(getAssistantSettings(tmp.db)).toEqual(ATLANTIC_ASSISTANT);
    expect(seedInstallProfile(tmp.db, 'atlantic')).toEqual({ created: 0, skipped: [] });
    expect(listScenarios(tmp.db)).toHaveLength(21);
  });

  it('the seed is what FD-31 and FD-32 read', () => {
    const t = seededDb();
    seedAtlanticSetup(t.db);
    expect(getScenario(t.db, 'cancellation_fill')).toMatchObject({ policy: 'auto', enabled: true });

    const hours = getCallbackHours(t.db);
    const profile = getPracticeProfile(t.db);
    // 08:00 Phoenix on Monday 2026-11-16; lead time 30 minutes puts the earliest start at 08:30.
    const monday = new Date('2026-11-16T08:00:00-07:00');
    expect(openSlots(hours, 'billing', monday, profile, new Map(), 2)).toEqual(['2026-11-16T09:00:00-07:00', '2026-11-16T09:15:00-07:00'].map((s) => new Date(s).toISOString()));
    // 16:30: billing's last range ended at 16:00, so the next open day's first two slots.
    const late = new Date('2026-11-16T16:30:00-07:00');
    expect(openSlots(hours, 'billing', late, profile, new Map(), 2)).toEqual(['2026-11-17T09:00:00-07:00', '2026-11-17T09:15:00-07:00'].map((s) => new Date(s).toISOString()));
  });

  it("new_patient_intake is for people with no record; recall_reply covers a known patient asking for a cleaning; the screening's first step says the emergency question is already asked; its last step hands a clinical or medicine question to clinical; recall_reply's first step thanks them only when they are answering a reminder", () => {
    tmp = tmpDb();
    seedInstallProfile(tmp.db, 'atlantic');
    const intake = getScenario(tmp.db, 'new_patient_intake')!.when_applies;
    expect(intake).toContain('no record at the practice');
    expect(intake).toContain('Never for someone the practice already has a record of.');
    expect(getScenario(tmp.db, 'recall_reply')!.when_applies).toContain('or a patient the practice knows asks to book a cleaning or a check-up');
    // PM consult 43, item 11: a known patient's own request has no reminder to thank them for.
    const recall = getScenario(tmp.db, 'recall_reply')!.steps.split('\n');
    expect(recall[0]).toBe('1. If they are answering a recall reminder, thank them for replying. Ask which days or times suit them best.');
    expect(recall).toHaveLength(4);
    const steps = getScenario(tmp.db, 'emergency_broken_tooth')!.steps.split('\n');
    expect(steps[0]).toBe('1. The practice has already asked about emergency signs. Never ask about them again, and never repeat the 911 advice.');
    // The steps after it are the earlier ones, renumbered.
    expect(steps[1]).toBe('2. Never diagnose or say what is wrong. Tell them you are sorry to hear it and that you will look for a time.');
    expect(steps.map((l) => Number(/^(\d+)\. /.exec(l)?.[1]))).toEqual(steps.map((_, i) => i + 1));
    // Consultant consult 6, ruling 2: the last step, numbered after the others.
    expect(steps.at(-1)).toBe(
      `${steps.length}. If they ask a clinical question, such as what is wrong, whether a treatment is needed or whether it can wait, or ask about a medicine, do not answer it. Use @hand_off to \`clinical\` with a one-line summary, tell them the clinical team will reply about it, and go on with these steps.`,
    );
    expect(steps).toHaveLength(9);

    // An install that already has the row keeps it: the seed skips a scenario that exists (seedAtlanticSetup).
    const mine = ATLANTIC_SCENARIOS.find((s) => s.key === 'emergency_broken_tooth')!;
    upsertScenario(tmp.db, { ...mine, steps: '1. Ask what happened.' });
    seedInstallProfile(tmp.db, 'atlantic');
    expect(getScenario(tmp.db, 'emergency_broken_tooth')!.steps).toBe('1. Ask what happened.');
  });

  it('the intake and broken-tooth steps tell the assistant to hold a time on web threads', () => {
    tmp = tmpDb();
    seedInstallProfile(tmp.db, 'atlantic');
    // The contract's line (plan FD-69, FD-33's seed), as one more numbered step after the booking step.
    const LINE = 'On website chat, email or a form thread: ask for their mobile number, then @hold_slot with the time they picked, and tell them to reply YES to our text.';
    const intake = getScenario(tmp.db, 'new_patient_intake')!.steps.split('\n');
    expect(intake[4]).toBe('5. When they pick one, use @book_slot and confirm the booked time in one sentence.');
    expect(intake[5]).toBe(`6. ${LINE}`);
    expect(intake).toHaveLength(6);
    const broken = getScenario(tmp.db, 'emergency_broken_tooth')!.steps.split('\n');
    expect(broken[6]).toBe('7. When they pick one, use @book_slot and confirm the booked time in one sentence.');
    expect(broken[7]).toBe(`8. ${LINE}`);
    // The clinical hand-off stays the last step (consultant consult 6, ruling 2).
    expect(broken.at(-1)).toMatch(/^9\. If they ask a clinical question/);
    for (const key of ['new_patient_intake', 'emergency_broken_tooth']) {
      expect(actionsIn(getScenario(tmp.db, key)!.steps), key).toContain('hold_slot');
    }
    // No other scenario gains it.
    const others = listScenarios(tmp.db).filter((s) => s.key !== 'new_patient_intake' && s.key !== 'emergency_broken_tooth');
    expect(others.filter((s) => s.steps.includes('@hold_slot')).map((s) => s.key)).toEqual([]);

    // FD-33's rule: an install whose scenario was edited keeps the edit; the line is not written over it.
    const mine = ATLANTIC_SCENARIOS.find((s) => s.key === 'new_patient_intake')!;
    upsertScenario(tmp.db, { ...mine, steps: '1. Welcome them.\n2. Use @find_slots with type `new_patient_exam`.' });
    seedInstallProfile(tmp.db, 'atlantic');
    expect(getScenario(tmp.db, 'new_patient_intake')!.steps).toBe('1. Welcome them.\n2. Use @find_slots with type `new_patient_exam`.');
  });

  it('callback hours that name a team the seed did not write roll the whole install back', () => {
    tmp = tmpDb();
    const db = tmp.db;
    const count = (table: string): unknown => db.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
    const before = { agents: count('agents'), settings: count('settings') };
    // Decision 5 checks the hours against the teams just written, so only a constant naming a team the seed never
    // writes reaches that check. The constant is restored whatever happens.
    const teams = ATLANTIC_CALLBACK_HOURS.teams;
    teams.biling = teams.billing!;
    try {
      expect(() => seedInstallProfile(db, 'atlantic')).toThrow(z.ZodError);
    } finally {
      delete teams.biling;
    }
    expect(Object.keys(ATLANTIC_CALLBACK_HOURS.teams)).toEqual(['billing']);
    expect({ agents: count('agents'), settings: count('settings') }).toEqual(before);
    expect(listTeams(db)).toEqual([]);
    expect(listScenarios(db)).toEqual([]);
    expect(settingsRow(tmp, CALLBACK_HOURS_KEY)).toBeUndefined();
  });
});
