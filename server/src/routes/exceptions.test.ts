import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, testEnv, type CapturedLog, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ConversationRow, EventRow, ExceptionActionResult, ExceptionView } from '../contracts.js';
import { getConversation, listEvents } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import { eligibilityCheck } from '../exceptions/eligibility.js';
import { raiseException, upsertCheck } from '../exceptions/store.js';
import { eventText, nameLookup } from '../inbox/timeline.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, Patient } from '../integrations/contracts/pms.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { eligibilityModule } from '../mocks/eligibility/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { seedWorkflows } from '../workflows/store.js';
import { ELIGIBILITY_SEED } from '../exceptions/seed.js';
import { setClockForTests } from '../lib/clock.js';

// Tuesday 2026-11-10 10:00 practice time; the visits are Thursday 08:00, so a promise made now has room.
const NOW = '2026-11-10T17:00:00.000Z';
const VISIT = new Date('2026-11-12T15:00:00.000Z');
const ENGINE = { kind: 'workflow', key: 'eligibility' } as const;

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
const freshIp = (): string => `10.54.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

async function rig(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  restore = freezeClock(NOW);
  t = await buildTestApp(overrides);
  const app = t;
  createTeam(app.db, { key: 'billing', name: 'Billing' });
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

/** One failure with its item, made through the store as the check would. */
function failure(app: TestApp, ref: string, reason: string, over: { visit?: Date } = {}): ConversationRow {
  app.db.prepare("INSERT OR IGNORE INTO crm_patients (id, first_name, last_name, date_of_birth, preferred_channel, preferred_language, contact_sms, contact_email, contact_phone, medical_alert, status, pms_created_at, pms_updated_at, search, synced_at) VALUES ('p_x1', 'Pim', 'Rowan', '1980-01-01', 'sms', 'en', 1, 1, 1, 0, 'active', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '', '2026-01-01T00:00:00Z')").run();
  const row = upsertCheck(app.db, { check_key: 'eligibility', ref, patient_id: 'p_x1', appointment_id: ref.slice(5), state: 'failed', reason, due_at: (over.visit ?? VISIT).toISOString(), checked_at: NOW, data: { status: 'inactive', subscriber: false, freq: [], line: 'active' } });
  return raiseException(app.db, eligibilityCheck, row, { title: `${reason} · visit`, team_key: 'billing', visitStart: over.visit ?? VISIT }, ENGINE, new Date(NOW));
}

describe('the exceptions routes', () => {
  it('access: reads and actions for any user, check-now for admins', async () => {
    const r = await rig();
    const item = failure(r.app, 'appt:a1', 'inactive');
    seedWorkflows(r.app.db, 'atlantic', [ELIGIBILITY_SEED]);
    // Nobody signed in: refused everywhere.
    for (const [m, url] of [['GET', '/api/exceptions'], ['GET', `/api/exceptions/${item.id}`], ['POST', `/api/exceptions/${item.id}/actions/mark_verified`], ['POST', '/api/exceptions/checks/eligibility/run']] as const) {
      expect((await r.call(m, url)).status, url).toBe(401);
    }
    // Staff, admin and the owner read and act.
    for (const who of ['member', 'admin', 'owner'] as const) {
      expect((await r.call('GET', '/api/exceptions', r.cookies[who])).status, who).toBe(200);
      expect((await r.call('GET', `/api/exceptions/${item.id}`, r.cookies[who])).status, who).toBe(200);
      expect((await r.call('POST', `/api/exceptions/${item.id}/actions/mark_verified`, r.cookies[who], { dry_run: true })).status, who).toBe(200);
    }
    // Check now: admins only.
    expect(await r.call('POST', '/api/exceptions/checks/eligibility/run', r.cookies.member)).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(r.app.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'workflow.run_now'").pluck().get()).toBe(0);
    for (const who of ['admin', 'owner'] as const) {
      expect(await r.call('POST', '/api/exceptions/checks/eligibility/run', r.cookies[who]), who).toMatchObject({ status: 200, body: { ok: true } });
    }
    const audit = r.app.db.prepare("SELECT action, target_kind, target_id, detail FROM audit_log WHERE action = 'workflow.run_now' ORDER BY id").all();
    expect(audit).toEqual([
      { action: 'workflow.run_now', target_kind: 'workflow', target_id: 'eligibility', detail: '{"key":"eligibility"}' },
      { action: 'workflow.run_now', target_kind: 'workflow', target_id: 'eligibility', detail: '{"key":"eligibility"}' },
    ]);
  });

  it('check now: an unknown key is 404, an off workflow is 409 and runs nothing', async () => {
    const r = await rig();
    expect(await r.call('POST', '/api/exceptions/checks/no_such/run', r.cookies.admin)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    // No such workflow row yet, then one that is off (seeded outside the atlantic profile).
    expect(await r.call('POST', '/api/exceptions/checks/eligibility/run', r.cookies.admin)).toMatchObject({ status: 409, body: { error: 'state' } });
    seedWorkflows(r.app.db, 'none', [ELIGIBILITY_SEED]);
    expect(await r.call('POST', '/api/exceptions/checks/eligibility/run', r.cookies.admin)).toMatchObject({ status: 409, body: { error: 'state' } });
    expect(r.app.db.prepare('SELECT COUNT(*) FROM exception_runs').pluck().get()).toBe(0);
    expect(r.app.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'workflow.run_now'").pluck().get()).toBe(0);
    // Switched on, it runs its job once now, whatever the hour.
    r.app.db.prepare("UPDATE workflows SET status = 'on' WHERE key = 'eligibility'").run();
    setClockForTests(() => Date.parse('2026-11-10T10:00:00.000Z')); // Tuesday 03:00 practice time: closed
    expect((await r.call('POST', '/api/exceptions/checks/eligibility/run', r.cookies.admin)).status).toBe(200);
    expect(r.app.db.prepare("SELECT last_run_at FROM exception_runs WHERE check_key = 'eligibility' AND job = 'scan'").pluck().get()).toBe('2026-11-10T10:00:00.000Z');
  });

  it('lists open and resolved items, one view each, with the actions open to them', async () => {
    const r = await rig();
    const a = failure(r.app, 'appt:a1', 'inactive');
    const b = failure(r.app, 'appt:a2', 'no_subscriber');
    const list = await r.call<{ items: { conversation_id: number; check: string; reason: string; patient_name: string | null; visit_label: string | null; primary: { name: string; confirm: string | null } | null; promise: { state: string } | null }[]; total: number; next: string | null }>('GET', '/api/exceptions?check=eligibility', r.cookies.member);
    expect(list.body.total).toBe(2);
    expect(list.body.items.map((i) => i.conversation_id)).toEqual([b.id, a.id]); // newest first
    expect(list.body.items[1]).toMatchObject({ check: 'eligibility', reason: 'Coverage inactive', patient_name: 'Pim Rowan', primary: { name: 'mark_verified', confirm: "You confirmed this patient's coverage by phone or portal?" }, promise: { state: 'on_track' } });
    expect(list.body.next).toBeNull();
    expect((await r.call<{ total: number }>('GET', '/api/exceptions?check=no_such', r.cookies.member)).body.total).toBe(0);

    const view = (await r.call<{ exception: ExceptionView }>('GET', `/api/exceptions/${a.id}`, r.cookies.member)).body.exception;
    expect(view).toMatchObject({ conversation_id: a.id, check: 'eligibility', check_label: 'Insurance eligibility', ref: 'appt:a1', state: 'failed', reason: 'Coverage inactive', patient_name: 'Pim Rowan', resolved: false });
    expect(view.actions.map((x) => [x.name, x.primary, x.fields])).toEqual([['mark_verified', true, []], ['recheck', false, []], ['self_pay', false, []]]);
    expect(view.checklist.map((l) => [l.id, l.state])).toEqual([['answered', 'ok'], ['subscriber', 'na'], ['active', 'failed'], ['frequency', 'na']]);

    // Working an item resolves it: it moves to the resolved list and offers no action.
    const done = await r.call<ExceptionActionResult>('POST', `/api/exceptions/${a.id}/actions/self_pay`, r.cookies.member, {});
    expect(done.body).toMatchObject({ ok: true, outcome: 'self_pay', view: { resolved: true, actions: [] } });
    expect((await r.call<{ total: number }>('GET', '/api/exceptions', r.cookies.member)).body.total).toBe(1);
    const resolved = await r.call<{ items: { conversation_id: number; primary: unknown }[] }>('GET', '/api/exceptions?state=resolved', r.cookies.member);
    expect(resolved.body.items.map((i) => [i.conversation_id, i.primary])).toEqual([[a.id, null]]);
    expect((await r.call('GET', '/api/exceptions?state=resolved&before=1', r.cookies.member)).body).toMatchObject({ items: [], total: 1 });
  });

  it('refusals carry their codes and names, never values', async () => {
    const r = await rig();
    const item = failure(r.app, 'appt:a1', 'inactive');
    const post = (url: string, payload: unknown) => r.call<ExceptionActionResult>('POST', url, r.cookies.member, payload);
    expect(await r.call('GET', '/api/exceptions/999999', r.cookies.member)).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(await r.call('GET', '/api/exceptions/abc', r.cookies.member)).toMatchObject({ status: 404 });
    expect(await post('/api/exceptions/999999/actions/mark_verified', {})).toMatchObject({ status: 404, body: { ok: false, error: 'not_found' } });
    expect(await post(`/api/exceptions/${item.id}/actions/no_such`, {})).toMatchObject({ status: 404, body: { ok: false, error: 'not_found' } });
    const bad = await post(`/api/exceptions/${item.id}/actions/mark_verified`, { input: { x: 1 }, sneaky: 'Quillfeather' });
    expect(bad).toMatchObject({ status: 400, body: { ok: false, error: 'invalid', message: 'invalid: body' } });
    expect(bad.raw).not.toContain('Quillfeather');
    expect((await r.call('GET', '/api/exceptions?state=bogus&secret=Quillfeather', r.cookies.member)).raw).not.toContain('Quillfeather');
    expect(await r.call('GET', '/api/exceptions?state=bogus', r.cookies.member)).toMatchObject({ status: 400, body: { error: 'invalid_request', message: 'invalid: state' } });
    // Settled elsewhere while on screen: 409 state.
    r.app.db.prepare("UPDATE exception_checks SET state = 'verified'").run();
    expect(await post(`/api/exceptions/${item.id}/actions/mark_verified`, {})).toMatchObject({ status: 409, body: { ok: false, error: 'state' } });
  });

  it("an unknown action's name is never logged", async () => {
    const cap = captureLogger();
    const r = await rig({ log: cap.log });
    const item = failure(r.app, 'appt:a1', 'inactive');
    const res = await r.call<ExceptionActionResult>('POST', `/api/exceptions/${item.id}/actions/zephyrine_quillfeather`, r.cookies.member, {});
    expect(res).toMatchObject({ status: 404, body: { ok: false, error: 'not_found' } });
    expect(cap.text()).not.toContain('zephyrine_quillfeather');
    // The action line was written, so the absence above means something.
    expect(cap.lines().some((l) => l.msg === 'exception action' && l.action === 'unknown')).toBe(true);
  });

  it('the timeline reads exception events in plain words', async () => {
    const r = await rig();
    const item = failure(r.app, 'appt:a1', 'frequency_D1110');
    await r.call('POST', `/api/exceptions/${item.id}/actions/mark_verified`, r.cookies.member, {});
    const names = nameLookup(r.app.db);
    const texts = listEvents(r.app.db, item.id)
      .filter((e: EventRow) => e.type === 'exception')
      .map((e) => eventText(e, names));
    expect(texts).toEqual(['Eligibility · Failed: Cleaning (D1110) limit reached', 'Eligibility · Marked verified by Pell Ruddock', 'Eligibility · Verified']);
    expect(getConversation(r.app.db, item.id)?.status).toBe('resolved');
  });

  it('no patient detail reaches the logs', async () => {
    // A patient whose name and carrier are distinctive invented words: the clearinghouse does not know the carrier, so
    // the visit fails as "Coverage inactive" and an item is raised. Everything is exercised under a capturing log.
    const cap: CapturedLog = captureLogger();
    restore = freezeClock(NOW);
    mocks = await startMocks({ modules: [dentrixModule, eligibilityModule] });
    for (const kind of ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']) {
      for (const d of mocks.store.list<{ id?: string; patient_id?: string }>(kind)) mocks.store.remove(kind, (d.id ?? d.patient_id) as string);
    }
    const patient: Patient = {
      id: 'p_l1', first_name: 'Zephyrine', last_name: 'Quillfeather', date_of_birth: '1984-03-02', phone: '+16025550177', email: 'p_l1@example.com', household_id: null,
      preferred_channel: 'sms', preferred_language: 'en', contact_prefs: { sms: true, email: true, phone: true },
      insurance: { carrier: 'Marigold Mutual', plan_type: 'ppo', member_id_last4: '4821' }, recall_type: null, recall_due: null, last_visit: null, medical_alert: false, status: 'active',
      created_at: '2024-01-01T10:00:00.000Z', updated_at: '2024-01-01T10:00:00.000Z',
    };
    mocks.store.put('patient', patient.id, patient);
    const visit: Appointment = { id: 'a_l1', patient_id: patient.id, provider_id: 'prov_t1', operatory_id: 'op_t1', date: '2026-11-11', start: '08:00', end: '08:30', type: 'prophy', procedures: ['D1110'], status: 'scheduled', booked_by: 'staff', note: null, created_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-01T10:00:00.000Z' };
    mocks.store.put('appointment', visit.id, visit);
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix'), MOCK_ELIGIBILITY_TOKEN: mocks.token('eligibility') });
    const r = await rig({ env, log: cap.log });
    seedConnectorsFromEnv(r.app.db, env, parseSettingsKey(env.SETTINGS_KEY));
    expect((await runFullSync(r.app.deps)).ok).toBe(true);
    seedWorkflows(r.app.db, 'atlantic', [ELIGIBILITY_SEED]);

    await r.app.deps.scheduler.tick();
    const item = r.app.db.prepare("SELECT id FROM conversations WHERE ops_type = 'exc_eligibility'").pluck().get() as number;
    expect(item).toBeGreaterThan(0);
    // The card shows the name and carrier to the signed-in person, as it should...
    const shown = await r.call('GET', `/api/exceptions/${item}`, r.cookies.member);
    expect(shown.raw).toContain('Zephyrine Quillfeather');
    expect(shown.raw).toContain('Marigold Mutual');
    // ...while every other surface stays free of them.
    await r.call('GET', '/api/exceptions', r.cookies.member);
    await r.call('POST', `/api/exceptions/${item}/actions/recheck`, r.cookies.member, { dry_run: true });
    await r.call('POST', `/api/exceptions/${item}/actions/recheck`, r.cookies.member, { input: { Quillfeather: 'Marigold' } });
    const wrong = await r.call('POST', `/api/exceptions/${item}/actions/recheck`, r.cookies.member, {});
    const closed = await r.call('POST', `/api/exceptions/${item}/actions/mark_verified`, r.cookies.member, {});
    expect(wrong.status).toBe(200);
    expect(closed.status).toBe(200);
    await r.call('POST', '/api/exceptions/checks/eligibility/run', r.cookies.admin);
    await r.call('GET', `/api/exceptions/${item}`, r.cookies.member);

    const words = /Zephyrine|Quillfeather|Marigold|Mutual|(?<![0-9])4821(?![0-9])|1984-03-02|p_l1@example|555\s?0177/;
    expect(cap.text()).not.toMatch(words);
    expect(cap.lines().some((l) => l.msg === 'exception run')).toBe(true); // the run did log, so the absence above means something
    const stored = [
      ...(r.app.db.prepare('SELECT last_counts, last_error_class FROM exception_runs').all() as object[]),
      ...(r.app.db.prepare('SELECT data, reason, ref FROM exception_checks').all() as object[]),
      ...(r.app.db.prepare('SELECT detail, target_id FROM audit_log').all() as object[]),
      ...(r.app.db.prepare('SELECT title, payload, ops_ref FROM conversations WHERE ops_type = ?').all('exc_eligibility') as object[]),
      ...(r.app.db.prepare("SELECT detail FROM conversation_events WHERE type = 'exception'").all() as object[]),
    ];
    expect(JSON.stringify(stored)).not.toMatch(words);
    for (const refused of [await r.call('GET', '/api/exceptions/999999', r.cookies.member), await r.call('POST', `/api/exceptions/${item}/actions/mark_verified`, r.cookies.member, {})]) {
      expect(refused.raw).not.toMatch(words);
    }
  });
});
