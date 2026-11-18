// Demo 1 end to end (plan FD-36, spec §11 "Demo moments"): the three moments and the Playground on the composed app,
// driven the way the demo drives them. The simulator's JSON API sends the SMS, the mock provider delivers it by signed
// webhook, the assistant answers through the send gate, its actions reach the mock Dentrix through the pms connector,
// and Today and the inbox read the result. Only the language model is a script (script.ts).
//
// The file names no staff member and no patient: patients are the mock practice's generated (fictional) ones, picked
// by what each case needs; providers are found by kind, and the billing contact through the seed's billing team.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { getScenario } from '../../server/src/assistant/scenarios.js';
import { fixedText } from '../../server/src/assistant/texts.js';
import { callbackText } from '../../server/src/callbacks/texts.js';
import type { CrmPatientRow, InboxApi, PlaygroundApi, TodayResponse, TurnStep } from '../../server/src/contracts.js';
import type { Db } from '../../server/src/db/index.js';
import { envSchema } from '../../server/src/env.js';
import { mocksEnvSchema } from '../../server/src/mocks/env.js';
import { MOCK_MODULES } from '../../server/src/mocks/modules.js';
import { ATLANTIC_ASSISTANT, ATLANTIC_CALLBACK_HOURS } from '../../server/src/seed/atlanticSetup.js';
import { bookedLabel, offered, scriptedModel, type ScriptCase, type ScriptedModel } from './script.js';
import { appEnvFor, HARNESS_VARIABLES, mocksEnvFor, newSecrets, PATIENT_GAP_MS, startStack, type Stack } from './stack.js';

const RUNBOOK = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'demo-1.md');
const TODAY = '2026-11-10'; // the frozen start's practice date, a Tuesday
const MINUTE = 60_000;
/** From Tuesday 09:00 to Sunday 2026-11-15 09:00: the practice is closed, outside the send window. */
const TO_SUNDAY_MS = 5 * 24 * 60 * MINUTE;

// What the patients write (fictional).
const CLEANING = 'Hi, I need a cleaning';
const PICK = 'The first one works';
const BROKE = 'I broke a tooth';
const NO_RED_FLAGS = 'No';
const WHAT_HAPPENED = 'I bit down on a popcorn kernel and a piece came off';
const PAIN = 'Yes, it hurts when I chew';
const SWELLING = 'No swelling';
const BLEEDING = 'No bleeding';
const YES_TODAY = 'Yes, that works for me';
const CROWN = 'How much will the crown cost?';
// What the billing contact writes back.
const STAFF_REPLY = 'Happy to help with that. I will call you this morning to go over the crown.';

let stack: Stack | undefined;
afterEach(async () => {
  await stack?.stop();
  stack = undefined;
});

// ───────────── the cases' scripts ─────────────

/** Case 1 and case 4: recall_reply looks the patient up, searches prophy times, offers the first two; the pick books in code. */
const CLEANING_SCRIPT = (type: 'prophy' | 'emergency' = 'prophy'): ScriptCase => ({
  scenario: 'recall_reply',
  steps: [
    {
      patient: CLEANING,
      actions: [
        { name: 'get_patient_overview', args: () => ({}) },
        { name: 'find_slots', args: () => ({ type }) },
      ],
      reply: (r) => {
        // Every offered label, in the code's order: an ordinal books only when the reply lists all the times (FD-135).
        return `Thanks for getting back to us. I have ${offered(r).map((o) => o.label).join(', ')}. Which works for you?`;
      },
    },
    { patient: PICK, completion: true },
  ],
});

/**
 * Case 2: the engine's red-flag question in code (FD-129 item 1a), so the script has no step for BROKE: a tool-loop
 * request for it is a failure. Then FD-33's steps, one question a message, the note and the search. FD-162 books only a
 * time the patient read: the reply offers the first emergency time, the patient's yes names no time for the code to
 * pick (FD-30 rule 6), and the model books it from the times the prompt lists as on offer.
 */
const BROKEN_TOOTH_SCRIPT: ScriptCase = {
  scenario: 'emergency_broken_tooth',
  steps: [
    { patient: NO_RED_FLAGS, reply: () => "Thank you, and I'll look for a time for you. What happened?" },
    { patient: WHAT_HAPPENED, reply: () => 'Thank you for telling me. Are you in any pain?' },
    { patient: PAIN, reply: () => 'Thanks. Is there any swelling?' },
    { patient: SWELLING, reply: () => 'Good to know. Is there any bleeding?' },
    {
      patient: BLEEDING,
      actions: [
        { name: 'add_note', args: () => ({ body: [WHAT_HAPPENED, PAIN, SWELLING, BLEEDING].join(' / ') }) },
        { name: 'find_slots', args: () => ({ type: 'emergency' }) },
      ],
      reply: (r) => `I can see you today: ${offered(r)[0]?.label ?? ''}. Does that work?`,
    },
    {
      patient: YES_TODAY,
      actions: [{ name: 'book_slot', args: (_r, onOffer) => ({ slot_id: onOffer[0]?.slot_id ?? '' }) }],
      reply: (r) => `You're booked for ${bookedLabel(r)}. Please come a few minutes early.`,
    },
  ],
};

// ───────────── reading the stack ─────────────

interface PickedPatient {
  id: string;
  phone: string;
  name: string;
  first: string;
  last: string;
  email: string | null;
}

/**
 * A mock-practice patient with a phone that is theirs alone (so the number verifies them), English-speaking and active,
 * with no balance; with `cleaning`, also due for a prophy recall with no visit from today on. Picked in the mirror and
 * confirmed through the simulator's patient search.
 */
async function pickPatient(s: Stack, o: { cleaning: boolean }): Promise<PickedPatient> {
  const human = ATLANTIC_ASSISTANT.human_name;
  const rows = s.deps.db
    .prepare(
      `SELECT p.* FROM crm_patients p
       WHERE p.status = 'active' AND p.preferred_language = 'en' AND p.phone IS NOT NULL AND p.contact_sms = 1 AND p.first_name <> @human
         AND p.phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
         AND COALESCE((SELECT total_cents FROM crm_balances b WHERE b.patient_id = p.id), 0) = 0
         AND (@cleaning = 0 OR (p.recall_type = 'prophy' AND p.recall_due <= @today
           AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date >= @today
                             AND a.status IN ('scheduled', 'confirmed'))))
       ORDER BY p.id LIMIT 1`,
    )
    .all({ human, today: TODAY, cleaning: o.cleaning ? 1 : 0 }) as CrmPatientRow[];
  const p = rows[0];
  if (!p?.phone) throw new Error('no patient in the mock practice fits the case');
  const found = await s.sim<{ patients: { id: string; name: string; phone: string | null; email: string | null }[] }>('GET', `/patients?q=${encodeURIComponent(p.phone)}`);
  const sim = found.patients.find((x) => x.id === p.id);
  if (!sim?.phone) throw new Error('the simulator does not list the picked patient');
  return { id: p.id, phone: sim.phone, name: sim.name, first: p.first_name, last: p.last_name, email: sim.email };
}

const conversationOf = (db: Db, phone: string): number =>
  db.prepare("SELECT id FROM conversations WHERE channel = 'sms' AND address = ?").pluck().get(phone) as number;

/** Each saved turn's steps, oldest first. */
const turnsOf = (db: Db, conversationId: number): TurnStep[][] =>
  (db.prepare('SELECT trace FROM assistant_turns WHERE conversation_id = ? ORDER BY id').pluck().all(conversationId) as string[]).map(
    (t) => JSON.parse(t) as TurnStep[],
  );

interface ActionDetail {
  name: string;
  dry_run: boolean;
  result: { ok: boolean; value?: Record<string, unknown> };
}
const actionsIn = (steps: readonly TurnStep[]): ActionDetail[] => steps.filter((s) => s.kind === 'action').map((s) => s.detail as ActionDetail);
const optionsOf = (a: ActionDetail | undefined): { slot_id: string; label: string }[] => (a?.result.value?.options as { slot_id: string; label: string }[] | undefined) ?? [];

/** What an offered slot id stands for: its signed payload (FD-29), read but never trusted for anything else. */
function slotOf(slotId: string): { provider_id: string; date: string; start: string; type: string } {
  return JSON.parse(Buffer.from(slotId.split('.')[0] as string, 'base64url').toString('utf8')) as { provider_id: string; date: string; start: string; type: string };
}

/** A staff admin, found by role. */
const adminId = (db: Db): number => db.prepare("SELECT id FROM agents WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").pluck().get() as number;

/** The billing contact: the lead of the seed's billing team. */
function billingContact(db: Db): { id: number; firstName: string } {
  const row = db
    .prepare(
      `SELECT a.id, a.first_name FROM team_members tm JOIN teams t ON t.id = tm.team_id JOIN agents a ON a.id = tm.staff_id
       WHERE t.key = 'billing' AND tm.is_lead = 1 ORDER BY a.id LIMIT 1`,
    )
    .get() as { id: number; first_name: string } | undefined;
  if (!row) throw new Error('the seed has no billing contact');
  return { id: row.id, firstName: row.first_name };
}

/** The send gate's rows for a conversation, oldest first. */
const sendLog = (db: Db, conversationId: number) =>
  db.prepare('SELECT message_id, kind, author_kind, outcome FROM send_log WHERE conversation_id = ? ORDER BY id').all(conversationId) as {
    message_id: number;
    kind: string;
    author_kind: string;
    outcome: string;
  }[];

const outBodies = (db: Db, ids: readonly number[]): string[] =>
  ids.map((id) => db.prepare('SELECT body FROM conversation_messages WHERE id = ?').pluck().get(id) as string);

/**
 * The next two of Billing's callback starts in the seed's hours, on `day` from `fromMinutes` (practice wall clock),
 * read as a patient reads them: "today at 9:30 AM". FD-32 offers quarter-hour starts.
 */
function billingLabels(day: 'mon' | 'tue', fromMinutes: number, word: 'today' | 'tomorrow'): [string, string] {
  const ranges = ATLANTIC_CALLBACK_HOURS.teams.billing?.days[day] ?? [];
  const minutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const starts: number[] = [];
  for (const [from, to] of ranges) for (let m = minutes(from); m < minutes(to); m += 15) if (m >= fromMinutes) starts.push(m);
  const label = (m: number): string => `${word} at ${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')} ${m >= 720 ? 'PM' : 'AM'}`;
  return [label(starts[0] as number), label(starts[1] as number)];
}

/** No patient detail and no message text in anything the app logged. */
function expectCleanLog(s: Stack, p: PickedPatient, texts: readonly string[]): void {
  const log = s.log.text();
  expect(log.length, 'the app logged nothing').toBeGreaterThan(0);
  const digits = p.phone.replace(/\D/g, '').slice(-10);
  const details = [p.phone, digits, p.name, ...(p.email ? [p.email] : [])];
  expect(details.filter((d) => log.includes(d)).length, 'a patient detail is in the log').toBe(0);
  const word = (w: string): RegExp => new RegExp(`(?<![\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u');
  expect([p.first, p.last].filter((w) => word(w).test(log)).length, "a patient's name is in the log").toBe(0);
  // Texts under 8 characters ("No", "Yes") are left out: a plain substring test finds them inside random ids in the
  // log (PM consult 49). demo2's helper does the same.
  const long = texts.map((t) => t.trim()).filter((t) => t.length >= 8);
  expect(long.filter((t) => log.includes(t)).length, 'message text is in the log').toBe(0);
}

const expectScriptClean = (m: ScriptedModel): void => expect(m.failures).toEqual([]);

// ───────────── the cases ─────────────

describe('Demo 1', () => {
  it("a cleaning request is booked into a hygienist's column", async () => {
    const model = scriptedModel(CLEANING_SCRIPT());
    stack = await startStack({ model });
    const s = stack;
    const db = s.deps.db;
    const p = await pickPatient(s, { cleaning: true });

    await s.text(p.phone, CLEANING);
    await s.text(p.phone, PICK);
    expectScriptClean(model);
    const id = conversationOf(db, p.phone);
    const [first, second] = turnsOf(db, id);

    // Every time find_slots offered is in a hygienist's column.
    const options = optionsOf(actionsIn(first ?? []).find((a) => a.name === 'find_slots'));
    expect(options.length).toBeGreaterThan(1);
    const pick = slotOf((options[0] as { slot_id: string }).slot_id);
    for (const o of options) {
      const slot = slotOf(o.slot_id);
      const column = (await s.book(slot.date)).providers.find((c) => c.id === slot.provider_id);
      expect(column?.kind).toBe('hygienist');
    }

    // The pick was booked in code (FD-30 rule 6): the completion step, and no book_slot from the script.
    expect((second ?? []).find((x) => x.kind === 'completion')?.detail).toEqual({ action: 'book_slot', picked: true });
    expect(model.calls.map((c) => c.name)).toEqual(['get_patient_overview', 'find_slots']);
    const booking = actionsIn(second ?? []).find((a) => a.name === 'book_slot');
    expect(booking?.result.ok).toBe(true);
    const label = (booking?.result.value?.booked as { label: string }).label;

    // The book shows the visit in that hygienist's column at that time, type prophy, by the assistant.
    const day = await s.book(pick.date);
    const column = day.providers.find((c) => c.id === pick.provider_id);
    expect(column?.kind).toBe('hygienist');
    const visit = column?.appointments.find((a) => a.start === pick.start && a.patient_name === p.name);
    expect(visit).toMatchObject({ type: 'prophy', booked_by: 'assistant' });

    // The simulator thread holds the four messages in order; the gate logged each reply.
    const thread = await s.thread(p.phone);
    const offer = `Thanks for getting back to us. I have ${options.map((o) => o.label).join(', ')}. Which works for you?`;
    expect(thread.map((m) => [m.direction, m.body])).toEqual([
      ['inbound', CLEANING],
      ['outbound', `${ATLANTIC_ASSISTANT.greetings.text}\n\n${offer}`],
      ['inbound', PICK],
      ['outbound', fixedText('booked', 'en', { label })],
    ]);
    const log = sendLog(db, id);
    expect(log.map((r) => [r.kind, r.author_kind, r.outcome])).toEqual([
      ['reply', 'assistant', 'sent'],
      ['reply', 'assistant', 'sent'],
    ]);
    expect(outBodies(db, log.map((r) => r.message_id))).toEqual(thread.filter((m) => m.direction === 'outbound').map((m) => m.body));

    // Today, a minute later (its window ends at now): booked by the assistant via the scenario, handled 1 of 1.
    await s.later(MINUTE);
    const today = await s.today(await s.staffCookie(adminId(db)));
    const scenario = getScenario(db, 'recall_reply');
    expect(today.booked.items).toEqual([
      expect.objectContaining({ conversation_id: id, channel: 'sms', via: scenario?.title, rescheduled: false, visit: expect.objectContaining({ appointment_id: visit?.id }) }),
    ]);
    expect(today.handled).toEqual({ conversations: 1, by_assistant: 1 });

    expectCleanLog(s, p, thread.map((m) => m.body));
  });

  it("a broken tooth is screened one question at a time and booked into the doctor's emergency reserve", async () => {
    const model = scriptedModel(BROKEN_TOOTH_SCRIPT);
    stack = await startStack({ model });
    const s = stack;
    const db = s.deps.db;
    const p = await pickPatient(s, { cleaning: false });

    await s.text(p.phone, BROKE);
    // The red-flag question is the engine's fixed text, and no model reply was made for that turn: only the classifier.
    expect(model.requests.map((r) => r.kind)).toEqual(['classify']);
    for (const said of [NO_RED_FLAGS, WHAT_HAPPENED, PAIN, SWELLING, BLEEDING, YES_TODAY]) await s.text(p.phone, said);
    expectScriptClean(model);
    const id = conversationOf(db, p.phone);
    const opening = turnsOf(db, id)[0] ?? [];
    expect(opening.filter((x) => x.kind === 'reply').map((x) => x.detail)).toEqual([{ text_key: 'screening_red_flags', source: 'code' }]);
    expect(opening.some((x) => x.kind === 'guard_in')).toBe(false);
    const offering = turnsOf(db, id).at(-2) ?? [];
    const last = turnsOf(db, id).at(-1) ?? [];

    // The model's own path: add_note, then find_slots, and the first slot offered (FD-33's steps); on the patient's yes,
    // book_slot with that slot. The yes names no time, so the code booked nothing (FD-30 rule 6).
    expect(model.calls.map((c) => c.name)).toEqual(['add_note', 'find_slots', 'book_slot']);
    const actions = actionsIn(offering);
    expect(actions.map((a) => [a.name, a.result.ok])).toEqual([
      ['add_note', true],
      ['find_slots', true],
    ]);
    const firstOffered = optionsOf(actions[1])[0] as { slot_id: string; label: string };
    expect(last.some((x) => x.kind === 'completion')).toBe(false);
    const booking = actionsIn(last);
    expect(booking.map((a) => [a.name, a.result.ok])).toEqual([['book_slot', true]]);
    expect(model.calls.at(-1)?.args).toEqual({ slot_id: firstOffered.slot_id });

    // The first emergency time is the start of today's emergency reserve in a dentist's column.
    const first = slotOf(firstOffered.slot_id);
    const day = await s.book(TODAY);
    const reserves = day.providers.filter((c) => c.kind === 'dentist').flatMap((c) => c.blocks.filter((b) => b.kind === 'emergency_reserve').map((b) => ({ provider: c.id, start: b.start })));
    expect(first.date).toBe(TODAY);
    expect(reserves).toContainEqual({ provider: first.provider_id, start: first.start });

    // The book shows the visit there, type emergency, by the assistant.
    const column = day.providers.find((c) => c.id === first.provider_id);
    const visit = column?.appointments.find((a) => a.start === first.start && a.patient_name === p.name);
    expect(visit).toMatchObject({ type: 'emergency', booked_by: 'assistant' });

    // The note of what the patient reported is on the conversation, for the practice team.
    const timeline = (await s.api<InboxApi['GET /api/inbox/:id']['res']>('GET', `/api/inbox/${id}`, { cookie: await s.staffCookie(adminId(db)) })).body.timeline;
    expect(timeline.filter((e) => e.type === 'note').map((e) => e.body)).toContain([WHAT_HAPPENED, PAIN, SWELLING, BLEEDING].join(' / '));

    // Each assistant message asks one question at most, and each screening message exactly one.
    const thread = await s.thread(p.phone);
    const replies = thread.filter((m) => m.direction === 'outbound').map((m) => m.body);
    expect(thread.map((m) => m.direction)).toEqual(['inbound', 'outbound', 'inbound', 'outbound', 'inbound', 'outbound', 'inbound', 'outbound', 'inbound', 'outbound', 'inbound', 'outbound', 'inbound', 'outbound']);
    expect(replies[0]).toBe(`${ATLANTIC_ASSISTANT.greetings.text}\n\n${fixedText('screening_red_flags', 'en')}`);
    // The offer names the reserve's time, and the booking is that time.
    expect(replies[5]).toBe(`I can see you today: ${firstOffered.label}. Does that work?`);
    expect(replies[6]).toBe(`You're booked for ${firstOffered.label}. Please come a few minutes early.`);
    const questions = replies.map((r) => (r.match(/\?/g) ?? []).length);
    expect(questions).toEqual([1, 1, 1, 1, 1, 1, 0]);

    // Today lists the booking via the scenario's title.
    await s.later(MINUTE);
    const today = await s.today(await s.staffCookie(adminId(db)));
    expect(today.booked.items).toEqual([
      expect.objectContaining({ conversation_id: id, channel: 'sms', via: getScenario(db, 'emergency_broken_tooth')?.title, visit: expect.objectContaining({ appointment_id: visit?.id }) }),
    ]);

    expectCleanLog(s, p, [...thread.map((m) => m.body), [WHAT_HAPPENED, PAIN, SWELLING, BLEEDING].join(' / ')]);
  });

  /** Case 3 on the frozen Tuesday morning, or (sunday) with demo time moved to Sunday, outside the send window. */
  async function crownCase(sunday: boolean): Promise<void> {
    const model = scriptedModel({ scenario: 'recall_reply', steps: [] });
    stack = await startStack({ model });
    const s = stack;
    const db = s.deps.db;
    const p = await pickPatient(s, { cleaning: false });
    const billing = billingContact(db);
    const cookie = await s.staffCookie(billing.id);
    if (sunday) await s.later(TO_SUNDAY_MS);

    await s.text(p.phone, CROWN);
    const id = conversationOf(db, p.phone);

    // The money card's message and nothing else: FD-32's offer of Billing's next two times. One model request: the
    // classifier behind the money card, asked with no scenarios for its emergency flag (FD-109), which the script answers
    // with no flags and would record as a failure had it listed any.
    expect({ requests: model.requests, failures: model.failures }).toEqual({ requests: [{ kind: 'classify', tools: [], last_role: 'user' }], failures: [] });
    // The patient wrote PATIENT_GAP_MS after 09:00 (on Sunday, Monday's hours are next); FD-32 leaves the lead time first.
    const [a, b] = sunday
      ? billingLabels('mon', 0, 'tomorrow')
      : billingLabels('tue', 9 * 60 + PATIENT_GAP_MS / MINUTE + ATLANTIC_CALLBACK_HOURS.lead_minutes, 'today');
    const offer = callbackText('OFFER_TWO', 'en', { humanName: billing.firstName, a, b }, { voice: false });
    expect((await s.thread(p.phone)).map((m) => [m.direction, m.body])).toEqual([
      ['inbound', CROWN],
      ['outbound', offer],
    ]);

    // Handed to Billing with the assistant still on, so FD-32's responder reads the pick.
    const item = (await s.api<InboxApi['GET /api/inbox/:id']['res']>('GET', `/api/inbox/${id}`, { cookie })).body.conversation;
    expect(item).toMatchObject({ team: { key: 'billing' }, assistant: 'on' });

    // Today, read as the billing contact: Needs a person, Money, Billing, first reply, 15 business minutes.
    const need = (t: TodayResponse) => t.needs.items.find((n) => n.conversation_id === id);
    const before = need(await s.today(cookie));
    expect(before).toMatchObject({
      reason: 'Money',
      team: { key: 'billing', name: 'Billing' },
      promise: { kind: 'first_reply', business_minutes_left: 15, state: 'on_track' },
    });
    // The row's preview is pinned by server/src/today/routes.test.ts (PM consult 18, FD-35's N1).

    // Eleven minutes of demo time later: 4 left and at risk (FD-23: five minutes or less). Closed, the clock stands still.
    await s.later(11 * MINUTE);
    expect(need(await s.today(cookie))?.promise).toMatchObject(sunday ? { business_minutes_left: 15, state: 'on_track' } : { business_minutes_left: 4, state: 'at_risk' });

    // The billing contact replies; it reaches the phone through the gate, as a reply, and Today lets it go.
    const sent = await s.api<InboxApi['POST /api/inbox/:id/reply']['res']>('POST', `/api/inbox/${id}/reply`, { cookie, body: { body: STAFF_REPLY, client_ref: 'demo1-billing-reply' } });
    expect(sent.status).toBe(200);
    expect(sent.body.decision.outcome).toBe('sent');
    await s.settle();
    const thread = await s.thread(p.phone);
    expect(thread.map((m) => [m.direction, m.body]).at(-1)).toEqual(['outbound', STAFF_REPLY]);
    expect(sendLog(db, id).map((r) => [r.kind, r.author_kind, r.outcome])).toEqual([
      ['reply', 'assistant', 'sent'],
      ['reply', 'staff', 'sent'],
    ]);
    expect(need(await s.today(cookie))).toBeUndefined();

    expectCleanLog(s, p, thread.map((m) => m.body));
  }

  it('a crown price question gets the money message, goes to Billing with a 15-minute clock on Today, and a staff reply closes it', async () => {
    await crownCase(false);
  });

  it('a crown price question gets the money message, goes to Billing with a 15-minute clock on Today, and a staff reply closes it · on a Sunday', async () => {
    await crownCase(true);
  });

  it("the playground runs the cleaning without touching Dentrix, the patient's phone or Today", async () => {
    const model = scriptedModel(CLEANING_SCRIPT());
    stack = await startStack({ model });
    const s = stack;
    const db = s.deps.db;
    const p = await pickPatient(s, { cleaning: true });
    const cookie = await s.staffCookie(adminId(db));

    // find_slots looks 14 days ahead by default: every book it could touch, and everything else the demo shows.
    const dates = Array.from({ length: 14 }, (_, i) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
    const snapshot = async () => ({
      books: await Promise.all(dates.map((d) => s.book(d))),
      thread: await s.thread(p.phone),
      outbox: s.outbox().length,
      sendLog: db.prepare('SELECT * FROM send_log ORDER BY id').all(),
      today: await s.today(cookie),
    });
    const before = await snapshot();

    const session = (
      await s.api<PlaygroundApi['POST /api/playground/sessions']['res']>('POST', '/api/playground/sessions', { cookie, body: { channel: 'sms', patient_id: p.id } })
    ).body.session;
    const say = async (body: string) =>
      (await s.api<PlaygroundApi['POST /api/playground/sessions/:id/messages']['res']>('POST', `/api/playground/sessions/${session.id}/messages`, { cookie, body: { body } })).body;
    const one = await say(CLEANING);
    const two = await say(PICK);
    await s.settle();
    expectScriptClean(model);

    // The traces show find_slots, then the pick booked dry in code.
    const found = actionsIn(one.turn.steps).find((a) => a.name === 'find_slots');
    expect(found?.result.ok).toBe(true);
    const options = optionsOf(found);
    expect(options.length).toBeGreaterThan(1);
    expect(two.turn.steps.find((x) => x.kind === 'completion')?.detail).toEqual({ action: 'book_slot', picked: true });
    const booking = actionsIn(two.turn.steps).find((a) => a.name === 'book_slot');
    expect(booking).toMatchObject({ dry_run: true, result: { ok: true, value: { dry_run: true } } });
    expect(two.messages.filter((m) => m.direction === 'out').map((m) => m.body)).toEqual([fixedText('booked', 'en', { label: options[0]?.label ?? '' })]);

    // Nothing the demo shows moved: the book, the phone, the provider's outbox, the send log and Today.
    expect(await snapshot()).toEqual(before);

    expectCleanLog(s, p, [CLEANING, PICK, ...one.messages.map((m) => m.body), ...two.messages.map((m) => m.body)]);
  });

  it("the stack starts from the runbook's variables", () => {
    expect(existsSync(RUNBOOK), 'docs/demo-1.md exists').toBe(true);
    const blocks = [...readFileSync(RUNBOOK, 'utf8').matchAll(/^```dotenv\n([\s\S]*?)^```$/gm)];
    expect(blocks).toHaveLength(1);
    const names = (blocks[0]?.[1] ?? '')
      .split('\n')
      .map((l) => /^([A-Z][A-Z0-9_]*)=/.exec(l.trim())?.[1])
      .filter((n): n is string => n !== undefined);
    expect(new Set(names).size).toBe(names.length);

    // Each name is one the app's or the mocks' env reads: a parser's field, a module's declared secret or token.
    const app = Object.keys(envSchema.shape);
    const mocks = [
      ...Object.keys(mocksEnvSchema.in.shape),
      ...MOCK_MODULES.flatMap((m) => [...(m.secrets ?? []), `MOCK_${m.name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_TOKEN`]),
    ];
    expect(names.filter((n) => !app.includes(n) && !mocks.includes(n))).toEqual([]);

    // Each variable the stack sets is in it.
    const secrets = newSecrets();
    const set = [
      ...Object.keys(appEnvFor({ appPort: 1, dataDir: 'd', mocksUrl: 'http://127.0.0.1:2', dentrixToken: 't', secrets, ownerPassword: 'p' })),
      ...Object.keys(mocksEnvFor({ appPort: 1, secrets })),
      ...HARNESS_VARIABLES,
    ];
    expect(set.filter((n) => !names.includes(n))).toEqual([]);
  });
});
