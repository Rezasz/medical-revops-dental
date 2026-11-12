import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ExceptionActionResult, ExceptionView, ReferralView } from '../contracts.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { listEvents } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import { REFERRALS_SEED } from '../exceptions/referrals.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Patient, PatientDocument } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { referralModule } from '../mocks/referral/module.js';
import { seedWorkflows } from '../workflows/store.js';

// Tuesday 2026-11-10 10:00 practice time.
const NOW = '2026-11-10T17:00:00.000Z';
// Invented words that appear nowhere else: a log line, an audit detail or an event that holds one has leaked.
const FIRST = 'Brindlewick';
const LAST = 'Oakhollow';
const REASON = 'Wobblesnatch swelling beside tooth fourteen, please assess for a root canal';
const PATIENT = 'p_rt001';

let t: TestApp | undefined;
let mocks: RunningMocks | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  await mocks?.close();
  mocks = undefined;
  restore?.();
  restore = undefined;
  setClockForTests(null);
});

let ipSeq = 0;
const freshIp = (): string => `10.56.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

async function rig(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  restore = freezeClock(NOW);
  t = await buildTestApp(overrides);
  const app = t;
  createTeam(app.db, { key: 'front_office', name: 'Front Office' });
  const admin = seedAgent(app.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(app.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  const cookies = {
    owner: authCookie(app.app, app.db, { kind: 'owner' }),
    admin: authCookie(app.app, app.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    member: authCookie(app.app, app.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
  const call = async <T = Record<string, unknown>>(method: 'GET' | 'POST', url: string, cookie?: string, payload?: unknown): Promise<{ status: number; body: T; raw: string }> => {
    const res = await app.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload !== undefined ? { payload: payload as object } : {}), remoteAddress: freshIp() });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : {}) as T, raw: res.body };
  };
  return { app, admin, member, cookies, call };
}

const START = { patient_id: PATIENT, specialty: 'endodontics', urgency: 'routine', reason: REASON } as const;

describe('the referral routes', () => {
  it('any signed-in user; an unknown patient is 404; the start is audited with ids only', async () => {
    const r = await rig();
    addCrmPatient(r.app.db, { id: PATIENT, first_name: FIRST });
    const list = `/api/referrals?patient_id=${PATIENT}`;

    // Nobody signed in: refused.
    expect((await r.call('GET', list)).status).toBe(401);
    expect((await r.call('POST', '/api/referrals', undefined, START)).status).toBe(401);
    expect(r.app.db.prepare('SELECT COUNT(*) FROM exception_checks').pluck().get()).toBe(0);

    // Staff, an admin and the owner each start one, and read them newest first.
    const started: ReferralView[] = [];
    for (const who of ['member', 'admin', 'owner'] as const) {
      expect(await r.call('GET', list, r.cookies[who]), who).toMatchObject({ status: 200 });
      const res = await r.call<{ referral: ReferralView }>('POST', '/api/referrals', r.cookies[who], { ...START, urgency: who === 'owner' ? 'urgent' : 'routine' });
      expect(res.status, who).toBe(200);
      expect(res.body.referral).toMatchObject({ state: 'draft', specialty: 'endodontics', specialist: null, sent_at: null, appointment_date: null });
      expect(res.body.referral.ref).toMatch(/^ref:[0-9a-f]{12}$/);
      expect(res.body.referral.conversation_id).not.toBeNull();
      started.push(res.body.referral);
    }
    const read = await r.call<{ referrals: ReferralView[] }>('GET', list, r.cookies.member);
    expect(read.body.referrals.map((x) => x.ref)).toEqual(started.map((x) => x.ref).reverse());
    expect(read.body.referrals.map((x) => x.urgency)).toEqual(['urgent', 'routine', 'routine']);
    // Each is its own open item for the team, the urgent one high priority.
    const items = r.app.db.prepare("SELECT id, title, priority, status, patient_id FROM conversations WHERE ops_type = 'exc_referral' ORDER BY id").all();
    expect(items).toEqual([
      { id: started[0]?.conversation_id, title: 'Referral · Endodontics · routine', priority: 'normal', status: 'open', patient_id: PATIENT },
      { id: started[1]?.conversation_id, title: 'Referral · Endodontics · routine', priority: 'normal', status: 'open', patient_id: PATIENT },
      { id: started[2]?.conversation_id, title: 'Referral · Endodontics · urgent', priority: 'high', status: 'open', patient_id: PATIENT },
    ]);

    // The start is audited with ids and codes only, by who started it.
    const audit = r.app.db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action = 'exception.action' ORDER BY id").all();
    const detail = '{"check":"referrals","action":"start","outcome":"started"}';
    expect(audit).toEqual([
      { actor_kind: 'staff', actor_id: r.member.id, action: 'exception.action', target_kind: 'exception', target_id: String(started[0]?.conversation_id), detail },
      { actor_kind: 'staff', actor_id: r.admin.id, action: 'exception.action', target_kind: 'exception', target_id: String(started[1]?.conversation_id), detail },
      { actor_kind: 'break_glass', actor_id: null, action: 'exception.action', target_kind: 'exception', target_id: String(started[2]?.conversation_id), detail },
    ]);
    expect(JSON.stringify([audit, listEvents(r.app.db, started[0]?.conversation_id as number)])).not.toMatch(/Wobblesnatch|root canal|Brindlewick/);

    // A patient who is not in the mirror is not found, on either route, and nothing is written.
    const before = r.app.db.prepare('SELECT COUNT(*) FROM exception_checks').pluck().get();
    expect(await r.call('GET', '/api/referrals?patient_id=p_nobody', r.cookies.member)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(await r.call('POST', '/api/referrals', r.cookies.member, { ...START, patient_id: 'p_nobody' })).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(r.app.db.prepare('SELECT COUNT(*) FROM exception_checks').pluck().get()).toBe(before);
    expect(r.app.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'exception.action'").pluck().get()).toBe(3);

    // Strict bodies and queries; the refusal names the fields and never a value.
    const bad: [unknown, string][] = [
      [{ ...START, specialty: 'witchcraft' }, 'invalid: specialty'],
      [{ ...START, urgency: 'whenever' }, 'invalid: urgency'],
      [{ ...START, reason: 'short' }, 'invalid: reason'],
      [{ ...START, reason: 'x'.repeat(1001) }, 'invalid: reason'],
      [{ patient_id: PATIENT, urgency: 'routine' }, 'invalid: specialty'],
      [{ ...START, extra: 1 }, 'invalid: body'],
    ];
    for (const [body, message] of bad) {
      const res = await r.call('POST', '/api/referrals', r.cookies.member, body);
      expect(res, JSON.stringify(body).slice(0, 40)).toMatchObject({ status: 400, body: { error: 'invalid_request', message } });
      expect(res.raw).not.toMatch(/witchcraft|whenever|xxxx|short/);
    }
    expect(await r.call('GET', '/api/referrals', r.cookies.member)).toMatchObject({ status: 400, body: { error: 'invalid_request', message: 'invalid: patient_id' } });
    expect(await r.call('GET', `${list}&limit=5`, r.cookies.member)).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect(r.app.db.prepare('SELECT COUNT(*) FROM exception_checks').pluck().get()).toBe(before);
  });

  it('no patient detail or reason reaches the logs', async () => {
    const logs = captureLogger();
    restore = freezeClock(NOW);
    mocks = await startMocks({ modules: [dentrixModule, referralModule] });
    for (const kind of ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']) {
      for (const d of mocks.store.list<{ id?: string; patient_id?: string }>(kind)) mocks.store.remove(kind, (d.id ?? d.patient_id) as string);
    }
    const patient: Patient = {
      id: PATIENT,
      first_name: FIRST,
      last_name: LAST,
      date_of_birth: '1984-03-02',
      phone: null,
      email: `${PATIENT}@example.com`,
      household_id: null,
      preferred_channel: 'sms',
      preferred_language: 'en',
      contact_prefs: { sms: true, email: true, phone: true },
      insurance: { carrier: 'Delta Dental', plan_type: 'ppo', member_id_last4: '4821' },
      recall_type: null,
      recall_due: null,
      last_visit: null,
      medical_alert: false,
      status: 'active',
      created_at: '2024-01-01T10:00:00.000Z',
      updated_at: '2024-01-01T10:00:00.000Z',
    };
    mocks.store.put('patient', PATIENT, patient);
    const document: PatientDocument = { id: 'doc_rt1', patient_id: PATIENT, kind: 'xray', title: 'Bitewing', created_on: '2026-11-02' };
    mocks.store.put('document', document.id, document);
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix'), MOCK_REFERRAL_NETWORK_TOKEN: mocks.token('referral_network') });
    const r = await rig({ env, log: logs.log });
    seedConnectorsFromEnv(r.app.db, env, parseSettingsKey(env.SETTINGS_KEY));
    expect((await runFullSync(r.app.deps)).ok).toBe(true);
    expect(seedWorkflows(r.app.db, 'atlantic', [REFERRALS_SEED]).written).toEqual(['referrals']);

    // The whole path under a capturing log: start, read, the item's card, choose, a send's preview and the send itself,
    // refusals, then a run of the follow job once the specialist has the referral.
    const started = await r.call<{ referral: ReferralView }>('POST', '/api/referrals', r.cookies.member, START);
    expect(started.status).toBe(200);
    const item = started.body.referral.conversation_id as number;
    expect((await r.call('GET', `/api/referrals?patient_id=${PATIENT}`, r.cookies.member)).status).toBe(200);
    // The signed-in user is shown the patient's name, so its absence from the logs means something.
    const card = await r.call<{ exception: ExceptionView }>('GET', `/api/exceptions/${item}`, r.cookies.member);
    expect(card.body.exception).toMatchObject({ patient_name: `${FIRST} ${LAST}`, check: 'referrals' });
    const act = (name: string, input?: object, dry = false) => r.call<ExceptionActionResult>('POST', `/api/exceptions/${item}/actions/${name}`, r.cookies.member, { ...(input ? { input } : {}), dry_run: dry });
    const chosen = await act('choose_specialist', { specialist_id: 'spec_endo_02' });
    expect(chosen.status).toBe(200);
    expect(chosen.raw).toContain('(602) 555-0111'); // staff-facing: the number to call
    expect(chosen.raw).toContain(REASON); // the send form's default: the person who wrote it may read it
    const send = { reason: REASON, documents: ['doc_rt1'] };
    expect((await act('send', send, true)).status).toBe(200);
    const shortReason = await act('send', { ...send, reason: 'short' });
    expect(shortReason.status).toBe(400);
    expect((await act('send', { ...send, documents: [] })).status).toBe(400);
    expect((await r.call('POST', '/api/referrals', r.cookies.member, { ...START, patient_id: 'p_nobody' })).status).toBe(404);
    const sent = await act('send', send);
    expect(sent.body).toMatchObject({ ok: true, outcome: 'sent' });
    // Two hours on the network has it; the follow job asks and logs its counts.
    setClockForTests(() => zonedInstant('2026-11-10', '12:30', PRACTICE_TIME_ZONE).getTime());
    await r.app.deps.scheduler.tick();
    expect(r.app.db.prepare("SELECT state FROM exception_checks WHERE check_key = 'referrals'").pluck().get()).toBe('received');

    const lines = logs.lines();
    expect(lines.some((l) => l.msg === 'referral started')).toBe(true);
    expect(lines.some((l) => l.msg === 'exception run' && l.job === 'follow')).toBe(true);
    // Not the patient's name, the reason, the specialist's number, nor the specialist's name or practice.
    expect(logs.text()).not.toMatch(/Brindlewick|Oakhollow|Wobblesnatch|fourteen|root canal|555-?0111|5550111|Calloway|Camelback|example\.com|Delta/i);
    // Nor an audit detail, an event or an error body.
    const stored = JSON.stringify([r.app.db.prepare('SELECT detail FROM audit_log').all(), listEvents(r.app.db, item)]);
    expect(stored).not.toMatch(/Brindlewick|Oakhollow|Wobblesnatch|root canal|5550111/);
    // The refusal named the field and echoed nothing.
    expect(shortReason.body).toMatchObject({ ok: false, error: 'invalid', message: 'invalid: reason' });
    expect(shortReason.raw).not.toMatch(/Wobblesnatch|short|Brindlewick/);
  });
});
