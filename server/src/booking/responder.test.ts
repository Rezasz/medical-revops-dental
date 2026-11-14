import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, testEnv, type TestApp } from '../../test/helpers.js';
import { whenLabel } from '../actions/slots.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import type { RoleClient } from '../connectors/client.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import type { ConnectorRole } from '../connectors/roles.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type ConversationRow, type Slot } from '../contracts.js';
import { getConversation, listMessages, recordInbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { sendThroughGate } from '../gate/gate.js';
import type { Appointment, Patient } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { getPracticeProfile } from '../practice/profile.js';
import { findSlotsFor } from '../scheduling/service.js';
import { createHold, startHoldSweep, type HoldPerson, type HoldRow } from './holds.js';
import { createBookingResponder } from './responder.js';

const TODAY = '2026-11-10'; // a Tuesday
const TOMORROW = '2026-11-11';
const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const MINUTE = 60_000;

const CHECKING = 'Thanks — a team member will confirm your visit by text shortly.';
const TAKEN = "Sorry — that time was just taken. Reply here and we'll find you another.";
const EXPIRED = "That hold has ended. Reply here and we'll find you a time, or book again on our website.";

let clockMs = phx(TODAY, '10:00');
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Call {
  tool: string;
  args: Record<string, unknown>;
}
type Hook = (tool: string, args: Record<string, unknown>, real: () => Promise<unknown>) => Promise<unknown> | null;

interface Rig {
  t: TestApp;
  mocks: RunningMocks;
  sent: { to: string; body: string }[];
  calls: Call[];
  /** set to change what one pms call does; null passes every call through */
  hook: { fn: Hook | null };
}

function withSms(inner: ChannelRegistry, sent: Rig['sent']): ChannelRegistry {
  const sms: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ to, body: content.body });
      return { provider_message_id: `sms_${sent.length}` };
    },
  };
  return { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

/** The real registry, each pms call recorded, and a hook that may answer one in its place. */
function recording(real: ConnectorRegistry, calls: Call[], hook: Rig['hook']): ConnectorRegistry {
  return {
    forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null {
      const client = real.forRole(role);
      if (!client) return null;
      return {
        call(tool, args, signal) {
          calls.push({ tool, args: args as Record<string, unknown> });
          const through = () => client.call(tool, args, signal);
          const hooked = hook.fn?.(tool, args as Record<string, unknown>, through) ?? null;
          return (hooked ?? through()) as ReturnType<typeof client.call>;
        },
        listServerTools: (signal) => client.listServerTools(signal),
      };
    },
    status: () => real.status(),
    reload: () => real.reload(),
    close: () => real.close(),
  };
}

async function rig(): Promise<Rig> {
  clockMs = phx(TODAY, '10:00');
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  createTeam(t.db, { key: 'front_office', name: 'Front office' });
  const sent: Rig['sent'] = [];
  t.deps.channels = withSms(t.deps.channels, sent);
  const calls: Call[] = [];
  const hook: Rig['hook'] = { fn: null };
  t.deps.connectors = recording(t.deps.connectors, calls, hook);
  return { t, mocks, sent, calls, hook };
}

/** An active patient on file alone on their number. */
function onFile(r: Rig): Patient {
  const all = r.mocks.store.list<Patient>('patient');
  const p = all.find((x) => x.status === 'active' && x.phone !== null && all.filter((y) => y.phone === x.phone).length === 1);
  if (!p) throw new Error('no patient alone on a number');
  return p;
}

async function offered(r: Rig, i = 0): Promise<Slot> {
  const found = await findSlotsFor(r.t.deps, { type: 'prophy', from: TOMORROW, to: TOMORROW });
  if (!found.ok || found.slots.length <= i) throw new Error('no cleaning offered tomorrow');
  return found.slots[i]!;
}

interface Held {
  hold: HoldRow;
  slot: Slot;
}
async function holdFor(r: Rig, person: HoldPerson, o: { lang?: 'en' | 'es'; slot?: Slot; ip?: string } = {}): Promise<Held> {
  const slot = o.slot ?? (await offered(r));
  const made = await createHold(r.t.deps, {
    slot: { type: 'prophy', date: slot.date, start: slot.start, end: slot.end, provider_id: slot.provider_id },
    person,
    source: 'site',
    ip: o.ip ?? '203.0.113.7',
    lang: o.lang ?? 'en',
  });
  if (!made.ok) throw new Error(`hold refused: ${made.code}`);
  r.calls.length = 0;
  return { hold: made.hold, slot };
}

/** The number writes in; the clock moves a second first. */
function writes(r: Rig, phone: string, body: string): ConversationRow {
  clockMs += 1_000;
  const id = recordInbound(r.t.db, { channel: 'sms', address: phone, body }).conversation.id;
  return getConversation(r.t.db, id) as ConversationRow;
}
const respond = (r: Rig, c: ConversationRow, texts: string[], dryRun = false) =>
  createBookingResponder(r.t.deps).respond(c, texts, { dryRun, signal: new AbortController().signal });

const holdState = (r: Rig, id: number) => r.t.db.prepare('SELECT state, appointment_id, closed_at FROM booking_holds WHERE id = ?').get(id) as { state: string; appointment_id: string | null; closed_at: string | null };
const tools = (r: Rig) => r.calls.map((c) => c.tool);
const events = (r: Rig, conversationId: number, type: string) =>
  (r.t.db.prepare('SELECT actor_kind, detail FROM conversation_events WHERE conversation_id = ? AND type = ? ORDER BY id').all(conversationId, type) as { actor_kind: string; detail: string }[]).map(
    (e) => ({ actor_kind: e.actor_kind, ...(JSON.parse(e.detail) as Record<string, unknown>) }),
  );
const siteBookings = (r: Rig): number => (r.t.db.prepare('SELECT COALESCE(SUM(bookings), 0) FROM site_daily WHERE page_id = 0').pluck().get() as number) ?? 0;
const liveAt = (r: Rig, s: Slot): Appointment[] =>
  r.mocks.store.list<Appointment>('appointment').filter((a) => a.date === s.date && a.start === s.start && a.provider_id === s.provider_id && a.status !== 'cancelled');
function bookedText(r: Rig, s: Slot): string {
  const p = getPracticeProfile(r.t.db);
  return `You're booked: ${whenLabel(s)}. ${p.name}, ${p.address.line1}, ${p.address.city}, ${p.address.state} ${p.address.zip}. Reply here if you need to change it.`;
}

describe('the YES to a hold', () => {
  it('YES books an existing patient matched on all four fields, with visit_booked via online_booking', async () => {
    const r = await rig();
    const p = onFile(r);
    const { hold, slot } = await holdFor(r, { first_name: p.first_name, last_name: p.last_name, date_of_birth: p.date_of_birth, phone: p.phone as string });
    const c = writes(r, p.phone as string, 'YES');
    expect(c.id).toBe(hold.conversation_id);
    const res = await respond(r, c, ['YES']);
    expect(res).toMatchObject({ handled: true, reply: bookedText(r, slot) });

    // Matched on all four fields at once; nothing registered.
    expect(r.calls.find((x) => x.tool === 'find_patient')?.args).toEqual({ phone: p.phone, first_name: p.first_name, last_name: p.last_name, date_of_birth: p.date_of_birth });
    expect(tools(r)).not.toContain('register_new_patient');
    const book = r.calls.find((x) => x.tool === 'book_appointment');
    expect(book?.args).toMatchObject({ patient_id: p.id, date: slot.date, start: slot.start, end: slot.end, provider_id: slot.provider_id, type: 'prophy', booked_by: 'online', idempotency_key: `hold:${String(hold.id).padStart(6, '0')}` });
    const visits = liveAt(r, slot);
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ patient_id: p.id, booked_by: 'online', status: 'scheduled' });
    expect(holdState(r, hold.id)).toEqual({ state: 'booked', appointment_id: visits[0]!.id, closed_at: new Date(clockMs).toISOString() });
    expect(events(r, c.id, 'visit_booked')).toEqual([{ actor_kind: 'system', appointment_id: visits[0]!.id, rescheduled: false, via: 'online_booking' }]);
    expect(siteBookings(r)).toBe(1);
  });

  it('YES registers a new patient and books', async () => {
    const r = await rig();
    // A household number already on file for someone else: the new person is not them.
    const household = onFile(r);
    const phone = household.phone as string;
    const { hold, slot } = await holdFor(r, { first_name: 'Marisol', last_name: 'Fennimore', date_of_birth: '1992-02-29', phone, email: 'marisol.f@example.com' });
    const c = writes(r, phone, 'yes');
    const res = await respond(r, c, ['yes']);
    expect(res).toMatchObject({ handled: true, reply: bookedText(r, slot) });
    const made = r.mocks.store.list<Patient>('patient').filter((x) => x.first_name === 'Marisol' && x.last_name === 'Fennimore');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ date_of_birth: '1992-02-29', phone, email: 'marisol.f@example.com' });
    expect(made[0]!.id).not.toBe(household.id);
    const visits = liveAt(r, slot);
    expect(visits.map((v) => v.patient_id)).toEqual([made[0]!.id]);
    expect(holdState(r, hold.id)).toMatchObject({ state: 'booked', appointment_id: visits[0]!.id });
    expect(tools(r).filter((t) => t === 'register_new_patient')).toHaveLength(1);
  });

  it('a name and birth date on file under another number hands off and books nothing', async () => {
    const r = await rig();
    const p = onFile(r);
    const stranger = '+16235550181';
    const { hold, slot } = await holdFor(r, { first_name: p.first_name, last_name: p.last_name, date_of_birth: p.date_of_birth, phone: stranger });
    const c = writes(r, stranger, 'YES');
    expect(await respond(r, c, ['YES'])).toMatchObject({ handled: true, reply: CHECKING });
    expect(tools(r)).not.toContain('register_new_patient');
    expect(tools(r)).not.toContain('book_appointment');
    expect(liveAt(r, slot)).toEqual([]);
    expect(holdState(r, hold.id)).toMatchObject({ state: 'needs_team', appointment_id: null });
    expect(events(r, c.id, 'handoff')).toEqual([expect.objectContaining({ team: 'front_office', via: 'online_booking' })]);
    const notes = listMessages(r.t.db, c.id).filter((m) => m.kind === 'note').map((m) => m.body);
    expect(notes).toEqual([`Online booking for ${whenLabel(slot)} needs a check before it is booked.`]);
    expect(getConversation(r.t.db, c.id)?.patient_id).toBeNull();
  });

  it('two YES at once book once', async () => {
    const r = await rig();
    const p = onFile(r);
    const { hold, slot } = await holdFor(r, { first_name: p.first_name, last_name: p.last_name, date_of_birth: p.date_of_birth, phone: p.phone as string });
    const c = writes(r, p.phone as string, 'YES');
    const both = await Promise.all([respond(r, c, ['YES']), respond(r, c, ['Yes'])]);
    expect(both.map((x) => (x.handled ? x.reply : 'unhandled')).sort()).toEqual([bookedText(r, slot), null].sort());
    expect(tools(r).filter((t) => t === 'book_appointment')).toHaveLength(1);
    expect(liveAt(r, slot)).toHaveLength(1);
    expect(events(r, c.id, 'visit_booked')).toHaveLength(1);
    expect(siteBookings(r)).toBe(1);
    expect(holdState(r, hold.id).state).toBe('booked');
  });

  it('a retried booking replays its idempotency key', async () => {
    const r = await rig();
    const p = onFile(r);
    const { hold, slot } = await holdFor(r, { first_name: p.first_name, last_name: p.last_name, date_of_birth: p.date_of_birth, phone: p.phone as string });
    // The first booking reaches Dentrix, and its answer never comes back.
    let firstId: string | null = null;
    r.hook.fn = (tool, _args, real) =>
      tool === 'book_appointment'
        ? real().then((res) => {
            firstId = (res as { ok: true; value: { appointment: Appointment } }).value.appointment.id;
            throw new Error('lost');
          })
        : null;
    const c = writes(r, p.phone as string, 'YES');
    let thrown: string | null = null;
    try {
      await respond(r, c, ['YES']);
    } catch (e) {
      thrown = e instanceof Error ? e.message : String(e);
    }
    expect(thrown).toBe('lost');
    // The claim went back: the next YES may book it.
    expect(holdState(r, hold.id).state).toBe('pending');
    expect(liveAt(r, slot)).toHaveLength(1);

    r.hook.fn = null;
    const again = writes(r, p.phone as string, 'YES');
    expect(await respond(r, again, ['YES'])).toMatchObject({ handled: true, reply: bookedText(r, slot) });
    const books = r.calls.filter((x) => x.tool === 'book_appointment');
    expect(books.map((b) => b.args.idempotency_key)).toEqual([`hold:${String(hold.id).padStart(6, '0')}`, `hold:${String(hold.id).padStart(6, '0')}`]);
    expect(liveAt(r, slot).map((a) => a.id)).toEqual([firstId]);
    expect(holdState(r, hold.id)).toMatchObject({ state: 'booked', appointment_id: firstId });
    expect(events(r, c.id, 'visit_booked')).toHaveLength(1);
  });

  it('a claim left by a stopped process goes back to pending at start, and the next YES books once under hold:<id>', async () => {
    const r = await rig();
    const p = onFile(r);
    const { hold, slot } = await holdFor(r, { first_name: p.first_name, last_name: p.last_name, date_of_birth: p.date_of_birth, phone: p.phone as string });
    // The process that claimed it booked at Dentrix under the hold's key, then stopped before it heard back or released.
    let firstId: string | null = null;
    r.hook.fn = (tool, _args, real) =>
      tool === 'book_appointment'
        ? real().then((res) => {
            firstId = (res as { ok: true; value: { appointment: Appointment } }).value.appointment.id;
            throw new Error('lost');
          })
        : null;
    const first = writes(r, p.phone as string, 'YES');
    await expect(respond(r, first, ['YES'])).rejects.toThrow('lost');
    r.t.db.prepare("UPDATE booking_holds SET state = 'claimed' WHERE id = ?").run(hold.id);
    expect(holdState(r, hold.id).state).toBe('claimed');
    expect(liveAt(r, slot)).toHaveLength(1);

    // A restart, inside the hold's 10 minutes.
    r.hook.fn = null;
    r.calls.length = 0;
    startHoldSweep({ db: r.t.db, log: r.t.deps.log }).stop();
    expect(holdState(r, hold.id).state).toBe('pending');

    const again = writes(r, p.phone as string, 'YES');
    expect(await respond(r, again, ['YES'])).toMatchObject({ handled: true, reply: bookedText(r, slot) });
    const books = r.calls.filter((x) => x.tool === 'book_appointment');
    expect(books.map((b) => b.args.idempotency_key)).toEqual([`hold:${String(hold.id).padStart(6, '0')}`]);
    expect(liveAt(r, slot).map((a) => a.id)).toEqual([firstId]);
    expect(holdState(r, hold.id)).toMatchObject({ state: 'booked', appointment_id: firstId });
    expect(events(r, again.id, 'visit_booked')).toHaveLength(1);
  });

  it('YES after expiry gets EXPIRED', async () => {
    const r = await rig();
    const person: HoldPerson = { first_name: 'Tamsin', last_name: 'Orrell', date_of_birth: '1985-07-04', phone: '+16025550182' };
    const { hold } = await holdFor(r, person);
    const start = Date.parse(hold.expires_at) - 10 * MINUTE;
    clockMs = start + 10 * MINUTE - 1_000;
    const c = writes(r, person.phone, 'YES'); // lands exactly at 10 minutes
    expect(await respond(r, c, ['YES'])).toMatchObject({ handled: true, reply: EXPIRED });
    expect(holdState(r, hold.id)).toMatchObject({ state: 'expired', closed_at: new Date(clockMs).toISOString() });
    expect(tools(r)).toEqual([]);
    // Again, once the hold is closed: the same answer, nothing asked of Dentrix.
    const again = writes(r, person.phone, 'yes');
    expect(await respond(r, again, ['yes'])).toMatchObject({ handled: true, reply: EXPIRED });
    expect(tools(r)).toEqual([]);
  });

  it('NO releases', async () => {
    const r = await rig();
    const person: HoldPerson = { first_name: 'Inés', last_name: 'Valcárcel', date_of_birth: '1990-01-15', phone: '+14805550183' };
    const { hold, slot } = await holdFor(r, person, { lang: 'es' });
    const c = writes(r, person.phone, 'No');
    // A dry run says what would be said, and changes nothing.
    expect(await respond(r, c, ['No'], true)).toMatchObject({ handled: true, reply: 'Está bien — liberamos ese horario.' });
    expect(holdState(r, hold.id).state).toBe('pending');
    expect(await respond(r, c, ['No'])).toMatchObject({ handled: true, reply: 'Está bien — liberamos ese horario.' });
    expect(holdState(r, hold.id)).toMatchObject({ state: 'declined', closed_at: new Date(clockMs).toISOString() });
    expect(tools(r)).toEqual([]);
    // The time is free again.
    const found = await findSlotsFor(r.t.deps, { type: 'prophy', from: TOMORROW, to: TOMORROW });
    expect(found.ok && found.slots.some((s) => s.date === slot.date && s.start === slot.start && s.provider_id === slot.provider_id)).toBe(true);
  });

  it("a YES on another thread, or when the hold's text is not the latest outbound, is not handled", async () => {
    const r = await rig();
    const person: HoldPerson = { first_name: 'Corwin', last_name: 'Ashdale', date_of_birth: '1971-11-23', phone: '+16025550184' };
    const { hold } = await holdFor(r, person);
    // Another number's YES.
    const other = writes(r, '+16025550185', 'YES');
    expect(await respond(r, other, ['YES'])).toEqual({ handled: false });
    // Not a yes or a no.
    const unsure = writes(r, person.phone, 'What time was that?');
    expect(await respond(r, unsure, ['What time was that?'])).toEqual({ handled: false });
    expect(await respond(r, unsure, ['YES', 'What time was that?'])).toEqual({ handled: false });
    // The practice wrote after the hold's text: a YES now answers that, not the hold.
    clockMs += 1_000;
    const staffSays = await sendThroughGate(r.t.deps, { conversationId: hold.conversation_id, content: { body: 'Do you have insurance?' }, author: { kind: 'assistant' }, kind: 'reply' });
    expect(staffSays.outcome).toBe('sent');
    const c = writes(r, person.phone, 'YES');
    expect(await respond(r, c, ['YES'])).toEqual({ handled: false });
    expect(holdState(r, hold.id).state).toBe('pending');
    expect(tools(r)).toEqual([]);
  });

  it('a YES whose patient Dentrix will not book goes to the team, not TAKEN', async () => {
    const r = await rig();
    const p = onFile(r);
    const { hold, slot } = await holdFor(r, { first_name: p.first_name, last_name: p.last_name, date_of_birth: p.date_of_birth, phone: p.phone as string });
    // Inactive in Dentrix: book_appointment answers conflict for a time that is still free.
    r.mocks.store.put('patient', p.id, { ...p, status: 'inactive' });
    const c = writes(r, p.phone as string, 'YES');
    expect(await respond(r, c, ['YES'])).toMatchObject({ handled: true, reply: CHECKING });
    expect(r.calls.filter((x) => x.tool === 'book_appointment')).toHaveLength(1);
    expect(holdState(r, hold.id)).toMatchObject({ state: 'needs_team', appointment_id: null });
    expect(events(r, c.id, 'handoff')).toEqual([expect.objectContaining({ team: 'front_office', via: 'online_booking' })]);
    const notes = listMessages(r.t.db, c.id).filter((m) => m.kind === 'note').map((m) => m.body);
    expect(notes).toEqual([`Online booking for ${whenLabel(slot)} needs a check before it is booked.`]);
    expect(liveAt(r, slot)).toEqual([]);
    const found = await findSlotsFor(r.t.deps, { type: 'prophy', from: TOMORROW, to: TOMORROW });
    expect(found.ok && found.slots.some((s) => s.date === slot.date && s.start === slot.start && s.provider_id === slot.provider_id)).toBe(true);
  });

  it('a taken time gets TAKEN', async () => {
    const r = await rig();
    const person: HoldPerson = { first_name: 'Philippa', last_name: 'Drummond', date_of_birth: '1983-03-08', phone: '+16235550186' };
    const { hold, slot } = await holdFor(r, person);
    // Booked at the desk in Dentrix meanwhile, for someone else.
    const pms = r.t.deps.connectors.forRole('pms') as RoleClient<'pms'>;
    const desk = await pms.call('book_appointment', {
      patient_id: onFile(r).id,
      provider_id: slot.provider_id,
      operatory_id: slot.operatory_id,
      date: slot.date,
      start: slot.start,
      end: slot.end,
      type: 'prophy',
      booked_by: 'staff',
      idempotency_key: 'test_desk_booking_1',
    });
    expect(desk.ok).toBe(true);
    r.calls.length = 0;
    const c = writes(r, person.phone, 'YES');
    expect(await respond(r, c, ['YES'])).toMatchObject({ handled: true, reply: TAKEN });
    expect(holdState(r, hold.id)).toMatchObject({ state: 'taken', appointment_id: null });
    expect(tools(r)).not.toContain('book_appointment');

    // Taken at the desk between the re-read and the write: Dentrix refuses it as a conflict, and a re-read agrees.
    const second: HoldPerson = { first_name: 'Rowan', last_name: 'Tillery', date_of_birth: '1994-12-01', phone: '+16235550187' };
    const raced = await offered(r);
    const next = await holdFor(r, second, { slot: raced, ip: '203.0.113.9' });
    const deskPatient = onFile(r).id;
    r.hook.fn = (tool) => {
      if (tool !== 'book_appointment') return null;
      r.hook.fn = null;
      const desk = {
        patient_id: deskPatient,
        provider_id: raced.provider_id,
        operatory_id: raced.operatory_id,
        date: raced.date,
        start: raced.start,
        end: raced.end,
        type: 'prophy' as const,
        booked_by: 'staff' as const,
        idempotency_key: 'test_desk_booking_2',
      };
      return pms.call('book_appointment', desk).then((made) => {
        expect(made.ok).toBe(true);
        return { ok: false, code: 'conflict' };
      });
    };
    const c2 = writes(r, second.phone, 'YES');
    expect(await respond(r, c2, ['YES'])).toMatchObject({ handled: true, reply: TAKEN });
    expect(holdState(r, next.hold.id)).toMatchObject({ state: 'taken', appointment_id: null });
  });
});
