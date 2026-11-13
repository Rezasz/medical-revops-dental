// Demo 2 end to end (plan FD-62, spec §11 "Demo moments"): after "Play the night", Today opens "Good morning, {first
// name} — 3 items need you" for a crown financing question, a VA authorization and an unsigned note; and the rest of M4
// on the same composed app: workflows, exceptions and reports, ⌘K with proposals, Pause all outreach and demo time. The
// stack is FD-36's (stack.ts): the mocks process's modules and the app composed as main.ts composes it, with the clock
// frozen on Tuesday 2026-11-10 at 15:00 in Phoenix and shared with the mocks. Only the language model is a script
// (script.ts, demo2Model); the scheduler is never started, and a case ticks it where it says.
//
// The file names no staff member and no patient: the admin is found by role and the headline's first name is read from
// the API; the billing staff member is made here with an invented name; patients are the mock practice's generated
// (fictional) ones, picked by what a case needs.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  AskApi,
  CreateStaffResponse,
  DemoApi,
  DailyReport,
  ExceptionActionResult,
  ExceptionView,
  HuddleBody,
  InboxApi,
  NightView,
  PatientRecord,
  PatternLive,
  ProposalView,
  ReferralsApi,
  StaffMember,
  TodayResponse,
} from '../../server/src/contracts.js';
import { runIncrementalSync } from '../../server/src/crm/sync.js';
import type { Db } from '../../server/src/db/index.js';
import { startNight } from '../../server/src/demo/night.js';
import { envSchema } from '../../server/src/env.js';
import { isOptedOut } from '../../server/src/gate/optOut.js';
import type { Appointment, IncompleteNote, Patient, PatientDocument } from '../../server/src/integrations/contracts/pms.js';
import { mocksEnvSchema } from '../../server/src/mocks/env.js';
import { listMockMessages } from '../../server/src/mocks/messaging/module.js';
import { MOCK_MODULES } from '../../server/src/mocks/modules.js';
import { demo2Model, type ScriptedModel } from './script.js';
import { appEnvFor, HARNESS_VARIABLES, mocksEnvFor, newSecrets, startStack, type Stack } from './stack.js';

const RUNBOOK = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'demo-2.md');
/** Tuesday 2026-11-10 at 15:00 in Phoenix (UTC−7 all year): the afternoon before Play the night. */
const DEMO2_START = '2026-11-10T15:00:00-07:00';
const MINUTE = 60_000;
/** The night is played once per stack, in a beforeAll: about 10 s alone, more under load (FD-48's own beforeAll). */
const NIGHT_HOOK_MS = 120_000;
/** A stack's start and its case's setup ticks, in a beforeAll. */
const STACK_HOOK_MS = 60_000;

// ───────────── reading the stack ─────────────

/** A staff admin, found by role. */
const adminId = (db: Db): number => db.prepare("SELECT id FROM agents WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").pluck().get() as number;

const mockPatient = (s: Stack, id: string): Patient => {
  const p = s.mocks.store.get<Patient>('patient', id);
  if (!p) throw new Error(`the mock practice has no patient ${id}`);
  return p;
};

/** The conversation a patient's number has with the practice by SMS. */
const conversationOf = (db: Db, phone: string): number =>
  db.prepare("SELECT id FROM conversations WHERE kind = 'patient' AND channel = 'sms' AND address = ?").pluck().get(phone) as number;

/** The operations items of a check type, open, by conversation id. */
const openItemsOf = (db: Db, opsType: string): { id: number; created_at: string }[] =>
  db.prepare("SELECT id, created_at FROM conversations WHERE kind = 'operations' AND ops_type = ? AND status != 'resolved' ORDER BY id").all(opsType) as { id: number; created_at: string }[];

const exceptionRow = (db: Db, conversationId: number): { check_key: string; ref: string; patient_id: string | null; appointment_id: string | null; state: string; reason: string | null } =>
  db.prepare('SELECT check_key, ref, patient_id, appointment_id, state, reason FROM exception_checks WHERE conversation_id = ?').get(conversationId) as {
    check_key: string;
    ref: string;
    patient_id: string | null;
    appointment_id: string | null;
    state: string;
    reason: string | null;
  };

/** What the mocks' night fired, by rule: the patient (or, for day_close, the visit) of each. */
function firedOf(s: Stack): Map<string, string> {
  const keys = s.mocks.store.get<{ fired: string[] }>('night', 'state')?.fired ?? [];
  const out = new Map<string, string>();
  for (const k of keys) {
    const parts = k.split(':');
    if (parts.length === 2) out.set(parts[0] as string, parts[1] as string);
  }
  return out;
}

/** Every SMS the mock provider holds with a number, oldest first. */
const smsWith = (s: Stack, phone: string) =>
  listMockMessages(s.mocks.ctx, { channel: 'sms' })
    .filter((m) => (m.direction === 'inbound' ? m.from : m.to) === phone)
    .sort((a, b) => a.seq - b.seq);

interface LogWatch {
  patients: Patient[];
  texts: string[];
}

/**
 * No patient detail and no text in anything the app logged: each patient's name, phone, email and date of birth, and
 * every message text, narrative and proposal body the case used. The list is built from what the case touched.
 */
function expectCleanLog(s: Stack, w: LogWatch): void {
  const log = s.log.text();
  expect(log.length, 'the app logged nothing').toBeGreaterThan(0);
  const details = w.patients.flatMap((p) => [p.phone, p.phone?.replace(/\D/g, '').slice(-10), p.email, p.date_of_birth, `${p.first_name} ${p.last_name}`]).filter((d): d is string => typeof d === 'string' && d !== '');
  expect(details.filter((d) => log.includes(d)), 'a patient detail is in the log').toEqual([]);
  const word = (x: string): RegExp => new RegExp(`(?<![\\p{L}])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'u');
  const names = w.patients.flatMap((p) => [p.first_name, p.last_name]).filter((n) => n.length >= 3);
  expect(names.filter((n) => word(n).test(log)), "a patient's name is in the log").toEqual([]);
  const texts = w.texts.map((t) => t.trim()).filter((t) => t.length >= 8);
  expect(texts.filter((t) => log.includes(t)), 'a text is in the log').toEqual([]);
}

const expectScriptClean = (m: ScriptedModel): void => expect(m.failures).toEqual([]);

/** One exception action as a signed-in person, through the route Today's buttons call. */
async function act(s: Stack, cookie: string, id: number, name: string, body: { input?: Record<string, unknown>; dry_run?: boolean } = {}): Promise<{ status: number; body: ExceptionActionResult }> {
  const r = await s.api<ExceptionActionResult>('POST', `/api/exceptions/${id}/actions/${name}`, { cookie, body });
  return { status: r.status, body: r.body };
}

const exceptionView = async (s: Stack, cookie: string, id: number): Promise<ExceptionView> =>
  (await s.api<{ exception: ExceptionView }>('GET', `/api/exceptions/${id}`, { cookie })).body.exception;

const live = async (s: Stack, cookie: string, key: string): Promise<PatternLive> => {
  const r = await s.api<{ live: PatternLive }>('GET', `/api/workflows/${key}/live`, { cookie });
  expect(r.status, `${key} live`).toBe(200);
  return r.body.live;
};

/** A staff member the owner creates in a team (an invented name), signed in. */
async function newTeamMember(s: Stack, teamKey: string, who: { first: string; last: string; whatsapp: string }): Promise<{ id: number; cookie: string }> {
  const owner = await s.ownerCookie();
  const made = await s.api<CreateStaffResponse>('POST', '/api/staff', {
    cookie: owner,
    body: { first_name: who.first, last_name: who.last, email: `${who.first.toLowerCase()}.${who.last.toLowerCase()}@example.com`, whatsapp: who.whatsapp, active: true, role: 'staff', title: null },
  });
  expect(made.status, 'staff created').toBe(200);
  const id = made.body.member.id;
  const teams = (await s.api<{ teams: { id: number; key: string; members: { staff_id: number; is_lead: boolean }[] }[] }>('GET', '/api/teams', { cookie: owner })).body.teams;
  const team = teams.find((t) => t.key === teamKey);
  if (!team) throw new Error(`the seed has no ${teamKey} team`);
  const put = await s.api('PUT', `/api/teams/${team.id}/members`, { cookie: owner, body: { members: [...team.members.map((m) => ({ staff_id: m.staff_id, is_lead: m.is_lead })), { staff_id: id, is_lead: false }] } });
  expect(put.status, 'team members').toBe(200);
  return { id, cookie: await s.staffCookie(id) };
}

// ───────────── the night and the morning (cases 1 and 2): one stack, the night played once ─────────────

interface Night {
  s: Stack;
  model: ScriptedModel;
  admin: { id: number; cookie: string; firstName: string };
  /** the open items the 15:00 tick left, by ops type, before the night */
  before: Map<string, number[]>;
  /** the VA items the 15:00 tick opened: the stock backlog */
  backlog: { id: number; created_at: string }[];
  night: NightView;
  today: TodayResponse;
}

describe('Demo 2 · the night and the morning', () => {
  let n: Night;

  beforeAll(async () => {
    const model = demo2Model();
    const s = await startStack({ model, at: DEMO2_START });
    try {
      const db = s.deps.db;
      const id = adminId(db);
      const cookie = await s.staffCookie(id);
      const owner = await s.ownerCookie();
      const staff = (await s.api<StaffMember[]>('GET', '/api/staff', { cookie: owner })).body;
      const firstName = staff.find((m) => m.id === id)?.first_name ?? '';

      // 15:00: the day's work. The nightly checks' first runs (the stock VA backlog among them), today's eligibility,
      // and the cadences' first batch.
      await s.tick();
      const types = db.prepare("SELECT DISTINCT ops_type FROM conversations WHERE kind = 'operations' AND status != 'resolved'").pluck().all() as string[];
      const before = new Map(types.map((t) => [t, openItemsOf(db, t).map((r) => r.id)]));
      const backlog = openItemsOf(db, 'exc_va_authorization');

      // Play the night as FD-48's button does, and wait for it.
      const night = await startNight(s.deps, { kind: 'staff', id }).done;
      await s.settle();
      const today = await s.today(cookie);
      n = { s, model, admin: { id, cookie, firstName }, before, backlog, night, today };
    } catch (err) {
      await s.stop();
      throw err;
    }
  }, NIGHT_HOOK_MS);

  afterAll(async () => {
    await n?.s.stop();
  });

  /** The patients and texts the night touched, for the log check. */
  function nightWatch(): LogWatch {
    const { s } = n;
    const fired = firedOf(s);
    const ids = [...fired.entries()].filter(([rule]) => rule !== 'day_close').map(([, p]) => p);
    const visit = fired.get('day_close');
    const notePatient = visit ? s.mocks.store.get<Appointment>('appointment', visit)?.patient_id : undefined;
    const patients = [...new Set([...ids, ...(notePatient ? [notePatient] : [])])].map((p) => mockPatient(s, p));
    const texts = patients.flatMap((p) => (p.phone ? smsWith(s, p.phone).map((m) => m.body) : []));
    return { patients, texts };
  }

  it('after Play the night Today opens on exactly three new items: the crown question, a VA authorization and an unsigned note', async () => {
    const { s, night, today, backlog, admin } = n;
    const db = s.deps.db;
    expectScriptClean(n.model);

    // The 15:00 tick opened the stock VA backlog (PM consult 34): some items, every one before the closing.
    expect(backlog.length).toBeGreaterThan(0);
    for (const b of backlog) expect(b.created_at < night.from, `VA item ${b.id} opened ${b.created_at}`).toBe(true);

    // The night ran from the closing to Wednesday 07:00, and is done.
    expect(night).toMatchObject({ state: 'done', error: null, at: night.to });
    expect(today.now).toBe(night.to);
    expect(today.date).toBe('2026-11-11');
    expect(today.since).toBe(night.from);

    // The three items, and nothing else opened since the closing.
    const fired = firedOf(s);
    const crownPatient = mockPatient(s, fired.get('crown_question') as string);
    const crown = conversationOf(db, crownPatient.phone as string);
    const vaPatient = mockPatient(s, fired.get('va_booking') as string);
    const vaVisit = (db.prepare("SELECT detail FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked'").pluck().all(conversationOf(db, vaPatient.phone as string)) as string[]).map(
      (d) => (JSON.parse(d) as { appointment_id: string }).appointment_id,
    );
    expect(vaVisit, "va_booking's visit").toHaveLength(1);
    const newVa = openItemsOf(db, 'exc_va_authorization').filter((r) => r.created_at >= night.from);
    expect(newVa, 'the night opens one VA item').toHaveLength(1);
    const va = (newVa[0] as { id: number }).id;
    expect(exceptionRow(db, va)).toMatchObject({ check_key: 'va_authorization', appointment_id: vaVisit[0], patient_id: vaPatient.id });
    expect(['authorization_pending', 'authorization_expired']).toContain(exceptionRow(db, va).reason);
    const closedVisit = fired.get('day_close') as string;
    const newNotes = openItemsOf(db, 'exc_unsigned_note').filter((r) => r.created_at >= night.from);
    expect(newNotes, 'the night leaves one unsigned note').toHaveLength(1);
    const note = (newNotes[0] as { id: number }).id;
    const noteRow = exceptionRow(db, note);
    expect(noteRow.check_key).toBe('unsigned_notes');
    const listed = s.mocks.store.list<IncompleteNote>('incomplete_note').find((x) => `note:${x.id}` === noteRow.ref);
    expect(listed?.appointment_id, "the note is on day_close's visit").toBe(closedVisit);

    expect(today.greeting.new_total).toBe(3);
    expect(today.greeting.new_items.map((i) => [i.kind, i.conversation_id])).toEqual(
      expect.arrayContaining([
        ['needs_person', crown],
        ['exception', va],
        ['exception', note],
      ]),
    );
    expect(today.greeting.new_items).toHaveLength(3);
    expect(today.greeting.new_items.find((i) => i.conversation_id === crown)).toMatchObject({ title: 'Money', label: 'Billing' });
    expect(today.greeting.new_items.find((i) => i.conversation_id === va)?.label).toBe('VA authorization');
    expect(today.greeting.new_items.find((i) => i.conversation_id === note)?.label).toBe('Unsigned clinical notes');
    // Needs a person: the crown question, reason Money, team Billing.
    expect(today.needs.items.find((x) => x.conversation_id === crown)).toMatchObject({ reason: 'Money', team: { key: 'billing', name: 'Billing' } });
    const crownItem = (await s.api<InboxApi['GET /api/inbox/:id']['res']>('GET', `/api/inbox/${crown}`, { cookie: admin.cookie })).body.conversation;
    // Handed to Billing with the assistant still on, so FD-32's responder reads the patient's pick of a callback time
    // (PM consult 11; the contract's "assistant paused" predates it).
    expect(crownItem).toMatchObject({ team: { key: 'billing' }, assistant: 'on' });
    // Nothing else was opened since the closing: one hand-off, and the two check items.
    const handoffs = db.prepare("SELECT DISTINCT conversation_id FROM conversation_events WHERE type = 'handoff' AND at >= ?").pluck().all(night.from) as number[];
    expect(handoffs).toEqual([crown]);
    const opened = db.prepare("SELECT c.id FROM exception_checks e JOIN conversations c ON c.id = e.conversation_id WHERE c.created_at >= ? AND c.status != 'resolved' ORDER BY c.id").pluck().all(night.from) as number[];
    expect(opened).toEqual([va, note].sort((a, b) => a - b));
    // Today's exceptions flag exactly those two as new; every other open item began before the closing.
    expect(today.exceptions.new_total).toBe(2);
    for (const e of today.exceptions.items) expect(e.is_new, `item ${e.conversation_id}`).toBe([va, note].includes(e.conversation_id));

    // The headline, with the admin's first name as the staff list gives it.
    expect(admin.firstName.length).toBeGreaterThan(0);
    expect(today.viewer_first_name).toBe(admin.firstName);
    expect(today.greeting.headline).toBe(`Good morning, ${admin.firstName} — 3 items need you`);

    expectCleanLog(s, nightWatch());
  });

  it('after Play the night Today opens on exactly three new items · the huddle, the reports and the engines', async () => {
    const { s, today, night } = n;
    const db = s.deps.db;
    // The huddle: today's, prepared at 07:00 (FD-122), every source answered.
    expect(today.huddle_at).toBe('07:00');
    const huddle = today.huddle as DailyReport<HuddleBody>;
    expect(huddle).not.toBeNull();
    expect(huddle.day).toBe(today.date);
    expect(huddle.prepared_at).toBe(night.to);
    expect(huddle.sources.length).toBeGreaterThan(0);
    expect(huddle.sources.filter((x) => !x.ok)).toEqual([]);
    // Its counts are a recount of the mirror, the open items and Dentrix's notes.
    const visits = db.prepare("SELECT patient_id, provider_id, status FROM crm_appointments WHERE date = ? AND status IN ('scheduled', 'confirmed', 'completed')").all(today.date) as { patient_id: string; provider_id: string; status: string }[];
    const byProvider = new Map<string, number>();
    for (const v of visits) byProvider.set(v.provider_id, (byProvider.get(v.provider_id) ?? 0) + 1);
    const openOf = (types: string[]): number => types.reduce((sum, t) => sum + openItemsOf(db, t).length, 0);
    expect({
      patients_today: huddle.body.patients_today,
      by_provider: huddle.body.by_provider.map((p) => [p.provider_id, p.visits]),
      unconfirmed: huddle.body.totals.unconfirmed,
      prior_auth_outstanding: huddle.body.prior_auth_outstanding,
      referrals_outstanding: huddle.body.referrals_outstanding,
      incomplete_notes: huddle.body.incomplete_notes.total,
    }).toEqual({
      patients_today: new Set(visits.map((v) => v.patient_id)).size,
      by_provider: [...byProvider.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      unconfirmed: visits.filter((v) => v.status === 'scheduled').length,
      prior_auth_outstanding: openOf(['exc_prior_auth_ahcccs', 'exc_va_authorization']),
      referrals_outstanding: openOf(['exc_referral']),
      incomplete_notes: s.mocks.store.list<IncompleteNote>('incomplete_note').length,
    });
    expect(huddle.body.patients_today).toBeGreaterThan(0);

    // The treatment list and AR aging were prepared at 06:00 and are on Today, each with its line.
    const six = new Date(Date.parse(night.to) - 60 * MINUTE).toISOString();
    expect(today.reports.map((r) => r.key).sort()).toEqual(['ar_aging', 'treatment_list']);
    for (const r of today.reports) {
      expect(r.prepared_at, r.key).toBe(six);
      expect(r.line.length, r.key).toBeGreaterThan(0);
    }

    // Card 03 starts with the front desk and the exceptions (FD-58), then the huddle (FD-122) and Ask AI (FD-59), as a set.
    const automation = today.engines.cards.find((c) => c.key === 'automation');
    const keys = automation?.lines.map((l) => l.key) ?? [];
    expect(keys.slice(0, 2)).toEqual(['front_desk', 'exceptions']);
    expect(new Set(keys.slice(2, 4))).toEqual(new Set(['morning_huddle', 'ask_ai']));
  });

  it("after Play the night Today opens on exactly three new items · the night's bookings and the STOP", async () => {
    const { s, today, night } = n;
    const db = s.deps.db;
    const fired = firedOf(s);
    // The four yeses and the VA patient were booked by the assistant overnight, each in Dentrix itself.
    const rules = ['recall_yes_1', 'recall_yes_2', 'recall_yes_3', 'recall_es', 'va_booking'];
    const slots = new Set<string>();
    for (const rule of rules) {
      const p = mockPatient(s, fired.get(rule) as string);
      const made = (db.prepare("SELECT actor_kind, detail FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked'").all(conversationOf(db, p.phone as string)) as { actor_kind: string; detail: string }[]).map((e) => ({
        actor_kind: e.actor_kind,
        detail: JSON.parse(e.detail) as { appointment_id: string; via: string },
      }));
      expect(made, rule).toHaveLength(1);
      expect(made[0]?.actor_kind).toBe('assistant');
      const visit = s.mocks.store.get<Appointment>('appointment', made[0]?.detail.appointment_id as string);
      expect(visit, rule).toMatchObject({ patient_id: p.id, type: 'prophy', booked_by: 'assistant', status: 'scheduled' });
      slots.add(`${visit?.date} ${visit?.start} ${visit?.provider_id}`);
    }
    expect(slots.size, 'one chair each').toBe(rules.length);
    // Today counts them, and from_recall is a recount of the bookings through the recall workflow since the closing, read
    // from the database. The four recall yeses are each booked via wf:recall: the night's recall rules answer recall
    // texts only (FD-130, PM consult 41). Case 6 still holds A3.
    const vias = (db.prepare("SELECT detail FROM conversation_events WHERE type = 'visit_booked' AND at >= ?").pluck().all(night.from) as string[]).map((d) => (JSON.parse(d) as { via: string }).via);
    expect(today.booked.total).toBe(vias.length);
    expect(today.booked.from_recall).toBe(vias.filter((v) => v === 'wf:recall').length);
    for (const rule of rules.filter((r) => r !== 'va_booking')) {
      const p = mockPatient(s, fired.get(rule) as string);
      const detail = db.prepare("SELECT detail FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked'").pluck().get(conversationOf(db, p.phone as string)) as string;
      expect((JSON.parse(detail) as { via: string }).via, rule).toBe('wf:recall');
    }

    // STOP: the number is opted out, got one confirmation, and nothing after it through the night.
    const stop = mockPatient(s, fired.get('stop') as string);
    expect(isOptedOut(db, 'sms', stop.phone as string)).toBe(true);
    const mine = smsWith(s, stop.phone as string);
    const at = mine.findIndex((m) => m.direction === 'inbound' && m.body === 'STOP');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(mine.slice(at + 1).map((m) => m.direction)).toEqual(['outbound']);
    expect(db.prepare("SELECT COUNT(*) FROM workflow_run_steps s JOIN workflow_runs w ON w.id = s.run_id WHERE w.subject_id = ? AND s.outcome = 'sent' AND s.at > ?").pluck().get(stop.id, (mine[at] as { at: string }).at)).toBe(0);
  });

  it("after Play the night Today opens on exactly three new items · each pattern's live view", async () => {
    const { s, admin, backlog, night } = n;
    // Cadence: Recall's live diagram, with what it sent.
    const recall = await live(s, admin.cookie, 'recall');
    expect(recall.pattern).toBe('cadence');
    if (recall.pattern !== 'cadence') return;
    expect(recall.cadence.steps.reduce((sum, x) => sum + x.sent_30d, 0)).toBeGreaterThan(0);
    // Exception: VA authorization counts the one opened since the closing plus the 15:00 tick's backlog.
    const va = await live(s, admin.cookie, 'va_authorization');
    expect(va.pattern).toBe('exception');
    if (va.pattern !== 'exception') return;
    const stillOpen = openItemsOf(s.deps.db, 'exc_va_authorization');
    expect(stillOpen.filter((r) => r.created_at < night.from).map((r) => r.id)).toEqual(backlog.map((b) => b.id));
    expect(va.exception.open).toBe(backlog.length + 1);
    // Report: the huddle, last prepared at 07:00 today.
    const huddle = await live(s, admin.cookie, 'morning_huddle');
    expect(huddle.pattern).toBe('report');
    if (huddle.pattern !== 'report') return;
    expect(huddle.report.last).toMatchObject({ day: '2026-11-11', prepared_at: night.to });
  });

  it('the three morning items are worked to done, and the greeting goes to none', async () => {
    const { s, admin, night } = n;
    const db = s.deps.db;
    const fired = firedOf(s);
    const watch = nightWatch();
    const crownPatient = mockPatient(s, fired.get('crown_question') as string);
    const crown = conversationOf(db, crownPatient.phone as string);
    const va = (openItemsOf(db, 'exc_va_authorization').find((r) => r.created_at >= night.from) as { id: number }).id;
    const note = (openItemsOf(db, 'exc_unsigned_note').find((r) => r.created_at >= night.from) as { id: number }).id;

    // The crown: a billing staff member (made here, an invented name) replies, and it leaves Needs a person.
    const billing = await newTeamMember(s, 'billing', { first: 'Odalric', last: 'Penhallow', whatsapp: '+16025550177' });
    const reply = 'Good morning. Yes, we offer payment plans for crowns. I will call you this morning to set one up.';
    const sent = await s.api<InboxApi['POST /api/inbox/:id/reply']['res']>('POST', `/api/inbox/${crown}/reply`, { cookie: billing.cookie, body: { body: reply, client_ref: 'demo2-billing-reply' } });
    expect(sent.status).toBe(200);
    expect(sent.body.decision.outcome).toBe('sent');
    await s.settle();
    expect(smsWith(s, crownPatient.phone as string).at(-1)).toMatchObject({ direction: 'outbound', body: reply });
    expect((await s.today(admin.cookie)).needs.items.find((x) => x.conversation_id === crown)).toBeUndefined();

    // The VA item: the patient carries the label while it is open (FD-125); Check again keeps it open with the same
    // reason; "VA confirmed coverage by phone" resolves it, and the label goes.
    const vaPatient = exceptionRow(db, va).patient_id as string;
    const labels = async (): Promise<string[]> => (await s.api<PatientRecord>('GET', `/api/patients/${vaPatient}`, { cookie: admin.cookie })).body.practice.labels;
    expect(await labels()).toContain('prior-auth-va');
    const reason = (await exceptionView(s, admin.cookie, va)).reason;
    const recheck = await act(s, admin.cookie, va, 'recheck');
    expect(recheck.status).toBe(200);
    expect(recheck.body).toMatchObject({ ok: true, outcome: 'still_failing' });
    const after = await exceptionView(s, admin.cookie, va);
    expect({ resolved: after.resolved, reason: after.reason }).toEqual({ resolved: false, reason });
    const confirmed = await act(s, admin.cookie, va, 'confirmed_by_phone');
    expect(confirmed.body).toMatchObject({ ok: true, outcome: 'confirmed' });
    expect((await exceptionView(s, admin.cookie, va)).resolved).toBe(true);
    // The label follows the patient's open VA items (FD-125): it goes with this one unless another is still open, and
    // any other is the 15:00 backlog's. On the stock data the night's VA patient also has a stage-2 "send the record"
    // item from that backlog, which the payer mock answers `conflict` to, so the label stays (reported, FD-62).
    const others = db
      .prepare("SELECT c.id FROM exception_checks e JOIN conversations c ON c.id = e.conversation_id WHERE e.patient_id = ? AND e.check_key = 'va_authorization' AND c.status != 'resolved' ORDER BY c.id")
      .pluck()
      .all(vaPatient) as number[];
    expect(others).not.toContain(va);
    for (const other of others) expect(n.backlog.map((b) => b.id), `item ${other} is the backlog's`).toContain(other);
    expect((await labels()).includes('prior-auth-va')).toBe(others.length > 0);

    // The unsigned note: Dentrix still lists it, so "Mark signed" refuses; signed on the mock book page, it resolves.
    const noteId = exceptionRow(db, note).ref.replace(/^note:/, '');
    const early = await act(s, admin.cookie, note, 'mark_signed');
    expect(early.body).toMatchObject({ ok: true, outcome: 'still_listed' });
    expect((await exceptionView(s, admin.cookie, note)).resolved).toBe(false);
    await s.sim('POST', `/notes/${noteId}/sign`);
    const signed = await act(s, admin.cookie, note, 'mark_signed');
    expect(signed.body).toMatchObject({ ok: true, outcome: 'signed' });
    expect((await exceptionView(s, admin.cookie, note)).resolved).toBe(true);

    // The greeting goes to none, and the exceptions no longer list the two.
    const today = await s.today(admin.cookie);
    expect(today.greeting.new_total).toBe(0);
    expect(today.greeting.headline).toBe(`Good morning, ${admin.firstName}.`);
    const listedNow = today.exceptions.items.map((e) => e.conversation_id);
    expect(listedNow).not.toContain(va);
    expect(listedNow).not.toContain(note);

    expectScriptClean(n.model);
    expectCleanLog(s, { patients: watch.patients, texts: [...watch.texts, reply] });
  });
});

// ───────────── the rest of M4 (cases 3 to 7): one stack per case ─────────────

/** The connector a case writes through, as the app reaches the mocks. */
function connector<R extends 'pms' | 'payer_portal' | 'referral_network'>(s: Stack, role: R) {
  const c = s.deps.connectors.forRole(role);
  if (!c) throw new Error(`the stack has no ${role} connector`);
  return c;
}

const signal = (): AbortSignal => AbortSignal.timeout(10_000);

async function signedInAdmin(s: Stack): Promise<{ id: number; cookie: string }> {
  const id = adminId(s.deps.db);
  return { id, cookie: await s.staffCookie(id) };
}

/** "Jump to 7:00" or "+N days", as the Demo strip's buttons send it; settles what its tick sent. */
async function jump(s: Stack, cookie: string, body: { to: 'next_0700' } | { days: number }) {
  const r = await s.api<DemoApi['POST /api/demo/time']['res']>('POST', '/api/demo/time', { cookie, body });
  await s.settle();
  return r;
}

/** An active patient of a plan with an x-ray on the chart, from the mock practice. */
function patientWithXray(s: Stack, plan: (p: Patient) => boolean): Patient {
  const xrays = new Set(s.mocks.store.list<PatientDocument>('document').filter((d) => d.kind === 'xray').map((d) => d.patient_id));
  const found = s.mocks.store
    .list<Patient>('patient')
    .filter((p) => p.status === 'active' && plan(p) && xrays.has(p.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1))[0];
  if (!found) throw new Error('the mock practice has no such patient');
  return found;
}

/** Every text the practice sent through the mock provider, oldest first. */
const outbound = (s: Stack) =>
  listMockMessages(s.mocks.ctx, { channel: 'sms' })
    .filter((m) => m.direction === 'outbound')
    .sort((a, b) => a.seq - b.seq);

const sentSteps = (db: Db, workflowKey?: string): number =>
  db
    .prepare(
      `SELECT COUNT(*) FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id JOIN workflows w ON w.id = r.workflow_id
       WHERE s.outcome = 'sent' AND (@key IS NULL OR w.key = @key)`,
    )
    .pluck()
    .get({ key: workflowKey ?? null }) as number;

describe('Demo 2 · the rest of M4', () => {
  let s: Stack | undefined;

  afterEach(async () => {
    await s?.stop();
    s = undefined;
  });

  it('an AHCCCS authorization goes from item to submission to decision', async () => {
    const model = demo2Model();
    const st = (s = await startStack({ model, at: DEMO2_START }));
    const db = st.deps.db;
    const admin = await signedInAdmin(st);
    const pms = connector(st, 'pms');

    // A crown for an AHCCCS patient with an x-ray on the chart, booked in Dentrix through the mock's write tools a week
    // out, and read into the mirror as the CRM's sync reads it.
    const patient = patientWithXray(st, (p) => p.insurance?.plan_type === 'ahcccs');
    const free = await pms.call('get_availability', { from: '2026-11-19', to: '2026-11-25', block_kinds: ['major_production'], min_minutes: 60 }, signal());
    if (!free.ok) throw new Error(`get_availability: ${free.code}`);
    const slot = free.value.free[0];
    if (!slot) throw new Error('no major-production time free');
    const end = `${String(Number(slot.start.slice(0, 2)) + 1).padStart(2, '0')}${slot.start.slice(2)}`;
    const booked = await pms.call(
      'book_appointment',
      { patient_id: patient.id, provider_id: slot.provider_id, operatory_id: slot.operatory_id, date: slot.date, start: slot.start, end, type: 'crown_prep', procedures: ['D2740'], booked_by: 'staff', idempotency_key: 'demo2-ahcccs-crown' },
      signal(),
    );
    if (!booked.ok) throw new Error(`book_appointment: ${booked.code}`);
    const visit = booked.value.appointment;
    await runIncrementalSync(st.deps);

    // "Jump to 7:00": Wednesday 07:00, and the jump's tick runs the 01:30 scan, which raises the item.
    const jumped = await jump(st, admin.cookie, { to: 'next_0700' });
    expect(jumped.status).toBe(200);
    expect(jumped.body).toMatchObject({ now: '2026-11-11T14:00:00.000Z', mocks: 'synced', ticked: true });
    const row = db.prepare("SELECT conversation_id, state, reason FROM exception_checks WHERE check_key = 'prior_auth_ahcccs' AND ref = ?").get(`appt:${visit.id}`) as
      | { conversation_id: number; state: string; reason: string }
      | undefined;
    expect(row, "the crown's item").toMatchObject({ state: 'needed', reason: 'prior_auth_needed' });
    const item = (row as { conversation_id: number }).conversation_id;
    expect(db.prepare('SELECT ops_type, status FROM conversations WHERE id = ?').get(item)).toEqual({ ops_type: 'exc_prior_auth_ahcccs', status: 'open' });

    // Submit: the dry run previews and sends nothing; the real run sends once, with the x-ray and a narrative.
    const view = await exceptionView(st, admin.cookie, item);
    const submit = view.actions.find((a) => a.name === 'submit');
    const documents = submit?.fields.find((f) => f.name === 'documents')?.default;
    const xray = st.mocks.store.list<PatientDocument>('document').filter((d) => d.patient_id === patient.id && d.kind === 'xray').map((d) => d.id);
    expect(documents).toHaveLength(1);
    expect(xray).toContain((documents as string[])[0]);
    const narrative = 'The upper right first molar has a fractured cusp and a large failing filling; a full-coverage crown restores it.';
    const authorizations = (): number => st.mocks.store.list('authorization').length;
    const dry = await act(st, admin.cookie, item, 'submit', { input: { narrative, documents }, dry_run: true });
    expect(dry.body).toMatchObject({ ok: true, outcome: 'submitted', dry_run: true });
    expect(dry.body.ok && dry.body.preview?.map((p) => p.label)).toEqual(['Payer', 'Procedures', 'Documents', 'Narrative']);
    expect(authorizations(), 'the dry run sends nothing').toBe(0);
    const sent = await act(st, admin.cookie, item, 'submit', { input: { narrative, documents } });
    expect(sent.body).toMatchObject({ ok: true, outcome: 'submitted', dry_run: false });
    expect(authorizations()).toBe(1);
    expect((await exceptionView(st, admin.cookie, item)).resolved, 'the item resolves submitted').toBe(true);
    expect(db.prepare("SELECT state FROM exception_checks WHERE ref = ? AND check_key = 'prior_auth_ahcccs'").pluck().get(`appt:${visit.id}`)).toBe('submitted');
    const again = await act(st, admin.cookie, item, 'submit', { input: { narrative, documents } });
    expect(again.body.ok, 'a second submit is refused').toBe(false);
    expect(authorizations(), 'sent once').toBe(1);

    // Two business days of demo time, then an open-hours tick: the follow job asks the portal and records its decision.
    expect((await jump(st, admin.cookie, { days: 2 })).status).toBe(200);
    await st.later(3 * 60 * MINUTE);
    await st.tick();
    const authId = st.mocks.store.list<{ id: string }>('authorization')[0]?.id as string;
    const decided = await connector(st, 'payer_portal').call('get_authorization_status', { authorization_id: authId }, signal());
    if (!decided.ok) throw new Error(`get_authorization_status: ${decided.code}`);
    const status = decided.value.status;
    expect(['approved', 'denied', 'more_info']).toContain(status);
    const after = db.prepare("SELECT state FROM exception_checks WHERE ref = ? AND check_key = 'prior_auth_ahcccs'").pluck().get(`appt:${visit.id}`);
    expect(after).toBe(status);
    const open = openItemsOf(db, 'exc_prior_auth_ahcccs').filter((r) => exceptionRow(db, r.id).ref === `appt:${visit.id}`);
    if (status === 'approved') {
      expect(open, 'approved raises no item').toEqual([]);
      const events = (db.prepare("SELECT detail FROM conversation_events WHERE conversation_id = ? AND type = 'exception'").pluck().all(item) as string[]).map((d) => JSON.parse(d) as { outcome?: string });
      expect(events.map((e) => e.outcome)).toContain('approved');
    } else {
      expect(open, `${status} raises a new item`).toHaveLength(1);
      expect(open[0]?.id).not.toBe(item);
    }

    expectScriptClean(model);
    expectCleanLog(st, { patients: [patient], texts: [narrative] });
  });

  it('a referral is sent after a dry run and followed to scheduled', async () => {
    const model = demo2Model();
    const st = (s = await startStack({ model, at: DEMO2_START }));
    const db = st.deps.db;
    const admin = await signedInAdmin(st);
    const patient = patientWithXray(st, (p) => p.insurance !== null && p.insurance.plan_type !== 'va' && p.insurance.plan_type !== 'ahcccs');
    const reason = 'Persistent pain on the lower left molar after the filling; please evaluate for root canal therapy.';

    // Started from the patient: a draft item.
    const started = await st.api<ReferralsApi['POST /api/referrals']['res']>('POST', '/api/referrals', { cookie: admin.cookie, body: { patient_id: patient.id, specialty: 'endodontics', urgency: 'routine', reason } });
    expect(started.status).toBe(200);
    expect(started.body.referral.state).toBe('draft');
    const ref = started.body.referral.ref;
    const state = (): string => db.prepare("SELECT state FROM exception_checks WHERE check_key = 'referrals' AND ref = ?").pluck().get(ref) as string;
    const sentToNetwork = (): { id: string; specialist_id: string }[] => st.mocks.store.list<{ id: string; specialist_id: string }>('referral');

    /** From an open item: the first specialist the network offers for the plan, then Send, dry run first. */
    async function chooseAndSend(item: number): Promise<string> {
      const choose = (await exceptionView(st, admin.cookie, item)).actions.find((a) => a.name === 'choose_specialist');
      const first = choose?.fields.find((f) => f.name === 'specialist_id')?.options?.[0]?.value;
      expect(typeof first, 'a specialist is offered').toBe('string');
      expect((await act(st, admin.cookie, item, 'choose_specialist', { input: { specialist_id: first } })).body).toMatchObject({ ok: true, outcome: 'chosen' });
      const send = (await exceptionView(st, admin.cookie, item)).actions.find((a) => a.name === 'send');
      const input = { reason: send?.fields.find((f) => f.name === 'reason')?.default as string, documents: send?.fields.find((f) => f.name === 'documents')?.default as string[] };
      expect(input.reason).toBe(reason);
      expect(input.documents).toHaveLength(1);
      const before = sentToNetwork().length;
      const dry = await act(st, admin.cookie, item, 'send', { input, dry_run: true });
      expect(dry.body).toMatchObject({ ok: true, outcome: 'sent', dry_run: true });
      expect(dry.body.ok && dry.body.preview?.map((p) => p.label)).toEqual(['Specialist', 'Urgency', 'Documents', 'Reason']);
      expect(sentToNetwork().length, 'the dry run sends nothing').toBe(before);
      expect((await act(st, admin.cookie, item, 'send', { input })).body).toMatchObject({ ok: true, outcome: 'sent', dry_run: false });
      expect(sentToNetwork().length, 'sent once').toBe(before + 1);
      expect(sentToNetwork().at(-1)?.specialist_id).toBe(first);
      expect((await exceptionView(st, admin.cookie, item)).resolved, 'the item is done once sent').toBe(true);
      expect(state()).toBe('sent');
      return sentToNetwork().at(-1)?.id as string;
    }
    // Every item the referral has had (the case starts only this one); the check row names the latest.
    const itemsOf = (): number[] => db.prepare("SELECT id FROM conversations WHERE kind = 'operations' AND ops_type = 'exc_referral' ORDER BY id").pluck().all() as number[];
    const network = connector(st, 'referral_network');
    const networkStatus = async (id: string): Promise<string> => {
      const r = await network.call('get_referral_status', { referral_id: id }, signal());
      if (!r.ok) throw new Error(`get_referral_status: ${r.code}`);
      return r.value.status;
    };

    let sentId = await chooseAndSend(started.body.referral.conversation_id as number);
    // Followed in open hours as demo time passes: received the next morning, then a business day later the specialist
    // schedules it, or declines it (the stock seed declines the first referral sent): a declined one raises the one
    // item a person must act on, who sends it to the next specialist from there.
    expect((await jump(st, admin.cookie, { to: 'next_0700' })).status).toBe(200);
    await st.later(2 * 60 * MINUTE);
    await st.tick();
    expect(state()).toBe('received');
    expect(itemsOf(), 'received raises no item').toHaveLength(1);
    expect((await jump(st, admin.cookie, { days: 1 })).status).toBe(200);
    await st.later(2 * 60 * MINUTE);
    await st.tick();
    if ((await networkStatus(sentId)) === 'declined') {
      expect(state()).toBe('declined');
      const raised = itemsOf();
      expect(raised, 'a decline raises one item').toHaveLength(2);
      const declined = raised.at(-1) as number;
      expect(db.prepare("SELECT conversation_id FROM exception_checks WHERE check_key = 'referrals' AND ref = ?").pluck().get(ref)).toBe(declined);
      expect((await exceptionView(st, admin.cookie, declined)).resolved).toBe(false);
      sentId = await chooseAndSend(declined);
      expect(sentToNetwork().map((r) => r.specialist_id)[0]).not.toBe(sentToNetwork().at(-1)?.specialist_id);
      await st.later(3 * 60 * MINUTE);
      await st.tick();
      expect(state()).toBe('received');
      expect((await jump(st, admin.cookie, { days: 1 })).status).toBe(200);
      await st.later(60 * MINUTE);
      await st.tick();
    }
    expect(await networkStatus(sentId)).toBe('scheduled');
    expect(state()).toBe('scheduled');
    const referral = (await st.api<ReferralsApi['GET /api/referrals']['res']>('GET', `/api/referrals?patient_id=${patient.id}`, { cookie: admin.cookie })).body.referrals[0];
    expect(referral).toMatchObject({ ref, state: 'scheduled' });
    expect(referral?.appointment_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const raisedBy = itemsOf().length;
    await st.later(30 * MINUTE);
    await st.tick();
    expect(itemsOf().length, 'scheduled raises no item').toBe(raisedBy);
    expect(openItemsOf(db, 'exc_referral')).toEqual([]);

    expectScriptClean(model);
    expectCleanLog(st, { patients: [patient], texts: [reason] });
  });

  it('⌘K summarizes from the data and texts the waitlist only after its maker\'s OK, once', async () => {
    const model = demo2Model();
    const st = (s = await startStack({ model, at: DEMO2_START }));
    const db = st.deps.db;
    const admin = await signedInAdmin(st);
    const billing = await newTeamMember(st, 'billing', { first: 'Odalric', last: 'Penhallow', whatsapp: '+16025550177' });
    const ask = (cookie: string, question: string) => st.api<AskApi['POST /api/ask']['res']>('POST', '/api/ask', { cookie, body: { question } });
    // Wednesday at 09:00, inside the texting window with the day's open time ahead (decision 18).
    expect((await jump(st, admin.cookie, { to: 'next_0700' })).status).toBe(200);
    await st.later(2 * 60 * MINUTE);

    // "Summarize today": the card's figures are Today's, and the sentence cites nothing the tools did not return.
    const summary = await ask(admin.cookie, 'Summarize today');
    expect(summary.status).toBe(200);
    const today = await st.today(admin.cookie);
    const card = summary.body.answer.cards.find((c) => c.type === 'today');
    expect(card?.type === 'today' && Object.fromEntries(card.figures.map((f) => [f.label, f.value]))).toMatchObject({
      Handled: `${today.handled.by_assistant} of ${today.handled.conversations}`,
      Waiting: String(today.needs.total),
      'At risk': String(today.needs.at_risk),
      Booked: String(today.booked.total),
      'From recall': String(today.booked.from_recall),
      'New items': String(today.greeting.new_total),
      Exceptions: String(today.exceptions.total),
    });
    expect(summary.body.answer).toMatchObject({ model: 'used', guarded: false, tools: ['Read today'] });
    expect(summary.body.answer.segments.filter((x) => 'cite' in x)).toEqual([]);

    // "Text the waitlist": one pending proposal, and nothing is sent before its maker's OK.
    const outboxBefore = outbound(st).length;
    const proposed = await ask(admin.cookie, 'Text the waitlist');
    expect(proposed.status).toBe(200);
    const proposals = proposed.body.answer.proposals ?? [];
    expect(proposals).toHaveLength(1);
    const p = proposals[0] as ProposalView;
    expect(p).toMatchObject({ kind: 'text_waitlist', state: 'pending' });
    expect(typeof p.token).toBe('string');
    expect(p.preview.recipients).toBeGreaterThan(0);
    await st.settle();
    expect(outbound(st).length, 'nothing sent before the OK').toBe(outboxBefore);

    // Not the maker: 403. The maker with the token: the offers go through the gate, one per recipient.
    const approve = (cookie: string, token: string | null) => st.api<AskApi['POST /api/ask/proposals/:id/approve']['res']>('POST', `/api/ask/proposals/${p.id}/approve`, { cookie, body: { token } });
    const other = await approve(billing.cookie, p.token);
    expect(other.status).toBe(403);
    expect(outbound(st).length).toBe(outboxBefore);
    const ok = await approve(admin.cookie, p.token);
    expect(ok.status).toBe(200);
    await st.settle();
    // One offer per recipient the card named, each through the gate. The gate holds a second text to a number on the
    // same day (FD-16's daily cap), so a household the ranking names twice gets one (reported, FD-62): the outcome
    // counts what the gate sent.
    const offered = db
      .prepare(
        `SELECT o.id, o.patient_id, o.state, o.expires_at, o.slot, c.address, l.outcome AS gate, l.reason AS held
         FROM waitlist_offers o JOIN conversations c ON c.id = o.conversation_id LEFT JOIN send_log l ON l.client_ref = 'offer:' || o.id ORDER BY o.id`,
      )
      .all() as { id: number; patient_id: string; state: string; expires_at: string; slot: string; address: string; gate: string | null; held: string | null }[];
    expect(offered).toHaveLength(p.preview.recipients);
    const reached = offered.filter((o) => o.gate === 'sent');
    for (const o of offered.filter((x) => x.gate !== 'sent')) {
      expect({ gate: o.gate, held: o.held, shared: reached.some((r) => r.address === o.address) }, `offer ${o.id}`).toEqual({ gate: 'blocked', held: 'daily_cap', shared: true });
    }
    expect(ok.body.proposal).toMatchObject({ state: 'done', outcome: `${reached.length} ${reached.length === 1 ? 'offer' : 'offers'} sent`, token: null });
    const offers = outbound(st).slice(outboxBefore);
    expect(offers.map((o) => o.to).sort()).toEqual(reached.map((o) => o.address).sort());
    const waitlisted = new Set(st.mocks.store.list<{ patient_id: string }>('waitlist').map((e) => e.patient_id));
    const nowAt = (await st.today(admin.cookie)).now;
    for (const o of offered) expect(waitlisted.has(o.patient_id), `${o.patient_id} is on the waitlist`).toBe(true);
    for (const o of reached) {
      expect(o.state).toBe('sent');
      expect(o.expires_at > nowAt, 'an offer is open when it arrives').toBe(true);
    }
    const recipients = offered.map((o) => mockPatient(st, o.patient_id));
    const again = await approve(admin.cookie, p.token);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: 'used' });
    expect(outbound(st).length - outboxBefore, 'nothing more sent').toBe(reached.length);

    // The first recipient's YES books the offered time through the fill.
    const first = reached[0] as (typeof reached)[number];
    const slot = JSON.parse(first.slot) as { date: string; start: string };
    await st.text(first.address, 'YES');
    const visits = st.mocks.store.list<Appointment>('appointment').filter((a) => a.patient_id === first.patient_id && a.date === slot.date && a.start === slot.start && a.status === 'scheduled');
    expect(visits.length, 'the YES booked the offered time').toBe(1);
    expect(db.prepare("SELECT state FROM waitlist_fills ORDER BY id LIMIT 1").pluck().get()).toBe('filled');

    // Each step has its audit row, and the check counts one made and one ran.
    const audit = db.prepare("SELECT action, detail FROM audit_log WHERE target_kind = 'proposal' AND target_id = ? ORDER BY id").all(String(p.id)) as { action: string; detail: string }[];
    expect(audit.map((a) => [a.action, (JSON.parse(a.detail) as { decision?: string }).decision ?? null])).toEqual([
      ['assistant.propose', null],
      ['assistant.decide', 'approve'],
    ]);
    const live = await st.api<{ live: PatternLive }>('GET', '/api/workflows/assistant_proposals/live', { cookie: admin.cookie });
    expect(live.status).toBe(200);
    expect(live.body.live.pattern === 'exception' && { made: live.body.live.exception.checked_7d, ran: live.body.live.exception.by_outcome.done }).toEqual({ made: 1, ran: 1 });

    expectScriptClean(model);
    expectCleanLog(st, { patients: recipients, texts: [...offers.map((o) => o.body), p.preview.message ?? '', 'YES'] });
  });

  it('Pause all outreach stops every workflow send until resumed', async () => {
    const model = demo2Model();
    const st = (s = await startStack({ model, at: DEMO2_START }));
    const db = st.deps.db;
    const admin = await signedInAdmin(st);

    // Paused as Today's button does: a tick inside the send window sends nothing, and recall's runs stay due.
    expect((await st.api('POST', '/api/gate/outreach/pause', { cookie: admin.cookie, body: {} })).status).toBe(200);
    const outboxBefore = outbound(st).length;
    const paused = await st.tick();
    expect(paused.sends).toBe(0);
    expect(sentSteps(db)).toBe(0);
    expect(outbound(st).length).toBe(outboxBefore);
    const runs = (): { id: number; next_due_at: string | null }[] =>
      db.prepare("SELECT r.id, r.next_due_at FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE w.key = 'recall' AND r.state = 'active' ORDER BY r.id").all() as { id: number; next_due_at: string | null }[];
    const due = runs();
    const now = (await st.today(admin.cookie)).now;
    expect(due.filter((r) => r.next_due_at !== null && r.next_due_at <= now).length, "recall's runs due now").toBeGreaterThan(0);
    // A second paused tick a few minutes on: still nothing sent, and no due time moved.
    await st.later(5 * MINUTE);
    expect((await st.tick()).sends).toBe(0);
    expect(runs()).toEqual(due);
    expect(outbound(st).length).toBe(outboxBefore);
    const today = await st.today(admin.cookie);
    expect(today.outreach.paused).toBe(true);

    // Resumed: the next tick sends, recall among them.
    expect((await st.api('POST', '/api/gate/outreach/resume', { cookie: admin.cookie, body: {} })).status).toBe(200);
    expect((await st.today(admin.cookie)).outreach.paused).toBe(false);
    await st.later(5 * MINUTE);
    const resumed = await st.tick();
    expect(resumed.sends).toBeGreaterThan(0);
    expect(sentSteps(db, 'recall')).toBeGreaterThan(0);
    expect(outbound(st).length).toBeGreaterThan(outboxBefore);

    // A recall recipient's yes and pick book through the recall workflow, and Today counts it from recall.
    const run = db
      .prepare("SELECT r.subject_id FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id JOIN workflows w ON w.id = r.workflow_id WHERE w.key = 'recall' AND s.outcome = 'sent' ORDER BY s.id LIMIT 1")
      .pluck()
      .get() as string;
    const patient = mockPatient(st, run);
    const yes = 'Yes please, do you have anything next week?';
    const pick = 'The first one works for me, thanks!';
    await st.text(patient.phone as string, yes);
    await st.text(patient.phone as string, pick);
    const booked = (db.prepare("SELECT detail FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked'").pluck().all(conversationOf(db, patient.phone as string)) as string[]).map((d) => JSON.parse(d) as { via: string });
    expect(booked.map((b) => b.via)).toEqual(['wf:recall']);
    expect((await st.today(admin.cookie)).booked.from_recall).toBe(1);

    expectScriptClean(model);
    expectCleanLog(st, { patients: [patient], texts: smsWith(st, patient.phone as string).map((m) => m.body) });
  });

  it("demo time jumps move the app, the mocks and the web's clock, admins only", async () => {
    const model = demo2Model();
    const st = (s = await startStack({ model, at: DEMO2_START }));
    const db = st.deps.db;
    const admin = await signedInAdmin(st);
    const billing = await newTeamMember(st, 'billing', { first: 'Odalric', last: 'Penhallow', whatsapp: '+16025550177' });
    const before = await st.api<DemoApi['GET /api/demo/time']['res']>('GET', '/api/demo/time', { cookie: admin.cookie });

    // A staff member who is not an admin: 403, and the clock stays.
    const refused = await jump(st, billing.cookie, { to: 'next_0700' });
    expect(refused.status).toBe(403);
    const unchanged = await st.api<DemoApi['GET /api/demo/time']['res']>('GET', '/api/demo/time', { cookie: admin.cookie });
    expect(unchanged.body.offset_ms).toBe(before.body.offset_ms);

    // The admin's "Jump to 7:00": Wednesday 07:00 for the app and the mocks, recorded, and ticked once.
    const jumped = await jump(st, admin.cookie, { to: 'next_0700' });
    expect(jumped.status).toBe(200);
    const target = '2026-11-11T14:00:00.000Z';
    expect(jumped.body).toMatchObject({ now: target, mocks: 'synced', ticked: true, fictional: true, night_running: false });
    expect(Date.parse(jumped.serverTime as string) - Date.parse(target)).toBeGreaterThanOrEqual(0);
    const audit = db.prepare("SELECT detail FROM audit_log WHERE action = 'settings.change' ORDER BY id").pluck().all() as string[];
    expect(audit.map((d) => (JSON.parse(d) as { key?: string }).key)).toEqual(['demo_offset']);
    expect((await st.book()).date, "the mocks' book page reads the same day").toBe('2026-11-11');

    // The next response carries the new time to the web, and Today reads it: the huddle the tick prepared.
    const today = await st.api<TodayResponse>('GET', '/api/today', { cookie: admin.cookie });
    const lag = Date.parse(today.serverTime as string) - Date.parse(target);
    expect(lag, "x-server-time is the jump's time").toBeGreaterThanOrEqual(0);
    expect(lag).toBeLessThan(MINUTE);
    expect(today.body.date).toBe('2026-11-11');
    expect(today.body.huddle?.day).toBe('2026-11-11');
    expect(today.body.huddle?.prepared_at).toBe(target);

    // "+1 day" moves it on by a day; a staff member still cannot.
    const plus = await jump(st, admin.cookie, { days: 1 });
    expect(plus.body).toMatchObject({ now: '2026-11-12T14:00:00.000Z', mocks: 'synced' });
    expect((await jump(st, billing.cookie, { days: 1 })).status).toBe(403);
    expect((await st.book()).date).toBe('2026-11-12');

    expectScriptClean(model);
    expectCleanLog(st, { patients: [], texts: [] });
  });

  it("the stack starts from the runbook's variables", () => {
    expect(existsSync(RUNBOOK), 'docs/demo-2.md exists').toBe(true);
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

    // Each variable the demo 2 stack sets is in it: the app's with the three tokens and the admin token, and the mocks'.
    const secrets = newSecrets();
    const set = [
      ...Object.keys(
        appEnvFor({ appPort: 1, dataDir: 'd', mocksUrl: 'http://127.0.0.1:2', dentrixToken: 't', secrets, ownerPassword: 'p', demo2: { eligibility: 't', payerPortal: 't', referralNetwork: 't', mocksAdmin: 't' } }),
      ),
      ...Object.keys(mocksEnvFor({ appPort: 1, secrets })),
      ...HARNESS_VARIABLES,
    ];
    expect(set.filter((n) => !names.includes(n))).toEqual([]);
    for (const n of ['MOCK_ELIGIBILITY_TOKEN', 'MOCK_PAYER_PORTAL_TOKEN', 'MOCK_REFERRAL_NETWORK_TOKEN', 'MOCKS_ADMIN_TOKEN']) expect(names, n).toContain(n);
  });
});
