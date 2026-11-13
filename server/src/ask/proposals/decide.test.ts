import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, fakeChatModel, makeDeps, seedAgent, testAudience, testCadence, testEnv, TEST_SETTINGS_KEY, type CapturedLog, type TestDeps } from '../../../test/helpers.js';
import { createAssistantEngine } from '../../assistant/engine.js';
import { ScenarioInput, upsertScenario } from '../../assistant/scenarios.js';
import { seedChannelsFromEnv } from '../../channels/seed.js';
import { seedConnectorsFromEnv } from '../../connectors/seed.js';
import type { ConversationRow, CrmPatientRow, ProposalKind, ProposalView, SessionUser } from '../../contracts.js';
import { recordInbound, updateConversation } from '../../conversations/core.js';
import { createTeam } from '../../conversations/teams.js';
import { runFullSync } from '../../crm/sync.js';
import type { Db } from '../../db/core.js';
import { openDb } from '../../db/index.js';
import { outreachPaused, setOutreachPaused } from '../../gate/gate.js';
import { parseSettingsKey } from '../../integrations/crypto.js';
import type { Appointment, WaitlistEntry } from '../../integrations/contracts/pms.js';
import { setClockForTests, setDemoOffsetMs } from '../../lib/clock.js';
import { dentrixModule } from '../../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../../mocks/harness.js';
import { listMockMessages, messagingModule } from '../../mocks/messaging/module.js';
import { createOfferResponder } from '../../waitlist/offers.js';
import { createScheduler } from '../../workflows/scheduler.js';
import { getWorkflow, insertWorkflow, saveSettings } from '../../workflows/store.js';
import { approveProposal, declineProposal, expireProposals, propose, ProposalError } from './decide.js';
import { getProposal } from './store.js';
import { argsHash, proposalKey, signProposal } from './token.js';

// Approving a proposal (FD-60): only its maker, only with the row's signed token, only once, within ten real minutes,
// with the role read again; then the kind runs through its guarded path. FD-7's harness with the Dentrix and messaging
// modules, FD-16's gate over the mock provider, FD-18's mirror. The clock is frozen first on Tuesday 2026-11-10, 10:00
// in Phoenix. Patients are the mock's invented ones; staff here are invented names.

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
  file: string;
  log: CapturedLog;
  staff: SessionUser;
  other: SessionUser;
  admin: SessionUser;
  adminId: number;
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
  for (const w of mocks.store.list<WaitlistEntry>('waitlist')) mocks.store.remove('waitlist', w.id);
  const s = seedAgent(tmp.db, { first_name: 'Tamsin', last_name: 'Orrell', role: 'staff' });
  const o = seedAgent(tmp.db, { first_name: 'Quill', last_name: 'Abernath', role: 'staff' });
  const a = seedAgent(tmp.db, { first_name: 'Brio', last_name: 'Halvard', role: 'admin' });
  return {
    mocks,
    deps,
    db: tmp.db,
    file: tmp.file,
    log,
    staff: { kind: 'staff', staff_id: s.id, role: 'staff' },
    other: { kind: 'staff', staff_id: o.id, role: 'staff' },
    admin: { kind: 'staff', staff_id: a.id, role: 'admin' },
    adminId: a.id,
    owner: { kind: 'owner' },
  };
}

const signal = (): AbortSignal => new AbortController().signal;

/** A proposal as the loop makes one: prepared, stored pending, signed for its maker. */
async function made(r: Rig, user: SessionUser, kind: ProposalKind, input: unknown, cited: readonly number[] = []): Promise<ProposalView & { token: string }> {
  const res = await propose(r.deps, user, kind, input, { cited: new Set(cited.map(String)) }, signal());
  expect(res, kind).toMatchObject({ ok: true, proposal: { kind, state: 'pending' } });
  if (!res.ok) throw new Error(res.code);
  expect(res.proposal.token).toMatch(/^p1\./);
  return res.proposal as ProposalView & { token: string };
}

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
function onList(r: Rig, p: CrmPatientRow): WaitlistEntry {
  entrySeq += 1;
  const e: WaitlistEntry = {
    id: `wl_d${String(entrySeq).padStart(3, '0')}`,
    patient_id: p.id,
    appointment_type: 'prophy',
    provider_id: null,
    preferred_days: [],
    preferred_from: null,
    preferred_to: null,
    emergency: false,
    created_at: new Date(Date.parse('2026-09-01T16:00:00.000Z') + entrySeq * 60_000).toISOString(),
    note: null,
  };
  r.mocks.store.put('waitlist', e.id, e);
  return e;
}

function threadOf(r: Rig, p: Pick<CrmPatientRow, 'id' | 'phone'>): ConversationRow {
  const c = recordInbound(r.db, { channel: 'sms', address: p.phone as string, body: 'Hi, a question about my visit', provider_message_id: `d-${p.id}-${Math.random()}` }).conversation;
  return updateConversation(r.db, c.id, { patient_id: p.id, identity: 'verified' }, { kind: 'system' });
}

const smsTo = (r: Rig, phone: string): string[] =>
  listMockMessages(r.mocks.ctx, { channel: 'sms' })
    .filter((m) => m.to === phone)
    .map((m) => m.body);
const allSms = (r: Rig): number => listMockMessages(r.mocks.ctx, { channel: 'sms' }).length;
const stateOf = (r: Rig, id: number): string | undefined => getProposal(r.db, id)?.state;

/** One message proposal by the staff member, on a fresh thread. */
async function aMessage(r: Rig, body = 'Thanks, we will see you then.'): Promise<{ p: ProposalView & { token: string }; patient: CrmPatientRow }> {
  const [patient] = freePatients(r, 1) as [CrmPatientRow];
  const thread = threadOf(r, patient);
  return { p: await made(r, r.staff, 'message', { conversation_id: thread.id, body }, [thread.id]), patient };
}

const offWorkflow = (r: Rig, key = 'recall_t'): void => {
  insertWorkflow(r.db, { key, name: 'Recall reminders', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, testCadence(), { kind: 'system' });
};

describe('approving a proposal', () => {
  it('approve runs once: the texts go through the gate and a YES books through FD-31', async () => {
    const r = await rig();
    const [first, second] = freePatients(r, 2) as [CrmPatientRow, CrmPatientRow];
    onList(r, first);
    onList(r, second);
    const p = await made(r, r.staff, 'text_waitlist', {});
    // Nothing went before the OK.
    expect(allSms(r)).toBe(0);
    const done = await approveProposal(r.deps, r.staff, p.id, p.token, signal());
    expect(done).toMatchObject({ id: p.id, state: 'done', outcome: '2 offers sent', error: null, token: null });
    // FD-31's offer to each patient the card listed, through the gate (its send log), once each.
    expect(smsTo(r, first.phone as string)).toHaveLength(1);
    expect(smsTo(r, second.phone as string)).toHaveLength(1);
    expect(smsTo(r, first.phone as string)[0]).toBe(p.preview.message);
    expect(r.db.prepare("SELECT COUNT(*) FROM send_log WHERE outcome = 'sent'").pluck().get()).toBe(2);
    const fill = r.db.prepare('SELECT * FROM waitlist_fills').get() as { ref: string; date: string; start: string; provider_id: string };
    expect(fill.ref).toBe(`gap:${TODAY}:${fill.provider_id}:${fill.start}`);
    // The first patient answers YES: FD-31's responder books the time in Dentrix.
    r.deps.chatModel = fakeChatModel();
    for (const key of ['cancellation_fill', 'hours'] as const) {
      upsertScenario(r.db, ScenarioInput.parse({ key, title: key, when_applies: 'A test scenario.', steps: '1. Answer.', policy: 'auto', team_key: 'front_office' }));
    }
    const engine = createAssistantEngine(r.deps);
    r.deps.assistant = engine;
    r.deps.replyResponders = [createOfferResponder(r.deps)];
    clockMs += 60_000;
    const yes = recordInbound(r.db, { channel: 'sms', address: first.phone as string, body: 'YES', provider_message_id: 'd-yes-1' }).conversation.id;
    await engine.runTurn(yes, { signal: signal() });
    const booked = r.mocks.store.list<Appointment>('appointment').filter((a) => a.date === TODAY && a.start === fill.start && a.provider_id === fill.provider_id && a.status !== 'cancelled');
    expect(booked).toEqual([expect.objectContaining({ patient_id: first.id })]);
    expect(r.db.prepare('SELECT state FROM waitlist_fills').pluck().get()).toBe('filled');
  });

  it('a second approve is refused and nothing is sent twice', async () => {
    const r = await rig();
    const { p, patient } = await aMessage(r);
    expect(await approveProposal(r.deps, r.staff, p.id, p.token, signal())).toMatchObject({ state: 'done' });
    expect(smsTo(r, patient.phone as string)).toEqual(['Thanks, we will see you then.']);
    await expect(approveProposal(r.deps, r.staff, p.id, p.token, signal())).rejects.toMatchObject({ code: 'used', status: 409 });
    expect(smsTo(r, patient.phone as string)).toHaveLength(1);
    // A declined one cannot be approved, and a done one cannot be declined.
    const { p: q } = await aMessage(r, 'See you soon.');
    expect(declineProposal(r.deps, r.staff, q.id)).toMatchObject({ state: 'declined', token: null });
    await expect(approveProposal(r.deps, r.staff, q.id, q.token, signal())).rejects.toMatchObject({ code: 'used' });
    expect(() => declineProposal(r.deps, r.staff, p.id)).toThrow(expect.objectContaining({ code: 'used' }));
    expect(allSms(r)).toBe(1);
  });

  it('two approves at once: one runs', async () => {
    const r = await rig();
    const { p, patient } = await aMessage(r);
    const db2 = openDb(r.file);
    cleanups.push(() => {
      db2.close();
    });
    const deps2 = { ...r.deps, db: db2 };
    const out = await Promise.allSettled([approveProposal(r.deps, r.staff, p.id, p.token, signal()), approveProposal(deps2, r.staff, p.id, p.token, signal())]);
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const lost = out.find((o) => o.status === 'rejected');
    expect(lost?.status === 'rejected' ? lost.reason : null).toMatchObject({ code: 'used' });
    expect(smsTo(r, patient.phone as string)).toHaveLength(1);
    expect(stateOf(r, p.id)).toBe('done');
  });

  it('another staff member cannot approve or decline it', async () => {
    const r = await rig();
    const { p } = await aMessage(r);
    for (const who of [r.other, r.admin, r.owner]) {
      await expect(approveProposal(r.deps, who, p.id, p.token, signal())).rejects.toMatchObject({ code: 'not_yours', status: 403 });
      expect(() => declineProposal(r.deps, who, p.id)).toThrow(expect.objectContaining({ code: 'not_yours', status: 403 }));
    }
    await expect(approveProposal(r.deps, r.staff, 99_999, p.token, signal())).rejects.toMatchObject({ code: 'not_found', status: 404 });
    expect(stateOf(r, p.id)).toBe('pending');
    expect(allSms(r)).toBe(0);
    // Its maker still can.
    expect(declineProposal(r.deps, r.staff, p.id)).toMatchObject({ state: 'declined' });
  });

  it('a forged or altered token is refused', async () => {
    const r = await rig();
    const { p } = await aMessage(r);
    const { p: q } = await aMessage(r, 'Another message.');
    const [, id, expires, mac] = p.token.split('.') as [string, string, string, string];
    const flip = (s: string): string => `${s.slice(0, -1)}${s.endsWith('A') ? 'B' : 'A'}`;
    const row = getProposal(r.db, p.id)!;
    const forged = [
      '',
      'p1',
      `p1.${id}.${expires}.${flip(mac)}`,
      `p1.${id}.${Number(expires) + 600_000}.${mac}`,
      `p1.${id}.${expires}`,
      q.token,
      // Signed with another key for exactly this row.
      signProposal(proposalKey(Buffer.alloc(32, 7)), { id: row.id, user_key: row.user_key, kind: row.kind, args_hash: row.args_hash, expires_ms: row.expires_ms }),
      // Signed with the right key for another person.
      signProposal(proposalKey(KEY), { id: row.id, user_key: `staff:${(r.other as { staff_id: number }).staff_id}`, kind: row.kind, args_hash: row.args_hash, expires_ms: row.expires_ms }),
      // ... for another kind.
      signProposal(proposalKey(KEY), { id: row.id, user_key: row.user_key, kind: 'pause_outreach', args_hash: row.args_hash, expires_ms: row.expires_ms }),
    ];
    for (const token of forged) await expect(approveProposal(r.deps, r.staff, p.id, token, signal()), token).rejects.toMatchObject({ code: 'invalid_token', status: 409 });
    expect(stateOf(r, p.id)).toBe('pending');
    expect(allSms(r)).toBe(0);
  });

  it('the body cannot change what runs', async () => {
    const r = await rig();
    const { p, patient } = await aMessage(r);
    const [other] = freePatients(r, 2).filter((x) => x.id !== patient.id) as [CrmPatientRow];
    const elsewhere = threadOf(r, other);
    const original = getProposal(r.db, p.id)!.args;
    // What runs is the row's, bound by the token: a row whose args were changed after signing does not run.
    r.db.prepare('UPDATE assistant_proposals SET args = ? WHERE id = ?').run(JSON.stringify({ body: 'Thanks, we will see you then.', conversation_id: elsewhere.id }), p.id);
    await expect(approveProposal(r.deps, r.staff, p.id, p.token, signal())).rejects.toMatchObject({ code: 'invalid_token' });
    expect(allSms(r)).toBe(0);
    // Changed back, it runs exactly what the card showed, to the patient it named.
    r.db.prepare('UPDATE assistant_proposals SET args = ? WHERE id = ?').run(original, p.id);
    expect(await approveProposal(r.deps, r.staff, p.id, p.token, signal())).toMatchObject({ state: 'done' });
    expect(smsTo(r, patient.phone as string)).toEqual(['Thanks, we will see you then.']);
    expect(smsTo(r, other.phone as string)).toEqual([]);
    // approveProposal takes the id and the token, nothing else.
    expect(approveProposal.length).toBe(5);
  });

  it('an expired proposal is refused and marked expired', async () => {
    const r = await rig();
    const { p } = await aMessage(r);
    // A week of demo time moves no proposal: expiry is real time.
    setDemoOffsetMs(7 * 86_400_000);
    const { p: q } = await aMessage(r, 'Still fresh.');
    expect(await approveProposal(r.deps, r.staff, q.id, q.token, signal())).toMatchObject({ state: 'done' });
    setDemoOffsetMs(0);
    clockMs = getProposal(r.db, p.id)!.expires_ms;
    await expect(approveProposal(r.deps, r.staff, p.id, p.token, signal())).rejects.toMatchObject({ code: 'expired', status: 409 });
    expect(stateOf(r, p.id)).toBe('expired');
    expect(allSms(r)).toBe(1);
    // The sweep's expiry, by real time.
    const { p: s } = await aMessage(r, 'One more.');
    expect(expireProposals(r.db, clockMs)).toBe(0);
    expect(expireProposals(r.db, getProposal(r.db, s.id)!.expires_ms)).toBe(1);
    expect(stateOf(r, s.id)).toBe('expired');
  });

  it('a workflow_on approved by an admin demoted to staff is refused', async () => {
    const r = await rig();
    offWorkflow(r);
    const p = await made(r, r.admin, 'workflow_on', { key: 'recall_t' });
    const pause = await made(r, r.admin, 'pause_outreach', {});
    r.db.prepare("UPDATE agents SET role = 'staff' WHERE id = ?").run(r.adminId);
    // The session still says admin; the database says otherwise.
    await expect(approveProposal(r.deps, r.admin, p.id, p.token, signal())).rejects.toMatchObject({ code: 'not_allowed', status: 403 });
    await expect(approveProposal(r.deps, r.admin, pause.id, pause.token, signal())).rejects.toMatchObject({ code: 'not_allowed', status: 403 });
    expect([stateOf(r, p.id), stateOf(r, pause.id)]).toEqual(['pending', 'pending']);
    expect(getWorkflow(r.db, 'recall_t')?.status).toBe('off');
    expect(outreachPaused(r.db)).toBe(false);
    // Deactivated is refused too; promoted back, it runs.
    r.db.prepare("UPDATE agents SET role = 'admin', active = 0 WHERE id = ?").run(r.adminId);
    await expect(approveProposal(r.deps, r.admin, pause.id, pause.token, signal())).rejects.toMatchObject({ code: 'not_allowed' });
    r.db.prepare('UPDATE agents SET active = 1 WHERE id = ?').run(r.adminId);
    expect(await approveProposal(r.deps, r.admin, pause.id, pause.token, signal())).toMatchObject({ state: 'done', outcome: 'Outreach paused' });
    expect(outreachPaused(r.db)).toBe(true);
    expect(r.db.prepare("SELECT actor_kind, actor_id FROM audit_log WHERE action = 'gate.outreach_pause'").all()).toEqual([{ actor_kind: 'staff', actor_id: r.adminId }]);
  });

  it("switch-on runs only with FD-44's preview token, and a stale count fails", async () => {
    const r = await rig();
    offWorkflow(r);
    const p = await made(r, r.admin, 'workflow_on', { key: 'recall_t' });
    expect(await approveProposal(r.deps, r.admin, p.id, p.token, signal())).toMatchObject({ state: 'done', outcome: 'Recall reminders is on' });
    expect(getWorkflow(r.db, 'recall_t')?.status).toBe('on');
    expect(r.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'workflow.status'").pluck().get()).toBe(1);
    // Settings changed after the proposal: its preview token no longer matches, so the switch-on fails and nothing turns on.
    offWorkflow(r, 'recall_u');
    const q = await made(r, r.admin, 'workflow_on', { key: 'recall_u' });
    saveSettings(r.db, 'recall_u', testCadence({ audience: { key: 'test_recall', params: { days: 20 } } }), { kind: 'system' }, { audiences: r.deps.scheduler.audiences });
    expect(await approveProposal(r.deps, r.admin, q.id, q.token, signal())).toMatchObject({ state: 'failed', error: 'preview_stale', outcome: null });
    expect(getWorkflow(r.db, 'recall_u')?.status).toBe('off');
    // A proposal signed over a preview token that is not FD-44's is refused by FD-44's check, never switched on.
    offWorkflow(r, 'recall_v');
    const v = await made(r, r.admin, 'workflow_on', { key: 'recall_v' });
    const row = getProposal(r.db, v.id)!;
    const args = JSON.parse(row.args) as { key: string; preview_token: string };
    expect(args.preview_token).toMatch(/^\d+\./);
    const forgedArgs = { key: 'recall_v', preview_token: `${args.preview_token.split('.')[0]}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA` };
    r.db.prepare('UPDATE assistant_proposals SET args = ?, args_hash = ? WHERE id = ?').run(JSON.stringify(forgedArgs), argsHash(forgedArgs), v.id);
    const resigned = signProposal(proposalKey(KEY), { id: row.id, user_key: row.user_key, kind: row.kind, args_hash: argsHash(forgedArgs), expires_ms: row.expires_ms });
    expect(await approveProposal(r.deps, r.admin, v.id, resigned, signal())).toMatchObject({ state: 'failed', error: 'preview_stale' });
    expect(getWorkflow(r.db, 'recall_v')?.status).toBe('off');
    expect(r.db.prepare('SELECT COUNT(*) FROM workflow_runs').pluck().get()).toBe(0);
  });

  it('every proposal and decision is audited with ids only', async () => {
    const r = await rig();
    const { p, patient } = await aMessage(r, 'Your visit is confirmed for Thursday.');
    const { p: q } = await aMessage(r, 'We have a question for you.');
    const { p: s } = await aMessage(r, 'Please call us back.');
    await approveProposal(r.deps, r.staff, p.id, p.token, signal());
    declineProposal(r.deps, r.staff, q.id);
    await expect(approveProposal(r.deps, r.staff, s.id, `${s.token}x`, signal())).rejects.toBeInstanceOf(ProposalError);
    expireProposals(r.db, getProposal(r.db, s.id)!.expires_ms);
    const rows = r.db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'assistant.%' ORDER BY id").all() as { action: string; detail: string }[];
    const staffId = (r.staff as { staff_id: number }).staff_id;
    expect(rows.map((x) => ({ ...x, detail: JSON.parse(x.detail) as unknown }))).toEqual([
      ...[p, q, s].map((x) => ({ actor_kind: 'staff', actor_id: staffId, action: 'assistant.propose', target_kind: 'proposal', target_id: String(x.id), detail: { kind: 'message', proposal: x.id } })),
      { actor_kind: 'staff', actor_id: staffId, action: 'assistant.decide', target_kind: 'proposal', target_id: String(p.id), detail: { kind: 'message', proposal: p.id, decision: 'approve', outcome: 'done' } },
      { actor_kind: 'staff', actor_id: staffId, action: 'assistant.decide', target_kind: 'proposal', target_id: String(q.id), detail: { kind: 'message', proposal: q.id, decision: 'decline', outcome: 'declined' } },
      { actor_kind: 'system', actor_id: null, action: 'assistant.decide', target_kind: 'proposal', target_id: String(s.id), detail: { kind: 'message', proposal: s.id, decision: 'expire', outcome: 'expired' } },
    ]);
    // No name, no text, no token, no args: in the audit log or in a log line.
    const audit = JSON.stringify(r.db.prepare('SELECT * FROM audit_log').all());
    const logs = r.log.text();
    for (const secret of [patient.first_name, patient.last_name, patient.phone as string, 'Your visit is confirmed', 'We have a question', 'Please call', p.token, q.token, s.token, 'Tamsin', 'Orrell']) {
      expect(audit, secret).not.toContain(secret);
      expect(logs, secret).not.toContain(secret);
    }
    // The decisions are logged by id, kind, state and code.
    const lines = r.log.lines().filter((l) => typeof l.msg === 'string' && (l.msg as string).startsWith('ask proposal'));
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const l of lines) {
      const keys = Object.keys(l).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg'].includes(k));
      expect(keys.every((k) => ['proposal', 'kind', 'state', 'code', 'err_class'].includes(k)), keys.join()).toBe(true);
    }
  });
});
