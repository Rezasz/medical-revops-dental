// FD-75's photo consent end to end: FD-7's mock Dentrix (with its photo consents and the simulator's Sign photo consent),
// the mirror synced by runFullSync, FD-16's gate sending through the mock messaging providers. The clock is frozen on
// Tuesday 2026-11-10 at 10:00 in Phoenix. Patients are the mock's fictional ones, chosen by query, never by name.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, seedAgent, testEnv, TEST_SETTINGS_KEY, type TestApp } from '../../test/helpers.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ContentInput } from '../contracts.js';
import { recordInbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { CONTENT_APPROVAL_SEED } from '../exceptions/approvals.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { PatientDocument } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { simModule } from '../mocks/sim/routes.js';
import { seedWorkflows } from '../workflows/store.js';
import { approveContent } from './approval.js';
import { checkConsentNow, checkPendingConsents, consentOnFile, requestConsent, startConsentCheck } from './consent.js';
import { ContentError, createItem, getItem, markPublished, scheduleItem, submitItem, transition } from './store.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z'); // Tuesday 10:00 in Phoenix
const DAY = 86_400_000;
const PHOTO = 'Photo and marketing consent';
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
const EN_TEXT = (first: string): string =>
  `Hi ${first}, this is Atlantic Dental. We'd love to share your smile on our social media, but only with your written permission. If you're happy to, we'll have a short photo consent form for you to sign at your next visit — or reply here with any questions. Saying no is completely fine. Reply STOP to opt out.`;

let clockMs = T0;
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  t: TestApp;
  db: Db;
  mocks: RunningMocks;
  staff: { kind: 'staff'; id: number };
  /** an active mirror patient with no photo consent in the mock, by the query's order */
  patient(where?: string): { id: string; first_name: string; phone: string | null; email: string | null };
  /** the simulator's Sign photo consent */
  sign(patientId: string): Promise<number>;
  item(patientId: string | null, over?: Partial<ContentInput>): number;
  /** the first `n` active mirror patients with no photo consent in the mock */
  unsigned(n: number): string[];
}

async function rig(): Promise<Rig> {
  clockMs = T0;
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule, messagingModule, simModule] });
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
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  const { db, deps } = t;
  seedConnectorsFromEnv(db, env, KEY);
  seedChannelsFromEnv(db, env, KEY);
  deps.channels.reload();
  setOutreachPaused(db, false);
  expect((await runFullSync(deps)).ok).toBe(true);
  createTeam(db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(db, 'atlantic', [CONTENT_APPROVAL_SEED]);
  const staff = { kind: 'staff' as const, id: seedAgent(db, { first_name: 'Odo', last_name: 'Quarry' }).id };
  const signed = (): Set<string> => new Set(mocks.store.list<PatientDocument>('document').filter((d) => d.title === PHOTO).map((d) => d.patient_id));
  return {
    t,
    db,
    mocks,
    staff,
    patient(where = "preferred_channel = 'sms' AND preferred_language = 'en' AND phone IS NOT NULL") {
      const taken = signed();
      const rows = db.prepare(`SELECT id, first_name, phone, email FROM crm_patients WHERE status = 'active' AND ${where} ORDER BY id`).all() as ReturnType<Rig['patient']>[];
      const p = rows.find((r) => !taken.has(r.id));
      if (!p) throw new Error('no such patient in the mock');
      return p;
    },
    unsigned(n) {
      const taken = signed();
      return (db.prepare("SELECT id FROM crm_patients WHERE status = 'active' ORDER BY id").pluck().all() as string[]).filter((x) => !taken.has(x)).slice(0, n);
    },
    async sign(patientId) {
      const res = await fetch(`${mocks.url}/sim/api/patients/${patientId}/photo-consent`, { method: 'POST', headers: { authorization: `Bearer ${secret('MOCKS_SIMULATOR_TOKEN')}` } });
      return res.status;
    },
    item(patientId, over = {}) {
      return createItem(
        db,
        {
          type: 'social_post',
          title: 'A smile we love',
          body: 'Bright smiles start with a check-up twice a year. #smile #phoenix',
          visual: 'A patient smiling in the chair',
          channels: ['instagram'],
          tags: [],
          featured_patient_id: patientId,
          ...over,
          source: 'manual',
          source_ref: null,
          ai: false,
        },
        staff,
      ).id;
    },
  };
}

const signal = (): AbortSignal => AbortSignal.timeout(10_000);
const putDoc = (r: Rig, doc: Omit<PatientDocument, 'id'> & { id?: string }): string => {
  const id = doc.id ?? `doc_t${r.mocks.store.list('document').length + 1}`;
  r.mocks.store.put<PatientDocument>('document', id, { ...doc, id });
  return id;
};
const refusal = async (p: Promise<unknown>): Promise<ContentError> => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ContentError);
  return err as ContentError;
};

describe('photo consent', () => {
  it('a matching consent within 24 months is on file; an older one, another title, or no pms connector is not', async () => {
    const r = await rig();
    const { deps } = r.t;
    const p = r.patient();
    const read = () => consentOnFile(deps, p.id, signal());
    expect(await read()).toBe('needed');
    // Another title, or another kind with the title: not a photo consent.
    putDoc(r, { patient_id: p.id, kind: 'consent', title: 'Treatment consent form', created_on: '2026-11-01' });
    putDoc(r, { patient_id: p.id, kind: 'xray', title: PHOTO, created_on: '2026-11-01' });
    expect(await read()).toBe('needed');
    // One day older than 24 months: not current.
    const old = putDoc(r, { patient_id: p.id, kind: 'consent', title: PHOTO, created_on: '2024-11-09' });
    expect(await read()).toBe('needed');
    r.mocks.store.remove('document', old);
    // 24 months to the day, the title in another case and with an accent: on file.
    putDoc(r, { patient_id: p.id, kind: 'consent', title: 'PHOTO AND MARKETING CONSÉNT', created_on: '2024-11-10' });
    expect(await read()).toBe('on_file');
    // The title is the setting's.
    r.db.prepare("INSERT INTO settings (key, value) VALUES ('content.consent_title', ?)").run(JSON.stringify('Social media release'));
    expect(await read()).toBe('needed');
    r.db.prepare("DELETE FROM settings WHERE key = 'content.consent_title'").run();
    expect(await read()).toBe('on_file');

    // No pms connector: unknown, and the daily check does not take it as on file.
    const id = r.item(p.id);
    transition(r.db, id, ['drafting'], 'needs_consent', {}, r.staff);
    const real = deps.connectors;
    deps.connectors = { ...real, forRole: ((role: Parameters<typeof real.forRole>[0]) => (role === 'pms' ? null : real.forRole(role))) as typeof real.forRole };
    expect(await read()).toBe('unknown');
    expect(await checkPendingConsents(deps, signal())).toBe(1);
    expect(getItem(r.db, id)).toMatchObject({ status: 'needs_consent', approval_id: null });
    deps.connectors = real;
    expect(await checkPendingConsents(deps, signal())).toBe(1);
    expect(getItem(r.db, id)).toMatchObject({ status: 'in_review', featured: { consent: 'on_file' } });
  });

  it("submit without consent goes to needs_consent; the simulator's signature and a check move it to in_review", async () => {
    const r = await rig();
    const { deps } = r.t;
    const p = r.patient();
    const id = r.item(p.id);
    const waiting = await submitItem(deps, id, r.staff, signal());
    expect(waiting).toMatchObject({ status: 'needs_consent', approval_id: null, featured: { patient_id: p.id, consent: 'needed', checked_at: '2026-11-10T17:00:00.000Z' } });

    expect(await r.sign(p.id)).toBe(204);
    clockMs += 2 * 60_000;
    const moved = await checkConsentNow(deps, id, r.staff, signal());
    expect(moved).toMatchObject({ status: 'in_review', featured: { consent: 'on_file', checked_at: '2026-11-10T17:02:00.000Z' } });
    expect(moved.approval_id).not.toBeNull();
    expect(r.db.prepare("SELECT detail FROM audit_log WHERE action = 'content.consent_check' ORDER BY id").pluck().all()).toEqual([
      JSON.stringify({ item: id, patient: p.id, result: 'needed' }),
      JSON.stringify({ item: id, patient: p.id, result: 'on_file' }),
    ]);
  });

  it('a consent that disappears sends a scheduled item back', async () => {
    const r = await rig();
    const { deps } = r.t;
    const p = r.patient();
    const doc = putDoc(r, { patient_id: p.id, kind: 'consent', title: PHOTO, created_on: '2026-10-01' });
    const id = r.item(p.id);
    const inReview = await submitItem(deps, id, r.staff, signal());
    expect(inReview.status).toBe('in_review');
    const approved = await approveContent(deps, id, inReview.version, r.staff, signal(), { closeItem: true });
    const scheduled = await scheduleItem(deps, id, '2026-11-12T17:00:00.000Z', r.staff, signal());
    expect([approved.status, scheduled.status, scheduled.scheduled_for]).toEqual(['approved', 'scheduled', '2026-11-12T17:00:00.000Z']);

    // Dentrix does not answer: publishing is refused and nothing moves.
    const real = deps.connectors;
    deps.connectors = { ...real, forRole: ((role: Parameters<typeof real.forRole>[0]) => (role === 'pms' ? null : real.forRole(role))) as typeof real.forRole };
    expect((await refusal(markPublished(deps, id, r.staff, signal()))).code).toBe('consent_missing');
    expect(getItem(r.db, id)?.status).toBe('scheduled');
    deps.connectors = real;

    // An item in review whose consent went away is not approved, and stays in review.
    const q0 = r.patient();
    const doc0 = putDoc(r, { patient_id: q0.id, kind: 'consent', title: PHOTO, created_on: '2026-10-01' });
    const id0 = r.item(q0.id);
    const waiting = await submitItem(deps, id0, r.staff, signal());
    expect(waiting.status).toBe('in_review');
    r.mocks.store.remove('document', doc0);
    expect((await refusal(approveContent(deps, id0, waiting.version, r.staff, signal(), { closeItem: true }))).code).toBe('consent_missing');
    expect(getItem(r.db, id0)?.status).toBe('in_review');

    // The consent is gone: Check again sends the scheduled item back, unscheduled.
    r.mocks.store.remove('document', doc);
    clockMs += 2 * 60_000;
    expect(await checkConsentNow(deps, id, r.staff, signal())).toMatchObject({ status: 'needs_consent', scheduled_for: null, featured: { consent: 'needed' } });

    // And publishing an approved item whose consent went away sends it back too.
    const q = r.patient();
    const doc2 = putDoc(r, { patient_id: q.id, kind: 'consent', title: PHOTO, created_on: '2026-10-01' });
    const id2 = r.item(q.id);
    await approveContent(deps, id2, (await submitItem(deps, id2, r.staff, signal())).version, r.staff, signal(), { closeItem: true });
    r.mocks.store.remove('document', doc2);
    expect((await refusal(markPublished(deps, id2, r.staff, signal()))).code).toBe('consent_missing');
    expect(getItem(r.db, id2)).toMatchObject({ status: 'needs_consent', published_at: null });
  });

  it('request consent goes through the gate as proactive with the fixed text, at most once in 30 days', async () => {
    const r = await rig();
    const { deps } = r.t;
    const p = r.patient();
    const id = r.item(p.id);
    await submitItem(deps, id, r.staff, signal());
    const sent = await requestConsent(deps, id, r.staff, signal());
    expect(sent).toMatchObject({ outcome: 'sent', reason: null, item: { status: 'needs_consent', featured: { consent: 'requested', requested_at: '2026-11-10T17:00:00.000Z' } } });
    const outbound = () => listMockMessages(r.mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound' && m.to === p.phone);
    expect(outbound().map((m) => m.body)).toEqual([EN_TEXT(p.first_name)]);
    expect(r.db.prepare('SELECT kind, author_kind, client_ref, patient_id, outcome FROM send_log').all()).toEqual([
      { kind: 'proactive', author_kind: 'staff', client_ref: `consent:${id}:2026-11-10`, patient_id: p.id, outcome: 'sent' },
    ]);
    // Again that day for the same item: the gate's first decision, and nothing more is sent.
    expect((await requestConsent(deps, id, r.staff, signal())).outcome).toBe('sent');
    expect(outbound()).toHaveLength(1);

    // Another item featuring the same patient: within 30 days it is refused, before the gate.
    const other = r.item(p.id, { title: 'Another smile' });
    clockMs = T0 + 29 * DAY;
    expect((await refusal(requestConsent(deps, other, r.staff, signal()))).code).toBe('consent_recently_requested');
    expect(outbound()).toHaveLength(1);
    // 30 days and a minute later it goes.
    clockMs = T0 + 30 * DAY + 60_000;
    expect((await requestConsent(deps, other, r.staff, signal())).outcome).toBe('sent');
    expect(outbound()).toHaveLength(2);
    expect(r.db.prepare("SELECT detail FROM audit_log WHERE action = 'content.consent_request' ORDER BY id").pluck().all()).toEqual([
      JSON.stringify({ item: id, patient: p.id, outcome: 'sent' }),
      JSON.stringify({ item: id, patient: p.id, outcome: 'sent' }),
      JSON.stringify({ item: other, patient: p.id, outcome: 'sent' }),
    ]);

    // A Spanish-speaking patient who prefers email gets the Spanish text by email.
    const es = r.patient("preferred_channel = 'email' AND preferred_language = 'es' AND email IS NOT NULL");
    const esItem = r.item(es.id);
    expect((await requestConsent(deps, esItem, r.staff, signal())).outcome).toBe('sent');
    const mail = listMockMessages(r.mocks.ctx, { channel: 'email' }).filter((m) => m.direction === 'outbound' && m.to === es.email);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.body).toMatch(new RegExp(`^Hola ${es.first_name}, le escribe Atlantic Dental\\. `));
    expect(mail[0]!.body).toContain('STOP');
  });

  it('two requests at once for two items featuring one patient send once', async () => {
    const r = await rig();
    const { deps } = r.t;
    const p = r.patient();
    const first = r.item(p.id);
    const second = r.item(p.id, { title: 'Another smile' });
    // Hold the first send at its provider, so its send_log row stays reserved while the second request arrives.
    const sms = deps.channels.forChannel('sms');
    if (!sms) throw new Error('no sms provider');
    const original = sms.send.bind(sms);
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    cleanups.push(() => release());
    vi.spyOn(sms, 'send').mockImplementationOnce(async (...args) => {
      await held;
      return original(...args);
    });
    const firstRequest = requestConsent(deps, first, r.staff, signal());
    expect(r.db.prepare('SELECT client_ref, outcome FROM send_log').all()).toEqual([{ client_ref: `consent:${first}:2026-11-10`, outcome: 'reserved' }]);

    // FD-75's own rule refuses it before the gate (so not the gate's daily cap): the reserved request counts.
    const err = await refusal(requestConsent(deps, second, r.staff, signal()));
    expect([err.code, err.status]).toEqual(['consent_recently_requested', 409]);

    release();
    expect((await firstRequest).outcome).toBe('sent');
    expect(listMockMessages(r.mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound' && m.to === p.phone).map((m) => m.body)).toEqual([EN_TEXT(p.first_name)]);
    expect(r.db.prepare('SELECT client_ref, outcome FROM send_log').all()).toEqual([{ client_ref: `consent:${first}:2026-11-10`, outcome: 'sent' }]);
    expect(r.db.prepare("SELECT detail FROM audit_log WHERE action = 'content.consent_request'").pluck().all()).toEqual([JSON.stringify({ item: first, patient: p.id, outcome: 'sent' })]);
  });

  it('outside the send window it is blocked and says so', async () => {
    const r = await rig();
    const { deps } = r.t;
    const p = r.patient();
    const id = r.item(p.id);
    clockMs = Date.parse('2026-11-11T04:00:00.000Z'); // Tuesday 21:00 in Phoenix
    const res = await requestConsent(deps, id, r.staff, signal());
    expect(res).toMatchObject({ outcome: 'blocked', reason: 'outside_window', item: { featured: { consent: 'needed', requested_at: null } } });
    expect(listMockMessages(r.mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound')).toEqual([]);
    expect(r.db.prepare("SELECT detail FROM audit_log WHERE action = 'content.consent_request'").pluck().all()).toEqual([JSON.stringify({ item: id, patient: p.id, outcome: 'blocked' })]);
    // A blocked request does not count toward the 30 days: the next morning it goes.
    clockMs = Date.parse('2026-11-11T16:00:00.000Z'); // Wednesday 09:00
    expect((await requestConsent(deps, id, r.staff, signal())).outcome).toBe('sent');
  });

  it('the daily check runs once a practice day from 05:30, takes at most 50 items, and stops cleanly', async () => {
    const r = await rig();
    const { deps } = r.t;
    const patients = r.unsigned(3);
    const ids: number[] = [];
    for (let n = 0; n < 57; n++) {
      const id = r.item(patients[n % patients.length] as string);
      transition(r.db, id, ['drafting'], 'needs_consent', {}, r.staff);
      ids.push(id);
    }
    // Five were checked before: three on Nov 7, two on Nov 9. The rest never were.
    const setChecked = r.db.prepare('UPDATE content_items SET consent_checked_at = ? WHERE id = ?');
    for (const id of ids.slice(0, 3)) setChecked.run('2026-11-07T12:00:00.000Z', id);
    for (const id of ids.slice(3, 5)) setChecked.run('2026-11-09T12:00:00.000Z', id);
    const checkedAt = (at: string): number[] => r.db.prepare('SELECT id FROM content_items WHERE consent_checked_at = ? ORDER BY id').pluck().all(at) as number[];

    clockMs = Date.parse('2026-11-11T12:29:00.000Z'); // Wednesday 05:29 in Phoenix
    const job = startConsentCheck(deps, 5);
    let stopped = false;
    cleanups.push(async () => {
      if (!stopped) await job.stop();
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(r.db.prepare('SELECT COUNT(*) FROM content_items WHERE consent_checked_at >= ?').pluck().get('2026-11-10')).toBe(0);

    // 05:30: one round of 50, the never-checked first.
    clockMs = Date.parse('2026-11-11T12:30:00.000Z');
    const day1 = '2026-11-11T12:30:00.000Z';
    await vi.waitFor(() => expect(checkedAt(day1)).toHaveLength(50), { timeout: 8000, interval: 20 });
    expect(checkedAt(day1)).toEqual(ids.slice(5, 55));
    // Later that day: no second round.
    clockMs = Date.parse('2026-11-11T20:00:00.000Z');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(checkedAt('2026-11-11T20:00:00.000Z')).toEqual([]);

    // The next day at 05:30: the two never checked, then the oldest checks, 50 in all.
    clockMs = Date.parse('2026-11-12T12:30:00.000Z');
    const day2 = '2026-11-12T12:30:00.000Z';
    await vi.waitFor(() => expect(checkedAt(day2)).toHaveLength(50), { timeout: 8000, interval: 20 });
    expect(checkedAt(day2)).toEqual([...ids.slice(55, 57), ...ids.slice(0, 5), ...ids.slice(5, 48)].sort((a, b) => a - b));

    // A round whose Dentrix call hangs: stop() aborts it, waits for it, and no tick follows.
    const real = deps.connectors;
    let calls = 0;
    deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'pms' || client === null) return client;
        return {
          ...client,
          call: (_name: string, _args: unknown, s: AbortSignal) => {
            calls += 1;
            return new Promise((resolve) => s.addEventListener('abort', () => resolve({ ok: false, code: 'timeout' })));
          },
        };
      }) as typeof real.forRole,
    };
    clockMs = Date.parse('2026-11-13T12:30:00.000Z');
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 4000, interval: 10 });
    await job.stop();
    stopped = true;
    expect(checkedAt('2026-11-13T12:30:00.000Z')).toEqual([]);
    clockMs = Date.parse('2026-11-14T12:30:00.000Z');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toBe(1);
    expect(ids.map((id) => getItem(r.db, id)?.status).filter((s) => s !== 'needs_consent')).toEqual([]);
  });

  it('Check again twice within a minute is 429', async () => {
    const r = await rig();
    const { deps } = r.t;
    const id = r.item(r.patient().id);
    await submitItem(deps, id, r.staff, signal());
    await checkConsentNow(deps, id, r.staff, signal());
    clockMs += 59_000;
    const err = await refusal(checkConsentNow(deps, id, r.staff, signal()));
    expect([err.code, err.status]).toEqual(['rate_limited', 429]);
    clockMs += 2_000;
    expect((await checkConsentNow(deps, id, r.staff, signal())).status).toBe('needs_consent');
    // The limit is per item: another item is checked at once.
    const other = r.item(r.patient().id);
    expect((await checkConsentNow(deps, other, r.staff, signal())).featured?.consent).toBe('needed');
  });

  it('a consent request is proactive even when the patient wrote an hour ago: outside the window it is blocked, not sent as a reply', async () => {
    const r = await rig();
    const { deps } = r.t;
    const p = r.patient();
    const id = r.item(p.id);
    clockMs = Date.parse('2026-11-11T03:00:00.000Z'); // Tuesday 20:00 in Phoenix: the patient writes in
    expect(recordInbound(r.db, { channel: 'sms', address: p.phone!, body: 'Hello, quick question' }).duplicate).toBe(false);
    clockMs = Date.parse('2026-11-11T04:00:00.000Z'); // 21:00, an hour later: outside the send window
    const res = await requestConsent(deps, id, r.staff, signal());
    expect(res).toMatchObject({ outcome: 'blocked', reason: 'outside_window', item: { featured: { consent: 'needed', requested_at: null } } });
    expect(listMockMessages(r.mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound' && m.to === p.phone)).toEqual([]);
    expect(r.db.prepare('SELECT kind, outcome, reason FROM send_log').all()).toEqual([{ kind: 'proactive', outcome: 'blocked', reason: 'outside_window' }]);
  });
});
