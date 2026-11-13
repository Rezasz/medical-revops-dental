import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, makeDeps, seedAgent, testAudience, testCadence, testEnv, TEST_SETTINGS_KEY, type CapturedLog, type TestDeps } from '../../../test/helpers.js';
import { runAction } from '../../actions/run.js';
import { slotLabel } from '../../actions/slots.js';
import { seedChannelsFromEnv } from '../../channels/seed.js';
import { seedConnectorsFromEnv } from '../../connectors/seed.js';
import type { ConversationRow, CrmPatientRow, ProposalKind, SessionUser } from '../../contracts.js';
import { getConversation, recordInbound, updateConversation } from '../../conversations/core.js';
import { createTeam } from '../../conversations/teams.js';
import { runFullSync } from '../../crm/sync.js';
import type { Db } from '../../db/core.js';
import { outreachPaused, setOutreachPaused } from '../../gate/gate.js';
import { parseSettingsKey } from '../../integrations/crypto.js';
import type { WaitlistEntry } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { dentrixModule } from '../../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../../mocks/harness.js';
import { listMockMessages, messagingModule } from '../../mocks/messaging/module.js';
import { fillText } from '../../waitlist/texts.js';
import { createScheduler } from '../../workflows/scheduler.js';
import { insertWorkflow } from '../../workflows/store.js';
import { kindNamed, mayPropose, PROPOSAL_KINDS, type ProposalKindDef } from './kinds.js';
import { offeredTo, PROPOSAL_TOOLS } from './tools.js';

// The five kinds (FD-60): each `prepare` is a dry run that writes nothing, and each `execute` runs the guarded path.
// FD-7's harness with the Dentrix and messaging modules, FD-16's gate over the mock provider, FD-18's mirror synced by
// runFullSync. The clock is frozen first on Tuesday 2026-11-10, 10:00 in Phoenix. Patients are the mock's invented ones;
// staff here are invented names.

const TODAY = '2026-11-10';
const T0 = Date.parse('2026-11-10T17:00:00.000Z');
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
let clockMs = T0;
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  mocks: RunningMocks;
  deps: TestDeps;
  db: Db;
  log: CapturedLog;
  staff: SessionUser;
  admin: SessionUser;
  owner: SessionUser;
}

async function rig(): Promise<Rig> {
  clockMs = T0;
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule, messagingModule] });
  cleanups.push(() => mocks.close());
  const secret = (n: string): string => mocks.ctx.secret(n);
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    MOCK_SMS_API_KEY: secret('MOCK_SMS_API_KEY'),
    MOCK_SMS_WEBHOOK_SECRET: secret('MOCK_SMS_WEBHOOK_SECRET'),
    MOCK_EMAIL_API_KEY: secret('MOCK_EMAIL_API_KEY'),
    MOCK_EMAIL_WEBHOOK_SECRET: secret('MOCK_EMAIL_WEBHOOK_SECRET'),
  });
  const log = captureLogger();
  const { deps, tmp } = makeDeps({ env, log: log.log });
  const real = deps.connectors;
  cleanups.push(async () => {
    await real.close();
    tmp.cleanup();
  });
  seedConnectorsFromEnv(tmp.db, env, KEY);
  seedChannelsFromEnv(tmp.db, env, KEY);
  deps.channels.reload();
  setOutreachPaused(tmp.db, false);
  expect((await runFullSync(deps)).ok).toBe(true);
  for (const [key, name] of [['front_office', 'Front Office'], ['billing', 'Billing'], ['clinical', 'Clinical']] as const) createTeam(tmp.db, { key, name });
  deps.scheduler = createScheduler(deps, { audiences: [testAudience()] });
  // Only the tests' own invented entries are on the waitlist.
  for (const w of mocks.store.list<WaitlistEntry>('waitlist')) mocks.store.remove('waitlist', w.id);
  const s = seedAgent(tmp.db, { first_name: 'Tamsin', last_name: 'Orrell', role: 'staff' });
  const a = seedAgent(tmp.db, { first_name: 'Brio', last_name: 'Halvard', role: 'admin' });
  return { mocks, deps, db: tmp.db, log, staff: { kind: 'staff', staff_id: s.id, role: 'staff' }, admin: { kind: 'staff', staff_id: a.id, role: 'admin' }, owner: { kind: 'owner' } };
}

const signal = (): AbortSignal => new AbortController().signal;
const def = (kind: ProposalKind): ProposalKindDef => kindNamed(kind) as ProposalKindDef;
const prepare = (r: Rig, kind: ProposalKind, input: unknown, cited: readonly number[] = [], user: SessionUser = r.staff) =>
  def(kind).prepare(r.deps, user, def(kind).input.parse(input), { cited: new Set(cited.map(String)) }, signal());

/** Active patients with a number of their own and no visit to come, in id order. */
function freePatients(r: Rig, n: number): CrmPatientRow[] {
  const rows = r.db
    .prepare(
      `SELECT * FROM crm_patients p WHERE status = 'active' AND preferred_language = 'en' AND phone IS NOT NULL
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
         AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date >= ? AND a.status != 'cancelled')
       ORDER BY id LIMIT ?`,
    )
    .all(TODAY, n) as CrmPatientRow[];
  if (rows.length < n) throw new Error('not enough patients in the dataset');
  return rows;
}

let entrySeq = 0;
function onList(r: Rig, p: CrmPatientRow, over: Partial<WaitlistEntry> = {}): WaitlistEntry {
  entrySeq += 1;
  const e: WaitlistEntry = {
    id: `wl_k${String(entrySeq).padStart(3, '0')}`,
    patient_id: p.id,
    appointment_type: 'prophy',
    provider_id: null,
    preferred_days: [],
    preferred_from: null,
    preferred_to: null,
    emergency: false,
    created_at: new Date(Date.parse('2026-09-01T16:00:00.000Z') + entrySeq * 60_000).toISOString(),
    note: null,
    ...over,
  };
  r.mocks.store.put('waitlist', e.id, e);
  return e;
}

/** A patient's SMS thread, linked and verified as the inbox would leave it. */
function threadOf(r: Rig, p: Pick<CrmPatientRow, 'id' | 'phone'>, body = 'Hi, a question about my visit'): ConversationRow {
  const c = recordInbound(r.db, { channel: 'sms', address: p.phone as string, body, provider_message_id: `k-${p.id}-${Math.random()}` }).conversation;
  return updateConversation(r.db, c.id, { patient_id: p.id, identity: 'verified' }, { kind: 'system' });
}

/** A patient with a visit to come and a number of their own, and that visit. */
function patientWithVisit(r: Rig): { patient: CrmPatientRow; visit: { id: string; date: string; start: string; provider_id: string } } {
  const row = r.db
    .prepare(
      `SELECT a.id AS visit_id, a.date, a.start, a.provider_id, p.* FROM crm_appointments a JOIN crm_patients p ON p.id = a.patient_id
       WHERE a.date > ? AND a.status = 'scheduled' AND p.phone IS NOT NULL
         AND p.phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
       ORDER BY a.date, a.start, a.id LIMIT 1`,
    )
    .get(TODAY) as (CrmPatientRow & { visit_id: string; date: string; start: string; provider_id: string }) | undefined;
  if (!row) throw new Error('no visit in the dataset');
  return { patient: row, visit: { id: row.visit_id, date: row.date, start: row.start, provider_id: row.provider_id } };
}

/** Everything a proposal must never touch, as it stands. */
function snapshot(r: Rig): string {
  const all = (sql: string): unknown => r.db.prepare(sql).all();
  return JSON.stringify({
    book: r.mocks.store.list('appointment'),
    waitlist: r.mocks.store.list('waitlist'),
    outbox: [...listMockMessages(r.mocks.ctx, { channel: 'sms' }), ...listMockMessages(r.mocks.ctx, { channel: 'email' })],
    send_log: all('SELECT * FROM send_log ORDER BY id'),
    messages: all('SELECT * FROM conversation_messages ORDER BY id'),
    events: all('SELECT * FROM conversation_events ORDER BY id'),
    conversations: all('SELECT * FROM conversations ORDER BY id'),
    workflows: all('SELECT * FROM workflows ORDER BY id'),
    runs: all('SELECT * FROM workflow_runs ORDER BY id'),
    fills: all('SELECT * FROM waitlist_fills ORDER BY id'),
    offers: all('SELECT * FROM waitlist_offers ORDER BY id'),
    settings: all('SELECT * FROM settings ORDER BY key'),
    proposals: all('SELECT * FROM assistant_proposals ORDER BY id'),
    audit: all('SELECT * FROM audit_log ORDER BY id'),
  });
}

const offWorkflow = (r: Rig, key = 'recall_t'): void => {
  insertWorkflow(r.db, { key, name: 'Recall reminders', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, testCadence(), { kind: 'system' });
};

describe('the proposal kinds', () => {
  it('proposing writes nothing', async () => {
    const r = await rig();
    for (const p of freePatients(r, 3)) onList(r, p);
    const { patient, visit } = patientWithVisit(r);
    const thread = threadOf(r, patient);
    offWorkflow(r);
    r.db.prepare('UPDATE crm_patients SET recall_due = ? WHERE id = ?').run(TODAY, patient.id);
    const before = snapshot(r);
    const made: Record<string, unknown> = {
      text_waitlist: await prepare(r, 'text_waitlist', {}),
      message: await prepare(r, 'message', { conversation_id: thread.id, body: 'We look forward to seeing you.' }, [thread.id]),
      action: await prepare(r, 'action', { conversation_id: thread.id, name: 'confirm_visit', input: { appointment_id: visit.id } }, [thread.id]),
      book: await prepare(r, 'action', { conversation_id: thread.id, name: 'cancel_visit', input: { appointment_id: visit.id } }, [thread.id]),
      workflow_on: await prepare(r, 'workflow_on', { key: 'recall_t' }, [], r.admin),
      pause_outreach: await prepare(r, 'pause_outreach', {}, [], r.admin),
    };
    // Each was a proposal-to-be, and the world is exactly as it was.
    for (const [kind, result] of Object.entries(made)) expect(result, kind).toMatchObject({ ok: true });
    expect(snapshot(r)).toBe(before);
    expect(outreachPaused(r.db)).toBe(false);
  });

  it("text_waitlist picks recipients by FD-31's ranking, never the model's", async () => {
    const r = await rig();
    const [oldest, emergency, preferring, newest, other] = freePatients(r, 5) as [CrmPatientRow, CrmPatientRow, CrmPatientRow, CrmPatientRow, CrmPatientRow];
    // Listed in this order; FD-31's ranking puts the emergency first, then a stated preference, then the oldest entry.
    const eOld = onList(r, oldest);
    const eEmergency = onList(r, emergency, { emergency: true });
    const ePreferring = onList(r, preferring, { preferred_days: ['tue'] });
    const eNewest = onList(r, newest);
    const res = await prepare(r, 'text_waitlist', {});
    expect(res).toMatchObject({ ok: true });
    if (!res.ok) return;
    const args = res.args as { date: string; gaps: { start: string; end: string; provider_id: string; type: string; entries: string[] }[] };
    expect(args.date).toBe(TODAY);
    // The longest gap first, its first three by the ranking; a patient listed once, so the next gap gets the rest.
    expect(args.gaps[0]?.entries).toEqual([eEmergency.id, ePreferring.id, eOld.id]);
    expect(args.gaps[1]?.entries).toEqual([eNewest.id]);
    expect(args.gaps.length).toBeLessThanOrEqual(3);
    const minutes = (g: { start: string; end: string }): number => Number(g.end.slice(0, 2)) * 60 + Number(g.end.slice(3)) - (Number(g.start.slice(0, 2)) * 60 + Number(g.start.slice(3)));
    expect(minutes(args.gaps[0]!)).toBeGreaterThanOrEqual(minutes(args.gaps[1]!));
    expect(res.preview).toMatchObject({ eyebrow: 'NEEDS YOUR OK · SMS', title: 'Text 4 waitlist patients', confirm_label: 'Send texts', recipients: 4 });
    expect(res.preview.rows[0]?.value).toBe(`${emergency.first_name} ${emergency.last_name.slice(0, 1)}., ${preferring.first_name} ${preferring.last_name.slice(0, 1)}., ${oldest.first_name} ${oldest.last_name.slice(0, 1)}.`);
    // The message is FD-31's offer text, exactly as the first recipient would get it.
    const g0 = args.gaps[0]!;
    const provider = r.db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck().get(g0.provider_id) as string;
    expect(res.preview.message).toBe(fillText('OFFER', 'en', { label: slotLabel({ date: TODAY, start: g0.start }, provider, 'en') }));
    // The model can name no one: the tool's input takes a date and nothing else.
    expect(def('text_waitlist').input.safeParse({ entries: [other.id] }).success).toBe(false);
    expect(def('text_waitlist').input.safeParse({ patient_ids: [other.id] }).success).toBe(false);
    expect(JSON.stringify(args)).not.toContain(other.id);
    // Approved before the texting window opens: the fills hold their offers, and the outcome says they wait, never "0 sent".
    clockMs = Date.parse(`${TODAY}T14:00:00.000Z`);
    expect(await def('text_waitlist').execute(r.deps, r.staff, args, 1, signal())).toEqual({ ok: true, outcome: '4 offers waiting to send' });
    expect(r.db.prepare("SELECT COUNT(*) FROM waitlist_fills WHERE state = 'offering'").pluck().get()).toBe(2);
    clockMs = T0;
    // Only today's open time.
    expect(await prepare(r, 'text_waitlist', { date: '2026-11-11' })).toEqual({ ok: false, code: 'today_only' });
    // No one to text: refused, not proposed.
    for (const e of [eOld, eEmergency, ePreferring, eNewest]) r.mocks.store.remove('waitlist', e.id);
    expect(await prepare(r, 'text_waitlist', {})).toEqual({ ok: false, code: 'no_match' });
  });

  it('a message with an amount is never proposed; a message to a conversation not cited is refused', async () => {
    const r = await rig();
    const [p, q] = freePatients(r, 2) as [CrmPatientRow, CrmPatientRow];
    const thread = threadOf(r, p);
    const notCited = threadOf(r, q);
    const ok = await prepare(r, 'message', { conversation_id: thread.id, body: 'Thanks, we will see you then.' }, [thread.id]);
    expect(ok).toMatchObject({ ok: true, args: { conversation_id: thread.id, body: 'Thanks, we will see you then.' } });
    if (!ok.ok) return;
    expect(ok.preview).toMatchObject({ eyebrow: 'NEEDS YOUR OK · SMS', confirm_label: 'Send', recipients: 1, message: 'Thanks, we will see you then.' });
    expect(ok.preview.rows).toContainEqual({ label: 'To', value: `${p.first_name} ${p.last_name}` });
    // An amount, a diagnosis or "you need": refused by FD-27's check, so never proposed.
    for (const body of ['Your balance is $120.', 'Your crown will be 1,280 dollars.', 'You need a root canal on that tooth.', 'That sounds like an infection.']) {
      expect(await prepare(r, 'message', { conversation_id: thread.id, body }, [thread.id]), body).toEqual({ ok: false, code: 'unsafe_text' });
    }
    // Only a conversation this ask's tools returned.
    expect(await prepare(r, 'message', { conversation_id: notCited.id, body: 'Hello.' }, [thread.id])).toEqual({ ok: false, code: 'not_cited' });
    // An SMS is 1 to 480 characters.
    expect(await prepare(r, 'message', { conversation_id: thread.id, body: 'a'.repeat(480) }, [thread.id])).toMatchObject({ ok: true });
    expect(await prepare(r, 'message', { conversation_id: thread.id, body: 'a'.repeat(481) }, [thread.id])).toEqual({ ok: false, code: 'too_long' });
    expect(await prepare(r, 'message', { conversation_id: thread.id, body: '   ' }, [thread.id])).toEqual({ ok: false, code: 'empty' });
  });

  it('an action whose dry run fails is not proposed', async () => {
    const r = await rig();
    const { patient, visit } = patientWithVisit(r);
    const thread = threadOf(r, patient);
    const ok = await prepare(r, 'action', { conversation_id: thread.id, name: 'confirm_visit', input: { appointment_id: visit.id } }, [thread.id]);
    expect(ok).toMatchObject({ ok: true });
    if (!ok.ok) return;
    const provider = r.db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck().get(visit.provider_id) as string;
    // Worded from the dry run's own answer.
    expect(ok.preview).toMatchObject({ eyebrow: 'NEEDS YOUR OK · DENTRIX', title: `Confirm ${slotLabel(visit, provider)}`, confirm_label: 'Confirm visit', message: null, recipients: 0 });
    // A slot id that does not verify, a visit that is not this patient's, an input the action refuses: no proposal.
    expect(await prepare(r, 'action', { conversation_id: thread.id, name: 'book_slot', input: { slot_id: 'forged.slot' } }, [thread.id])).toMatchObject({ ok: false });
    const someoneElses = r.db.prepare('SELECT id FROM crm_appointments WHERE patient_id != ? AND date > ? AND status = ? LIMIT 1').pluck().get(patient.id, TODAY, 'scheduled') as string;
    expect(await prepare(r, 'action', { conversation_id: thread.id, name: 'cancel_visit', input: { appointment_id: someoneElses } }, [thread.id])).toMatchObject({ ok: false });
    expect(await prepare(r, 'action', { conversation_id: thread.id, name: 'hand_off', input: { team: 'nowhere', summary: 'x' } }, [thread.id])).toMatchObject({ ok: false });
    // Only the nine actions, on a cited conversation.
    for (const name of ['text_number_on_file', 'register_new_patient', 'find_slots', 'toString']) {
      expect(await prepare(r, 'action', { conversation_id: thread.id, name, input: {} }, [thread.id]), name).toEqual({ ok: false, code: 'not_allowed' });
    }
    expect(await prepare(r, 'action', { conversation_id: thread.id, name: 'confirm_visit', input: { appointment_id: visit.id } }, [])).toEqual({ ok: false, code: 'not_cited' });
  });

  it('staff are never offered or allowed workflow_on or pause_outreach', async () => {
    const r = await rig();
    offWorkflow(r);
    for (const kind of ['workflow_on', 'pause_outreach'] as const) {
      expect(def(kind).adminOnly, kind).toBe(true);
      expect(mayPropose(r.staff, def(kind)), kind).toBe(false);
      expect(mayPropose(r.admin, def(kind)), kind).toBe(true);
      expect(mayPropose(r.owner, def(kind)), kind).toBe(true);
    }
    // Never offered to staff in the loop (the loop's own test runs it through a model).
    const offeredNames = (u: SessionUser): string[] => PROPOSAL_TOOLS.filter((t) => offeredTo(u, t)).map((t) => t.name);
    expect(offeredNames(r.staff).filter((n) => n === 'propose_workflow_on' || n === 'propose_pause_outreach')).toEqual([]);
    expect(offeredNames(r.admin)).toEqual(expect.arrayContaining(['propose_workflow_on', 'propose_pause_outreach']));
    // Every other kind is any staff member's.
    for (const kind of ['text_waitlist', 'message', 'action'] as const) expect(mayPropose(r.staff, def(kind)), kind).toBe(true);
    expect(PROPOSAL_KINDS.map((k) => k.kind)).toEqual(['text_waitlist', 'message', 'action', 'workflow_on', 'pause_outreach']);
    // Only a cadence switches on here; one that is on, or another pattern, is refused at prepare.
    insertWorkflow(r.db, { key: 'report_t', name: 'Report', description: '', pattern: 'report', kind: null, status: 'off', seeded: false, banner: null }, {}, { kind: 'system' });
    expect(await prepare(r, 'workflow_on', { key: 'report_t' }, [], r.admin)).toEqual({ ok: false, code: 'unsupported' });
    expect(await prepare(r, 'workflow_on', { key: 'missing' }, [], r.admin)).toEqual({ ok: false, code: 'not_found' });
    const on = await prepare(r, 'workflow_on', { key: 'recall_t' }, [], r.admin);
    expect(on).toMatchObject({ ok: true, preview: { eyebrow: 'NEEDS YOUR OK · OUTREACH', title: 'Switch on Recall reminders', confirm_label: 'Switch on' } });
    // The preview token FD-44 issued is kept in the args, never shown on the card.
    if (on.ok) {
      expect((on.args as { preview_token: string }).preview_token).toMatch(/^\d+\./);
      expect(JSON.stringify(on.preview)).not.toContain((on.args as { preview_token: string }).preview_token);
    }
    setOutreachPaused(r.db, true);
    expect(await prepare(r, 'pause_outreach', {}, [], r.admin)).toEqual({ ok: false, code: 'already_paused' });
  });

  it('the owner cannot propose a message, a waitlist text or an action, and can still pause outreach', async () => {
    const r = await rig();
    for (const kind of ['message', 'text_waitlist', 'action'] as const) {
      expect(def(kind).staffMemberOnly, kind).toBe(true);
      expect(mayPropose(r.owner, def(kind)), kind).toBe(false);
    }
    expect(def('pause_outreach').staffMemberOnly).toBe(false);
    expect(mayPropose(r.owner, def('pause_outreach'))).toBe(true);
    expect(await prepare(r, 'pause_outreach', {}, [], r.owner)).toMatchObject({ ok: true });
  });

  it('an approved hand-off or priority proposal on a conversation with an unanswered emergency leaves it on its team and urgent', async () => {
    const r = await rig();
    const [p] = freePatients(r, 1) as [CrmPatientRow];
    const thread = threadOf(r, p, 'My face is swelling since the extraction');
    // The assistant's emergency hand-off, unanswered.
    const emergency = await runAction(r.deps, thread.id, 'hand_off', { team: 'clinical', summary: 'Swelling since the extraction', priority: 'urgent' }, { actor: { kind: 'assistant' }, dryRun: false, via: 'card:emergency' });
    expect(emergency.ok).toBe(true);
    const clinical = getConversation(r.db, thread.id)?.team_id;
    const run = async (input: { name: string; input: Record<string, unknown> }) => {
      const prepared = await prepare(r, 'action', { conversation_id: thread.id, ...input }, [thread.id]);
      expect(prepared, input.name).toMatchObject({ ok: true });
      return prepared.ok ? def('action').execute(r.deps, r.staff, prepared.args, 1, signal()) : prepared;
    };
    expect(await run({ name: 'hand_off', input: { team: 'billing', summary: 'Asked about a bill', priority: 'low' } })).toMatchObject({ ok: true });
    expect(await run({ name: 'set_priority', input: { priority: 'low' } })).toMatchObject({ ok: true });
    expect(getConversation(r.db, thread.id)).toMatchObject({ team_id: clinical, priority: 'urgent' });
  });
});
