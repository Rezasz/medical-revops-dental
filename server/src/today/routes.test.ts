import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, seedAgent, testEnv, type CapturedLog, type FakeChatModel, type TestApp } from '../../test/helpers.js';
import type { Classification } from '../assistant/classify.js';
import { createAssistantEngine } from '../assistant/engine.js';
import { fixedMessage } from '../assistant/guardrails/messages.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import { HANDOFF_NOTES } from '../assistant/texts.js';
import { bookCallback, saveCallbackHours } from '../callbacks/book.js';
import { createCallbackOffer, createCallbackResponder } from '../callbacks/offers.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { CLIENT_LIMITS } from '../connectors/client.js';
import { REPORT_KINDS } from '../dailyReports/kinds.js';
import { saveRun } from '../dailyReports/store.js';
import type { ReportKind } from '../dailyReports/types.js';
import { insertWorkflow } from '../workflows/store.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import {
  PRACTICE_TIME_ZONE,
  type CallbackHours,
  type Channel,
  type ConversationActor,
  type CrmAppointmentRow,
  type CrmPatientRow,
  type TodayResponse,
} from '../contracts.js';
import { addEvent, addNote, getConversation, recordInbound, recordOutbound, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync, runIncrementalSync } from '../crm/sync.js';
import type { FreeInterval, WaitlistEntry } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { runFillSweep, startFill } from '../waitlist/fill.js';
import { createOfferResponder } from '../waitlist/offers.js';

const MON = '2026-11-09';
const TODAY = '2026-11-10'; // a Tuesday; the default profile opens 07:30–16:30, Mon–Fri
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();
const at = (date: string, time: string): void => {
  const d = phx(date, time).getTime();
  setClockForTests(() => d);
};
const ASSISTANT: ConversationActor = { kind: 'assistant' };
const SYSTEM: ConversationActor = { kind: 'system' };
// The mirror's providers are renamed to invented names, so no real name is written here.
const INVENTED_PROVIDERS = ['Dr. Tamsin Ure', 'Odile Brack RDH', 'Dr. Penn Arlow'];

// One mocks process for the file: generating the Dentrix dataset is most of a test's time, and no test here writes
// anything to Dentrix that another test reads (the callback notes only).
let shared: RunningMocks | null = null;
beforeAll(async () => {
  at(TODAY, '10:00');
  shared = await startMocks({ modules: [dentrixModule] });
}, 30_000);
afterAll(async () => {
  await shared?.close();
  shared = null;
});

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Setup {
  t: TestApp;
  billingId: number;
  owner: string;
  adminCookie: string;
  memberCookie: string;
  /** provider id → its invented name in the mirror */
  providers: Map<string, string>;
}

/** `down`: a Dentrix connector whose server is not there (a loopback port nothing listens on). */
/** `mocks`: a Dentrix process of the test's own, for one that writes to Dentrix (the file's shared one is read-only). */
async function setup(o: { dentrix?: boolean; down?: boolean; log?: CapturedLog; time?: string; mocks?: RunningMocks } = {}): Promise<Setup> {
  at(TODAY, o.time ?? '10:00');
  let env = testEnv();
  const mocks = o.mocks ?? shared;
  if (o.dentrix && mocks) env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  if (o.down) env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:9', MOCK_DENTRIX_TOKEN: 'not-a-token' });
  const t = await buildTestApp({ env, ...(o.log ? { log: o.log.log } : {}) });
  cleanups.push(() => t.cleanup());
  const providers = new Map<string, string>();
  if (o.dentrix || o.down) seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  if (o.dentrix) {
    expect((await runFullSync(t.deps)).ok).toBe(true);
    const ids = t.db.prepare('SELECT id FROM crm_providers ORDER BY id').pluck().all() as string[];
    expect(ids.length).toBeGreaterThanOrEqual(2);
    ids.forEach((id, i) => {
      const name = INVENTED_PROVIDERS[i] ?? `Provider ${i}`;
      t.db.prepare('UPDATE crm_providers SET name = ? WHERE id = ?').run(name, id);
      providers.set(id, name);
    });
  }
  const billing = createTeam(t.db, { key: 'billing', name: 'Billing' });
  createTeam(t.db, { key: 'front_office', name: 'Front office' });
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    billingId: billing.id,
    providers,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

/**
 * The money card's hand-off as the engine writes it (assistant/engine.ts `handOff` → HAND_OFF.run): in one transaction
 * the team and the card's priority, the note, then the `handoff` event, by the assistant. The money card does not pause
 * the assistant (GUARDRAIL_CARDS' `pauseAssistant`), so it stays on.
 */
function moneyHandOff(t: TestApp, id: number, billingId: number): void {
  t.db.transaction(() => {
    updateConversation(t.db, id, { team_id: billingId, priority: 'normal' }, ASSISTANT);
    addNote(t.db, id, HANDOFF_NOTES.money, ASSISTANT);
    addEvent(t.db, id, 'handoff', { team: 'billing', via: 'card:money' }, ASSISTANT);
  }).immediate();
}

const get = (t: TestApp, cookie: string | null) => t.app.inject({ method: 'GET', url: '/api/today', headers: cookie ? { cookie } : {} });

interface Seeded {
  money: number;
  booked: number;
  appointmentId: string;
  patient: { id: string; first_name: string; last_name: string; phone: string };
  callbackId: number;
  /** every patient detail the day holds: none may reach a log */
  details: string[];
}

/**
 * A day: Monday evening the assistant books a visit on its own; this morning a money question is handed to Billing,
 * and a Billing callback is booked for the afternoon. The patients and the visit come from the synced mirror.
 */
async function seedDay(s: Setup): Promise<Seeded> {
  const { t } = s;
  const patient = t.db
    .prepare("SELECT id, first_name, last_name, phone FROM crm_patients WHERE phone IS NOT NULL AND status = 'active' ORDER BY id LIMIT 1")
    .get() as Seeded['patient'];
  const visit = t.db.prepare("SELECT id, patient_id FROM crm_appointments WHERE date > ? AND status = 'scheduled' ORDER BY id LIMIT 1").get(TODAY) as
    | { id: string; patient_id: string }
    | undefined;
  expect(patient).toBeDefined();
  expect(visit).toBeDefined();
  if (!visit) throw new Error('no visit in the mirror');

  at(MON, '18:00');
  const booking = recordInbound(t.db, { channel: 'sms', address: '+14805550171', body: 'Can I get a cleaning next week?' }).conversation;
  recordOutbound(t.db, booking.id, { body: 'You are booked.', author: ASSISTANT, delivery: 'sent' });
  addEvent(t.db, booking.id, 'visit_booked', { appointment_id: visit.id, rescheduled: false, via: 'language' }, ASSISTANT);

  at(TODAY, '09:55');
  const money = recordInbound(t.db, { channel: 'sms', address: patient.phone, body: 'How much will the crown cost?' }).conversation;
  updateConversation(t.db, money.id, { patient_id: patient.id }, SYSTEM);
  // The card's holding message, as the engine sends it: the patient's question is no longer the newest message.
  recordOutbound(t.db, money.id, {
    body: fixedMessage('money_holding', 'en', { humanName: DEFAULT_ASSISTANT_SETTINGS.human_name }),
    author: ASSISTANT,
    delivery: 'sent',
  });
  moneyHandOff(t, money.id, s.billingId);

  const other = recordInbound(t.db, { channel: 'sms', address: '+16025550172', body: 'Please call me about my bill' }).conversation;
  const callback = await bookCallback(
    t.deps,
    { conversation_id: other.id, team_key: 'billing', at: iso(TODAY, '14:00'), phone: '+16025550172', patient_id: patient.id, source: 'staff' },
    SYSTEM,
  );
  at(TODAY, '10:00');
  const digits = patient.phone.replace(/\D/g, '');
  return {
    money: money.id,
    booked: booking.id,
    appointmentId: visit.id,
    patient,
    callbackId: callback.id,
    details: [
      patient.first_name,
      patient.last_name,
      patient.phone,
      digits.slice(1),
      `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`,
      '+14805550171',
      '4805550171',
      '+16025550172',
      '6025550172',
      'How much will the crown cost',
      'Can I get a cleaning',
      'Please call me about my bill',
      'You are booked',
      'Billing callback',
      ...s.providers.values(),
    ],
  };
}

const SLOT_LABEL = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), [A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2} (AM|PM) with .+$/;

// ───────────── the engine, as FD-32's offers test runs it ─────────────

/** Billing calls back 13:00–14:00 on Tuesdays and Wednesdays, one call a slot, 30 minutes ahead. */
const BILLING_HOURS: CallbackHours = { teams: { billing: { days: { tue: [['13:00', '14:00']], wed: [['13:00', '14:00']] }, per_slot: 1 } }, lead_minutes: 30 };
const FLAGS: Classification['flags'] = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };

/** The model the engine asks: no scenario, no flags (the money card's own detector finds the question), a plain reply. */
function scripted(): FakeChatModel {
  return fakeChatModel(async (req) => {
    const system = req.messages[0]?.content ?? '';
    if (system.startsWith('You sort the new messages')) {
      return { content: JSON.stringify({ scenario_key: null, confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Wants help.' }), tool_calls: [] };
    }
    if (system.startsWith('You check a reply')) {
      return { content: JSON.stringify({ price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false }), tool_calls: [] };
    }
    return { content: 'We are open weekdays.', tool_calls: [] };
  });
}

/** The gate's registry with fake providers; the gate stays the one that asks. */
function withFakes(inner: ChannelRegistry, sent: { to: string; body: string }[]): ChannelRegistry {
  const fake = (channel: Channel): ChannelProvider => ({
    channel,
    integrationId: 0,
    from: channel === 'email' ? 'frontdesk@example.com' : '+16025550100',
    async send(to, content) {
      sent.push({ to, body: content.body });
      return { provider_message_id: `${channel}_${sent.length}` };
    },
  });
  const providers: Partial<Record<Channel, ChannelProvider>> = { sms: fake('sms'), email: fake('email'), webchat: fake('webchat'), voice: fake('voice') };
  return { forChannel: (c) => providers[c] ?? inner.forChannel(c), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

/** Patients on file for one number each, English-speaking, from the synced mirror. */
function patients(s: Setup): CrmPatientRow[] {
  return s.t.db
    .prepare(
      `SELECT * FROM crm_patients WHERE status = 'active' AND preferred_language = 'en'
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id`,
    )
    .all() as CrmPatientRow[];
}

const handoffAt = (t: TestApp, id: number): string =>
  t.db.prepare("SELECT at FROM conversation_events WHERE conversation_id = ? AND type = 'handoff' ORDER BY id DESC LIMIT 1").pluck().get(id) as string;

/**
 * The real engine on the app's deps, with FD-32's offer and responder, the scripted model and fake providers. The clock
 * moves on from 10:00 Tuesday, inside opening hours: one second before each message and each turn.
 */
function engineOn(s: Setup, hours: CallbackHours) {
  const { t } = s;
  let clockMs = phx(TODAY, '10:00').getTime();
  setClockForTests(() => clockMs);
  const sent: { to: string; body: string }[] = [];
  t.deps.channels = withFakes(t.deps.channels, sent);
  createTeam(t.db, { key: 'clinical', name: 'Clinical' });
  upsertScenario(t.db, ScenarioInput.parse({ key: 'hours', title: 'Hours', when_applies: 'Hours questions.', steps: '1. Answer.', policy: 'auto', team_key: 'front_office' }));
  saveCallbackHours(t.db, hours);
  const engine = createAssistantEngine(t.deps);
  t.deps.assistant = engine;
  t.deps.handoffOffers = [createCallbackOffer(t.deps)];
  t.deps.replyResponders = [createCallbackResponder(t.deps)];
  t.deps.chatModel = scripted();
  return {
    sent,
    move(ms: number): void {
      clockMs += ms;
    },
    writes(address: string, body: string): number {
      clockMs += 1_000;
      return recordInbound(t.db, { channel: 'sms', address, body }).conversation.id;
    },
    async turn(id: number) {
      clockMs += 1_000;
      return engine.runTurn(id, { signal: new AbortController().signal });
    },
  };
}

/**
 * A Dentrix process of the test's own, with only three invented patients on the waitlist for a prophy (each with a number
 * of their own and no visit to come), and FD-31's fake providers on the app.
 */
async function fillDay() {
  // The dataset is made for the clock's day, which the previous test's cleanup has put back to the real one.
  at(TODAY, '10:00');
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  // Only this test's invented entries are on the waitlist.
  for (const w of mocks.store.list<WaitlistEntry>('waitlist')) mocks.store.remove('waitlist', w.id);
  const s = await setup({ dentrix: true, mocks });
  const { t } = s;
  // FD-31's engine, as its offers test runs it: the offer responder reads the YES in code, so the model is never asked.
  const sent: { to: string; body: string }[] = [];
  t.deps.channels = withFakes(t.deps.channels, sent);
  createTeam(t.db, { key: 'clinical', name: 'Clinical' });
  upsertScenario(
    t.db,
    ScenarioInput.parse({ key: 'cancellation_fill', title: 'Cancellation fill', when_applies: 'A visit was cancelled.', steps: '1. Offer the time.', policy: 'auto', team_key: 'front_office' }),
  );
  // Three invented patients on the waitlist, each with a number of their own and no visit to come.
  const free = t.db
    .prepare(
      `SELECT * FROM crm_patients p WHERE status = 'active' AND preferred_language = 'en' AND phone IS NOT NULL
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
         AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date >= ? AND a.status != 'cancelled')
       ORDER BY id LIMIT 3`,
    )
    .all(TODAY) as CrmPatientRow[];
  expect(free).toHaveLength(3);
  free.forEach((p, i) =>
    mocks.store.put<WaitlistEntry>('waitlist', `wl_f${i}`, {
      id: `wl_f${i}`,
      patient_id: p.id,
      appointment_type: 'prophy',
      provider_id: null,
      preferred_days: [],
      preferred_from: null,
      preferred_to: null,
      emergency: false,
      created_at: new Date(phx('2026-09-01', '09:00').getTime() + i * 60_000).toISOString(),
      note: null,
    }),
  );
  return { s, t, mocks, sent, free };
}

describe('GET /api/today', () => {
  it('GET /api/today answers every section for a seeded day', async () => {
    const s = await setup({ dentrix: true });
    const day = await seedDay(s);
    const res = await get(s.t, s.memberCookie);
    expect(res.statusCode).toBe(200);
    const body = res.json<TodayResponse>();

    expect(body).toMatchObject({
      now: iso(TODAY, '10:00'),
      date: TODAY,
      since: iso(MON, '16:30'),
      viewer_first_name: 'Pell',
      office: { state: 'open', opens_at: null, closes_at: iso(TODAY, '16:30') },
      // The booking thread was handled by the assistant alone; the money question was handed off; the callback's
      // thread has had no answer yet.
      handled: { conversations: 3, by_assistant: 1 },
    });

    expect(body.needs.total).toBe(1);
    expect(body.needs.at_risk).toBe(0);
    expect(body.needs.items).toEqual([
      {
        conversation_id: day.money,
        title: `${day.patient.first_name} ${day.patient.last_name}`,
        channel: 'sms',
        team: { key: 'billing', name: 'Billing' },
        priority: 'normal',
        reason: 'Money',
        preview: 'How much will the crown cost?',
        promise: { kind: 'first_reply', due_at: iso(TODAY, '10:10'), state: 'on_track', business_minutes_left: 10 },
      },
    ]);

    expect(body.booked).toMatchObject({ total: 1, from_waitlist: 0, moved: 0 });
    const booking = body.booked.items[0];
    expect(booking).toMatchObject({ conversation_id: day.booked, channel: 'sms', rescheduled: false, via: 'Language not supported' });
    expect(booking?.visit?.appointment_id).toBe(day.appointmentId);
    expect(booking?.visit?.label).toMatch(SLOT_LABEL);
    expect([...s.providers.values()].some((n) => booking?.visit?.label.endsWith(`with ${n}`))).toBe(true);
    expect(booking?.patient_name).toEqual(expect.any(String));

    expect(body.open_time.ok).toBe(true);

    expect(body.callbacks).toEqual([
      expect.objectContaining({
        id: day.callbackId,
        at: iso(TODAY, '14:00'),
        team_key: 'billing',
        state: 'booked',
        outcome: null,
        patient_id: day.patient.id,
        patient_name: `${day.patient.first_name} ${day.patient.last_name}`,
        team_name: 'Billing',
      }),
    ]);
  });

  it("GET /api/today carries the huddle and this morning's reports", async () => {
    const s = await setup({ time: '07:05' });
    const settings = { team_key: 'front_office', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'on' };
    for (const [key, name] of [['morning_huddle', 'Morning huddle'], ['rep_front', 'Front list'], ['rep_admins', 'Admin list']] as const) {
      insertWorkflow(s.t.db, { key, name, description: '', pattern: 'report', kind: null, status: 'on', seeded: false, banner: null }, settings as never, { kind: 'system' });
    }
    const body = { n: 4 };
    const scripted = (key: string, audience: ReportKind['audience']): ReportKind => ({
      key,
      label: key,
      audience,
      async build() {
        throw new Error('not used');
      },
      named: (_db, b) => b,
      pushLine: (b) => `${(b as typeof body).n} patients waiting`,
    });
    // The two extra kinds stand in for FD-52's, which this build may not have: they join the kinds the page reads, for this test.
    const kinds = REPORT_KINDS as ReportKind[];
    const added = [scripted('rep_front', 'team'), scripted('rep_admins', 'admins')];
    kinds.push(...added);
    try {
      const prepared = (key: string, b: unknown) =>
        saveRun(s.t.db, { key, day: TODAY, prepared_at: iso(TODAY, '07:00'), ms: 30, body: b, sources: [{ id: 'mirror', label: 'Mirror', ok: true }], demo_night: false });
      prepared('rep_front', body);
      prepared('rep_admins', body);
      // The huddle's body is read through its kind, so it is stored as the huddle writes it: counts and ids only.
      prepared('morning_huddle', {
        date: TODAY, patients_today: 9, by_provider: [], unconfirmed: [], insurance_unverified: [], high_value: [], balances: 0, medical_alerts: 0,
        open_doctor_minutes: 75, hygiene_openings: [], emergency_block: { state: 'none', until: null }, waitlist_matches: 0, unscheduled_treatment: [],
        prior_auth_outstanding: 0, referrals_outstanding: 0, incomplete_notes: { yesterday: 0, total: 0 }, fill_the_open_time: [],
        totals: { unconfirmed: 0, insurance_unverified: 0, high_value: 0, unscheduled_treatment: 0 },
      });

      const staff = (await get(s.t, s.memberCookie)).json<TodayResponse>();
      expect(staff.huddle).toMatchObject({ key: 'morning_huddle', day: TODAY, prepared_at: iso(TODAY, '07:00') });
      expect(staff.huddle_at).toBe('07:00');
      // The huddle is never listed again, and staff do not get the admins' report.
      expect(staff.reports).toEqual([{ key: 'rep_front', name: 'Front list', prepared_at: iso(TODAY, '07:00'), line: '4 patients waiting' }]);

      const admin = (await get(s.t, s.adminCookie)).json<TodayResponse>();
      expect(admin.reports.map((r) => r.key)).toEqual(['rep_admins', 'rep_front']);
      expect(admin.huddle?.key).toBe('morning_huddle');

      // The next morning there is no huddle yet, and no report: yesterday's is not this morning's.
      saveDemoOffset(s.t.db, 86_400_000);
      const next = (await get(s.t, s.memberCookie)).json<TodayResponse>();
      expect(next.date).toBe('2026-11-11');
      expect(next.huddle).toBeNull();
      expect(next.huddle_at).toBe('07:00');
      expect(next.reports).toEqual([]);
    } finally {
      for (const k of added) kinds.splice(kinds.indexOf(k), 1);
    }
  });

  it("open chair time is Dentrix's free time today, by provider and gap", async () => {
    // Before opening, so the day's whole free time counts and the reserve is still held.
    const s = await setup({ dentrix: true, time: '07:00' });
    const pms = s.t.deps.connectors.forRole('pms');
    if (!pms) throw new Error('no pms connector');
    const raw = await pms.call('get_availability', { from: TODAY, to: TODAY });
    if (!raw.ok) throw new Error(`get_availability failed: ${raw.code}`);

    // What Today should make of it: today's intervals inside 07:30–16:30, without lunch and the held reserve.
    const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const toTime = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const kept = raw.value.free.filter((f: FreeInterval) => f.date === TODAY && f.block_kind !== 'lunch' && !(f.block_kind === 'emergency_reserve' && f.hold_until !== null));
    const byProvider = new Map<string, { start: string; end: string; minutes: number; block_kind: string; fill: null }[]>();
    for (const f of kept) {
      const start = Math.max(toMin(f.start), toMin('07:30'));
      const end = Math.min(toMin(f.end), toMin('16:30'));
      if (end <= start) continue;
      const gaps = byProvider.get(f.provider_id) ?? [];
      gaps.push({ start: toTime(start), end: toTime(end), minutes: end - start, block_kind: f.block_kind, fill: null });
      byProvider.set(f.provider_id, gaps);
    }
    const expected = [...byProvider.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, gaps]) => {
        gaps.sort((a, b) => (a.start < b.start ? -1 : 1));
        return { provider_id: id, name: s.providers.get(id), minutes: gaps.reduce((n, g) => n + g.minutes, 0), gaps };
      });
    // The dataset has free time for both providers today, hygiene among it.
    expect(expected.length).toBeGreaterThanOrEqual(2);
    expect(expected.flatMap((p) => p.gaps).some((g) => g.block_kind === 'hygiene')).toBe(true);

    const body = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(body.open_time).toEqual({ ok: true, value: { minutes: expected.reduce((n, p) => n + p.minutes, 0), providers: expected } });
    // Every name is the mirror's; no gap has a fill until FD-111.
    if (!body.open_time.ok) throw new Error('open time failed');
    for (const p of body.open_time.value.providers) {
      expect(p.name).toBe(s.providers.get(p.provider_id));
      for (const g of p.gaps) expect(g.fill).toBeNull();
    }

    const morning = body.open_time.value.providers.flatMap((p) => p.gaps.map((g) => g.start));
    expect(morning.some((st) => st < '11:15')).toBe(true);

    // Later in the day, time already past is gone: nothing starts before the next quarter hour. (A fresh session: the
    // clock moved the session's own time too.)
    at(TODAY, '11:07');
    const later = await get(s.t, authCookie(s.t.app, s.t.db, { kind: 'owner' }));
    expect(later.statusCode).toBe(200);
    const laterBody = later.json<TodayResponse>();
    if (!laterBody.open_time.ok) throw new Error('open time failed');
    const starts = laterBody.open_time.value.providers.flatMap((p) => p.gaps.map((g) => g.start));
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.every((st) => st >= '11:15')).toBe(true);
  });

  it("open chair time carries each gap's waitlist fill", async () => {
    const { s, t, mocks, sent, free } = await fillDay();
    const engine = createAssistantEngine(t.deps);
    t.deps.assistant = engine;
    t.deps.replyResponders = [createOfferResponder(t.deps)];
    t.deps.chatModel = scripted();
    let clockMs = phx(TODAY, '10:00').getTime();
    setClockForTests(() => clockMs);
    const pms = t.deps.connectors.forRole('pms');
    if (!pms) throw new Error('no pms connector');

    // The latest prophy visit of the day, at least an hour on: its time is what gets offered.
    const visit = t.db
      .prepare("SELECT * FROM crm_appointments WHERE date = ? AND type = 'prophy' AND status IN ('scheduled', 'confirmed') AND start >= '12:00' ORDER BY start DESC, id LIMIT 1")
      .get(TODAY) as CrmAppointmentRow | undefined;
    if (!visit) throw new Error('no prophy visit later today in the dataset');
    // Nothing is on offer yet: the first sweep only sets when fills began, and no gap has a fill.
    await runFillSweep(t.deps);
    const none = (await get(t, s.memberCookie)).json<TodayResponse>();
    if (!none.open_time.ok) throw new Error('open time failed');
    for (const p of none.open_time.value.providers) for (const g of p.gaps) expect(g.fill).toBeNull();

    // The visit is cancelled in Dentrix after that, and the next sweep offers its time to the three.
    clockMs += 1_000;
    const cancelled = await pms.call('cancel_appointment', { appointment_id: visit.id, reason: 'patient', idempotency_key: `test_cancel:${visit.id}` });
    expect(cancelled.ok).toBe(true);
    expect((await runIncrementalSync(t.deps)).ok).toBe(true);
    await runFillSweep(t.deps);
    const fill = t.db.prepare("SELECT id FROM waitlist_fills WHERE state = 'offering'").pluck().all() as number[];
    expect(fill).toHaveLength(1);

    const gapsOf = (b: TodayResponse) => {
      if (!b.open_time.ok) throw new Error('open time failed');
      return b.open_time.value.providers.flatMap((p) => p.gaps.map((g) => ({ provider_id: p.provider_id, ...g })));
    };
    const holds = (g: { provider_id: string; start: string; end: string }): boolean => g.provider_id === visit.provider_id && g.start <= visit.start && g.end >= visit.end;
    const offered = gapsOf((await get(t, s.memberCookie)).json<TodayResponse>());
    const holder = offered.filter(holds);
    expect(holder).toHaveLength(1);
    expect(holder[0]?.fill).toEqual({ id: fill[0], state: 'offering', offers_out: 3 });
    expect(offered.filter((g) => !holds(g)).length).toBeGreaterThan(0);
    for (const g of offered.filter((x) => !holds(x))) expect(g.fill).toBeNull();

    // The second offer's patient answers NO: that offer is declined, and the fill has two still out.
    const second = t.db.prepare('SELECT id, patient_id FROM waitlist_offers WHERE fill_id = ? AND rank = 2').get(fill[0]) as { id: number; patient_id: string };
    const secondPhone = free.find((p) => p.id === second.patient_id)?.phone;
    if (!secondPhone) throw new Error('the second offer has no patient with a number');
    clockMs += 1_000;
    const noId = recordInbound(t.db, { channel: 'sms', address: secondPhone, body: 'NO' }).conversation.id;
    clockMs += 1_000;
    expect((await engine.runTurn(noId, { signal: new AbortController().signal })).outcome).toBe('replied');
    expect(t.db.prepare('SELECT state FROM waitlist_offers WHERE id = ?').pluck().get(second.id)).toBe('declined');
    const declined = gapsOf((await get(t, s.memberCookie)).json<TodayResponse>()).filter(holds);
    expect(declined).toHaveLength(1);
    expect(declined[0]?.fill).toEqual({ id: fill[0], state: 'offering', offers_out: 2 });

    // The first offer's patient answers YES through the engine's turn: Dentrix books the time, so no gap holds it now.
    const first = t.db.prepare('SELECT patient_id FROM waitlist_offers WHERE fill_id = ? ORDER BY rank LIMIT 1').pluck().get(fill[0]) as string;
    const phone = free.find((p) => p.id === first)?.phone;
    if (!phone) throw new Error('the first offer has no patient with a number');
    clockMs += 1_000;
    const id = recordInbound(t.db, { channel: 'sms', address: phone, body: 'YES' }).conversation.id;
    clockMs += 1_000;
    const turn = await engine.runTurn(id, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('replied');
    expect(t.db.prepare('SELECT state FROM waitlist_fills WHERE id = ?').pluck().get(fill[0])).toBe('filled');

    const after = (await get(t, s.memberCookie)).json<TodayResponse>();
    for (const g of gapsOf(after)) {
      expect(g.provider_id === visit.provider_id && g.start <= visit.start && g.end > visit.start).toBe(false);
      expect(g.fill).toBeNull();
    }
    expect(after.booked.from_waitlist).toBe(1);
  }, 30_000);

  it('without a pms connector open time is no_pms and the rest still answers', async () => {
    const s = await setup();
    at(TODAY, '09:58');
    const c = recordInbound(s.t.db, { channel: 'sms', address: '+15205550173', body: 'Is my plan accepted?' }).conversation;
    moneyHandOff(s.t, c.id, s.billingId);
    at(TODAY, '10:00');

    const res = await get(s.t, s.memberCookie);
    expect(res.statusCode).toBe(200);
    const body = res.json<TodayResponse>();
    expect(body.open_time).toEqual({ ok: false, code: 'no_pms' });
    expect(body.needs.items.map((n) => [n.conversation_id, n.reason])).toEqual([[c.id, 'Money']]);
    expect(body.handled).toEqual({ conversations: 1, by_assistant: 0 });
    expect(body.date).toBe(TODAY);

    // A connector that does not answer: its code, and still 200 for the rest.
    const d = await setup({ down: true });
    const down = await get(d.t, d.memberCookie);
    expect(down.statusCode).toBe(200);
    expect(down.json<TodayResponse>().open_time).toEqual({ ok: false, code: 'unavailable' });
    expect(down.json<TodayResponse>().date).toBe(TODAY);
  });

  it('any signed-in user can read it and the signed-out get 401', async () => {
    const s = await setup();
    expect((await get(s.t, null)).statusCode).toBe(401);
    const owner = await get(s.t, s.owner);
    const admin = await get(s.t, s.adminCookie);
    const member = await get(s.t, s.memberCookie);
    for (const r of [owner, admin, member]) expect(r.statusCode).toBe(200);
    expect(owner.json<TodayResponse>().viewer_first_name).toBeNull();
    expect(admin.json<TodayResponse>().viewer_first_name).toBe('Oriel');
    expect(member.json<TodayResponse>().viewer_first_name).toBe('Pell');
    // Apart from the name (and the headline that carries it) and what the viewer may change, everyone gets the same answer.
    // Nothing is new for anyone here, so the greeting's scope shows no difference.
    const rest = (r: typeof owner) => {
      const t = r.json<TodayResponse>();
      return { ...t, viewer_first_name: null, greeting: { ...t.greeting, headline: '' }, outreach: { ...t.outreach, can_change: false }, demo: { ...t.demo, can_control: false } };
    };
    expect(rest(admin)).toEqual(rest(owner));
    expect(rest(member)).toEqual(rest(owner));
    expect([owner, admin, member].map((r) => r.json<TodayResponse>().outreach.can_change)).toEqual([true, true, false]);
    expect([owner, admin, member].map((r) => r.json<TodayResponse>().demo.can_control)).toEqual([true, true, false]);
  });

  it('demo time moves the date and the window', async () => {
    const s = await setup();
    const before = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(before).toMatchObject({ date: TODAY, since: iso(MON, '16:30'), office: { state: 'open' } });

    // A day ahead: Wednesday 10:00, the window opens at Tuesday's closing.
    saveDemoOffset(s.t.db, 86_400_000);
    const wed = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(wed).toMatchObject({ now: iso('2026-11-11', '10:00'), date: '2026-11-11', since: iso(TODAY, '16:30') });

    // Four days ahead: Saturday is closed, the window opened at Friday's closing, and Monday opens next.
    saveDemoOffset(s.t.db, 4 * 86_400_000);
    const sat = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(sat).toMatchObject({
      date: '2026-11-14',
      since: iso('2026-11-13', '16:30'),
      office: { state: 'closed', opens_at: iso('2026-11-16', '07:30'), closes_at: null },
    });

    // An evening hour back on Tuesday: closed since today's closing, opening tomorrow.
    saveDemoOffset(s.t.db, 9 * 3_600_000);
    const evening = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(evening).toMatchObject({ date: TODAY, since: iso(TODAY, '16:30'), office: { state: 'closed', opens_at: iso('2026-11-11', '07:30') } });
  });

  it('no patient detail reaches the logs', async () => {
    const cap = captureLogger();
    const s = await setup({ dentrix: true, log: cap });
    const day = await seedDay(s);
    const res = await get(s.t, s.memberCookie);
    expect(res.statusCode).toBe(200);
    // The answer does carry the details: the check below would pass on an empty day otherwise.
    expect(res.body).toContain(day.patient.last_name);
    expect(res.body).toContain('How much will the crown cost');

    const lines = cap.lines();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const text = JSON.stringify(line);
      for (const detail of day.details) expect(text, `a log line carries "${detail}"`).not.toContain(detail);
    }
    // Today's own line: the route, the status and the time it took, nothing else.
    const own = lines.filter((l) => l.route === 'GET /api/today');
    expect(own).toHaveLength(1);
    const custom = Object.keys(own[0] ?? {}).filter((k) => !['level', 'time', 'pid', 'hostname', 'reqId', 'msg'].includes(k));
    expect(custom.sort()).toEqual(['ms', 'route', 'status']);
    expect(own[0]).toMatchObject({ route: 'GET /api/today', status: 200, ms: expect.any(Number) });
  });

  it("a fill that takes a whole gap shows on that gap, and not on its provider's later gap", async () => {
    const { s, t } = await fillDay();
    const gapsOf = (b: TodayResponse) => {
      if (!b.open_time.ok) throw new Error('open time failed');
      return b.open_time.value.providers.flatMap((p) => p.gaps.map((g) => ({ provider_id: p.provider_id, ...g })));
    };
    const before = gapsOf((await get(t, s.memberCookie)).json<TodayResponse>());
    // A hygiene gap long enough for a prophy (an hour), with another gap of the same provider after it today.
    const gap = before.find((g) => g.block_kind === 'hygiene' && g.minutes >= 60 && before.some((x) => x.provider_id === g.provider_id && x.start >= g.end));
    if (!gap) throw new Error('no hygiene gap with a later gap of its provider in the dataset');
    const later = before.find((x) => x.provider_id === gap.provider_id && x.start >= gap.end);
    expect(later).toBeDefined();

    // FD-60's path, as the open-time test of the queries makes it: the fill is exactly this gap, and no cancellation.
    const fill = await startFill(
      t.deps,
      { date: TODAY, start: gap.start, end: gap.end, provider_id: gap.provider_id, type: 'prophy', patient_id: null },
      { ref: `gap:${TODAY}:${gap.provider_id}:${gap.start}`, actor: SYSTEM },
    );
    expect(fill).toMatchObject({ state: 'offering', start: gap.start, end: gap.end, provider_id: gap.provider_id });
    const out = fill.offers.filter((o) => o.state === 'sent').length;
    expect(out).toBeGreaterThan(0);

    const after = gapsOf((await get(t, s.memberCookie)).json<TodayResponse>());
    const on = (g: { provider_id: string; start: string }) => after.find((x) => x.provider_id === g.provider_id && x.start === g.start);
    expect(on(gap)?.fill).toEqual({ id: fill.id, state: 'offering', offers_out: out });
    expect(on(later as { provider_id: string; start: string })?.fill).toBeNull();
    for (const g of after.filter((x) => !(x.provider_id === gap.provider_id && x.start === gap.start))) expect(g.fill).toBeNull();
  }, 30_000);

  it('a money hand-off made by the engine is under Needs a person with its 15-minute clock until a staff reply', async () => {
    const s = await setup({ dentrix: true });
    const e = engineOn(s, BILLING_HOURS);
    const [p, q] = patients(s);
    if (!p?.phone || !q?.phone) throw new Error('no patients in the mirror');

    const id = e.writes(p.phone, 'How much will the crown cost?');
    expect((await e.turn(id)).outcome).toBe('handed_off');
    expect(getConversation(s.t.db, id)).toMatchObject({ assistant: 'on' });
    const handedAt = handoffAt(s.t, id);
    const due = new Date(Date.parse(handedAt) + 15 * 60_000).toISOString(); // 10:00, inside opening hours
    const need = (body: TodayResponse, cid: number) => body.needs.items.find((n) => n.conversation_id === cid);

    const first = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(first.needs).toMatchObject({ total: 1, at_risk: 0 });
    expect(need(first, id)).toMatchObject({
      reason: 'Money',
      team: { key: 'billing', name: 'Billing' },
      // The patient's own words, though the card has since offered a callback.
      preview: 'How much will the crown cost?',
      promise: { kind: 'first_reply', due_at: due, state: 'on_track', business_minutes_left: 15 },
    });

    // Eleven minutes later: four left, at risk.
    e.move(11 * 60_000);
    const later = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(need(later, id)?.promise).toEqual({ kind: 'first_reply', due_at: due, state: 'at_risk', business_minutes_left: 4 });
    expect(later.needs.at_risk).toBe(1);

    // A staff reply answers it: off the list, and the conversation owes nothing.
    e.move(1_000);
    const replied = await s.t.app.inject({ method: 'POST', url: `/api/inbox/${id}/reply`, headers: { cookie: s.memberCookie }, payload: { body: 'Let me look at that for you.', client_ref: 'fd35-r1' } });
    expect(replied.statusCode).toBe(200);
    expect(need((await get(s.t, s.memberCookie)).json<TodayResponse>(), id)).toBeUndefined();
    expect(getConversation(s.t.db, id)?.promise_kind).toBeNull();

    // With no callback hours the card sends its holding message instead of an offer, and the hand-off is listed the same.
    saveCallbackHours(s.t.db, { teams: {}, lead_minutes: 30 });
    const id2 = e.writes(q.phone, 'What does a crown cost?');
    expect((await e.turn(id2)).outcome).toBe('handed_off');
    expect(e.sent.filter((m) => m.to === q.phone).map((m) => m.body)).toEqual([fixedMessage('money_holding', 'en', { humanName: DEFAULT_ASSISTANT_SETTINGS.human_name })]);
    expect(getConversation(s.t.db, id2)).toMatchObject({ assistant: 'on' });
    const due2 = new Date(Date.parse(handoffAt(s.t, id2)) + 15 * 60_000).toISOString();
    const second = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(second.needs).toMatchObject({ total: 1, at_risk: 0 });
    expect(need(second, id2)).toMatchObject({
      reason: 'Money',
      team: { key: 'billing', name: 'Billing' },
      // The holding message went out after it; the row still shows what the patient asked.
      preview: 'What does a crown cost?',
      promise: { kind: 'first_reply', due_at: due2, state: 'on_track', business_minutes_left: 15 },
    });
  });

  it('a picked callback shows under Callbacks, and recording its outcome does not bring the hand-off back', async () => {
    const s = await setup({ dentrix: true });
    const e = engineOn(s, BILLING_HOURS);
    const [p] = patients(s);
    if (!p?.phone) throw new Error('no patients in the mirror');
    const id = e.writes(p.phone, 'How much will the crown cost?');
    expect((await e.turn(id)).outcome).toBe('handed_off');

    // The patient picks the second time offered.
    e.writes(p.phone, '2');
    expect((await e.turn(id)).outcome).toBe('replied');
    const picked = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(picked.needs.items.map((n) => n.conversation_id)).not.toContain(id);
    const callback = picked.callbacks.find((c) => c.conversation_id === id);
    expect(callback).toMatchObject({ team_key: 'billing', state: 'booked' });
    if (!callback) throw new Error('no callback');

    e.move(60_000);
    const outcome = await s.t.app.inject({ method: 'POST', url: `/api/callbacks/${callback.id}/outcome`, headers: { cookie: s.memberCookie }, payload: { outcome: 'reached' } });
    expect(outcome.statusCode).toBe(200);
    const after = (await get(s.t, s.memberCookie)).json<TodayResponse>();
    expect(after.needs.items.map((n) => n.conversation_id)).not.toContain(id);
    expect(getConversation(s.t.db, id)?.promise_kind).toBeNull();
  });

  it('a Dentrix call that never answers gives open time `timeout` in about 5 s, and every other section answers', async () => {
    const s = await setup();
    // The other sections: a need, a booking, a callback.
    at(TODAY, '09:58');
    const c = recordInbound(s.t.db, { channel: 'sms', address: '+16235550181', body: 'Is my plan accepted?' }).conversation;
    moneyHandOff(s.t, c.id, s.billingId);
    addEvent(s.t.db, c.id, 'visit_booked', { appointment_id: 'apt_x', rescheduled: false, via: 'hours' }, ASSISTANT);
    const c2 = recordInbound(s.t.db, { channel: 'sms', address: '+16235550182', body: 'Call me please' }).conversation;
    await bookCallback(s.t.deps, { conversation_id: c2.id, team_key: 'billing', at: iso(TODAY, '14:00'), phone: '+16235550182', patient_id: null, source: 'staff' }, SYSTEM);
    at(TODAY, '10:00');

    // A pms client whose get_availability does not answer: it settles when its signal aborts, as the real client's
    // callTool does, or by itself after 9 s with no free time.
    const seen: { reason: string | null } = { reason: null };
    const timers: NodeJS.Timeout[] = [];
    const fakePms = {
      call(_tool: string, _args: unknown, signal?: AbortSignal) {
        return new Promise((resolve) => {
          timers.push(setTimeout(() => resolve({ ok: true, value: { free: [] } }), 9_000));
          signal?.addEventListener('abort', () => {
            seen.reason = (signal.reason as Error | undefined)?.name ?? String(signal.reason);
            resolve({ ok: false, code: 'timeout' });
          });
        });
      },
    };
    cleanups.push(() => timers.forEach((x) => clearTimeout(x)));
    const real = s.t.deps.connectors;
    s.t.deps.connectors = new Proxy(real, {
      get(target, prop) {
        if (prop === 'forRole') return (role: string) => (role === 'pms' ? fakePms : target.forRole(role as 'pms'));
        const v = Reflect.get(target, prop) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });

    const res = await get(s.t, s.memberCookie);
    expect(res.statusCode).toBe(200);
    const body = res.json<TodayResponse>();
    expect(body.open_time).toEqual({ ok: false, code: 'timeout' });
    expect(seen.reason).toBe('TimeoutError');
    expect([body.needs.total, body.booked.total, body.callbacks.length, body.handled.conversations]).toEqual([1, 1, 1, 2]);
  }, 20_000);

  it('a Dentrix that accepts the connection and never answers gives open time `timeout` before the connector\'s connect limit', async () => {
    const silent = http.createServer(() => {});
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', () => r()));
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          silent.closeAllConnections();
          silent.close(() => r());
        }),
    );
    at(TODAY, '10:00');
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: `http://127.0.0.1:${(silent.address() as AddressInfo).port}`, MOCK_DENTRIX_TOKEN: 'not-a-token' });
    const t = await buildTestApp({ env });
    cleanups.push(() => t.cleanup());
    seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));

    const started = Date.now();
    const res = await get(t, authCookie(t.app, t.db, { kind: 'owner' }));
    const took = Date.now() - started;
    expect(res.statusCode).toBe(200);
    expect(res.json<TodayResponse>().open_time).toEqual({ ok: false, code: 'timeout' });
    expect(took).toBeLessThan(CLIENT_LIMITS.connectMs - 1_000);
  }, 20_000);
});
