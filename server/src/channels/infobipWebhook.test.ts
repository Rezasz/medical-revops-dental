import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, captureLogger, testEnv, TEST_SETTINGS_KEY, type TestApp } from '../../test/helpers.js';
import { listMessages, openPatientConversation, recordOutbound } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import { addToDemoAllowlist } from '../gate/allowlist.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { inboundIdle, type InboundHandler } from './inbound.js';

// The handlers the inbound path runs: none here, so a recorded text triggers nothing.
const testHandlers = vi.hoisted(() => [] as InboundHandler[]);
vi.mock('./inbound.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./inbound.js')>()), INBOUND_HANDLERS: testHandlers }));

const key = parseSettingsKey(TEST_SETTINGS_KEY);
// Provisional fixtures (test/fixtures/infobip/README.md).
const fixture = (name: string): string => readFileSync(new URL(`../../test/fixtures/infobip/${name}`, import.meta.url), 'utf8');

// An invented account and secret; the practice's and fictional patients' 555 numbers.
const SECRET = 'feedfacefeedfacefeedface';
const PRACTICE = '+16025550100';
const PATIENT = '+16025550142';
const PATIENT_2 = '+16025550143';
const STRANGER = '+16025550177';
const INBOUND = '/webhooks/infobip/sms';
const STATUS = '/webhooks/infobip/sms/status';

const open: TestApp[] = [];
afterEach(async () => {
  await inboundIdle();
  for (const t of open.splice(0)) await t.cleanup();
});

/** The Infobip SMS channel as an admin would add it in the Integrations screen. */
function addInfobip(db: Db, enabled = true, secret = true): number {
  const view = createIntegration(db, { kind: 'channel', provider: 'infobip_sms', role: 'sms', name: 'Infobip SMS', config: { base_url: 'https://abc123.api.infobip.com', from_number: PRACTICE } });
  setSecret(db, key, view.id, 'api_key', 'f00dfeedf00dfeedf00dfeedf00dfeed-0000');
  if (secret) setSecret(db, key, view.id, 'infobip_webhook_secret', SECRET);
  if (enabled) setEnabled(db, view.id, true);
  return view.id;
}

async function setup(o: { infobip?: boolean; secret?: boolean } = {}) {
  const cap = captureLogger();
  const t = await buildTestApp({ env: testEnv({ PUBLIC_URL: 'https://medrev.example.test' }), log: cap.log });
  open.push(t);
  const id = o.infobip === false ? null : addInfobip(t.db, true, o.secret !== false);
  t.deps.channels.reload();
  addToDemoAllowlist(t.db, { phone: PATIENT, label: 'Demo phone' }, null);
  addToDemoAllowlist(t.db, { phone: PATIENT_2, label: 'Demo phone 2' }, null);
  return { t, cap, id };
}

const basic = (password: string): string => `Basic ${Buffer.from(`medrev:${password}`, 'utf8').toString('base64')}`;

/** The JSON posted with the secret as its Basic password, unless `auth` says otherwise. */
function post(t: TestApp, path: string, body: string, auth: Record<string, string> = { authorization: basic(SECRET) }) {
  return t.app.inject({ method: 'POST', url: path, payload: body, headers: { 'content-type': 'application/json', ...auth } });
}

/** The inbound fixture with its one result's fields changed, or several results built from it. */
function inbound(...changes: Record<string, string>[]): string {
  const doc = JSON.parse(fixture('inbound-sms.json')) as { results: Record<string, unknown>[] };
  const [first] = doc.results;
  doc.results = (changes.length ? changes : [{}]).map((c) => ({ ...first, ...c }));
  return JSON.stringify(doc);
}

const patientThread = (db: Db, phone = PATIENT) =>
  db.prepare("SELECT id FROM conversations WHERE kind = 'patient' AND channel = 'sms' AND address = ?").pluck().get(phone) as number | undefined;
const smsThreads = (db: Db) => db.prepare("SELECT COUNT(*) FROM conversations WHERE channel = 'sms'").pluck().get();

describe("Infobip's inbound SMS webhook", () => {
  it('lands an authenticated text in a conversation and answers 200', async () => {
    const { t, cap } = await setup();
    const res = await post(t, INBOUND, fixture('inbound-sms.json'));
    expect(res.statusCode).toBe(200);
    const id = patientThread(t.db);
    expect(id).toBeDefined();
    const [message] = listMessages(t.db, id as number);
    expect(message).toMatchObject({ direction: 'in', body: 'Hi, can I book a cleaning next week?', provider_message_id: '2491729790183409612' });
    // Ids and outcomes only.
    expect(cap.text()).not.toContain('cleaning');
    expect(cap.text()).not.toContain('5550142');
    expect(cap.text()).not.toContain(SECRET);
  });

  it('takes each of several results in one request', async () => {
    const { t } = await setup();
    const res = await post(t, INBOUND, inbound({ messageId: '2491729790183409701' }, { messageId: '2491729790183409702', from: '16025550143', text: 'Can I move it?' }));
    expect(res.statusCode).toBe(200);
    expect(listMessages(t.db, patientThread(t.db) as number).map((m) => m.provider_message_id)).toEqual(['2491729790183409701']);
    expect(listMessages(t.db, patientThread(t.db, PATIENT_2) as number).map((m) => m.body)).toEqual(['Can I move it?']);
  });

  it('ignores a messageId already handled, in memory and in the database', async () => {
    const { t } = await setup();
    expect((await post(t, INBOUND, fixture('inbound-sms.json'))).statusCode).toBe(200);
    expect((await post(t, INBOUND, fixture('inbound-sms.json'))).statusCode).toBe(200);
    // The same id twice in one batch, past the memory's first sighting only once.
    expect((await post(t, INBOUND, inbound({ messageId: '2491729790183409703' }, { messageId: '2491729790183409703' }))).statusCode).toBe(200);
    expect(listMessages(t.db, patientThread(t.db) as number).map((m) => m.provider_message_id)).toEqual(['2491729790183409612', '2491729790183409703']);
  });

  it('drops a sender off the demo allowlist in fictional mode: a count, no conversation', async () => {
    const { t, cap } = await setup();
    const res = await post(t, INBOUND, inbound({ from: STRANGER.slice(1), messageId: '2491729790183409704' }));
    expect(res.statusCode).toBe(200);
    expect(smsThreads(t.db)).toBe(0);
    expect(t.db.prepare('SELECT channel, reason, count FROM inbound_drops').all()).toEqual([{ channel: 'sms', reason: 'not_allowlisted', count: 1 }]);
    // The outcome is logged, never the number or the text.
    expect(cap.text()).toContain('not_allowlisted');
    for (const s of ['5550177', '6025550177', 'cleaning']) expect(cap.text()).not.toContain(s);
  });

  it('refuses with 403 a wrong password, another scheme, no header, or a bad signature, and records nothing', async () => {
    const { t, cap } = await setup();
    const body = fixture('inbound-sms.json');
    const refusals = [
      await post(t, INBOUND, body, { authorization: basic(`${SECRET}x`) }),
      await post(t, INBOUND, body, { authorization: `Bearer ${SECRET}` }),
      await post(t, INBOUND, body, {}),
      await post(t, INBOUND, body, { 'x-hub-signature': createHmac('sha256', 'another-secret-of-length-20').update(body).digest('hex') }),
    ];
    expect(refusals.map((r) => r.statusCode)).toEqual([403, 403, 403, 403]);
    expect(smsThreads(t.db)).toBe(0);
    expect(cap.text()).toContain('invalid_signature');
    for (const s of ['5550142', 'cleaning', SECRET]) expect(cap.text()).not.toContain(s);
  });

  it('refuses an empty, truncated or extended signature', async () => {
    const { t } = await setup();
    const body = fixture('inbound-sms.json');
    const hex = createHmac('sha256', SECRET).update(body).digest('hex');
    const b64 = createHmac('sha256', SECRET).update(body).digest('base64');
    const codes: number[] = [];
    for (const sig of ['sha256=', ' ', hex.slice(0, 8), hex.slice(0, 63), `${hex}0`, b64.slice(0, 43), `${b64}=`, `sha256=${hex[0]}`]) {
      codes.push((await post(t, INBOUND, body, { 'x-hub-signature': sig })).statusCode);
    }
    expect(codes).toEqual(codes.map(() => 403));
    expect(smsThreads(t.db)).toBe(0);
  });

  it('refuses every request while the Infobip channel has no webhook secret, and records nothing', async () => {
    const { t } = await setup({ secret: false });
    const body = fixture('inbound-sms.json');
    const codes = [
      (await post(t, INBOUND, body, { authorization: basic('') })).statusCode,
      (await post(t, INBOUND, body, {})).statusCode,
      (await post(t, INBOUND, body, { 'x-hub-signature': createHmac('sha256', '').update(body).digest('hex') })).statusCode,
      (await post(t, STATUS, fixture('report-undeliverable.json'), {})).statusCode,
    ];
    expect(codes).toEqual([403, 403, 403, 403]);
    expect(smsThreads(t.db)).toBe(0);
  });

  it("accepts the body's HMAC in X-Hub-Signature in place of Basic", async () => {
    const { t } = await setup();
    const body = fixture('inbound-sms.json');
    const res = await post(t, INBOUND, body, { 'x-hub-signature': createHmac('sha256', SECRET).update(body).digest('hex') });
    expect(res.statusCode).toBe(200);
    expect(patientThread(t.db)).toBeDefined();
  });

  it('is 404 while the mock holds the SMS channel, with an Infobip channel added but disabled', async () => {
    const { t } = await setup({ infobip: false });
    const mock = createIntegration(t.db, { kind: 'channel', provider: 'mock_sms', role: 'sms', name: 'Mock SMS', config: { base_url: 'http://127.0.0.1:9', from_number: PRACTICE } });
    setEnabled(t.db, mock.id, true);
    addInfobip(t.db, false);
    t.deps.channels.reload();
    expect(t.deps.channels.forChannel('sms')?.integrationId).toBe(mock.id);
    expect((await post(t, INBOUND, fixture('inbound-sms.json'))).statusCode).toBe(404);
    expect((await post(t, STATUS, fixture('report-undeliverable.json'))).statusCode).toBe(404);
    expect(t.deps.channels.infobipSms?.()).toBeNull();
  });

  it("the Infobip secret never keys the mock SMS webhook: it is not the channel's webhookSecret", async () => {
    const { t } = await setup();
    expect(t.deps.channels.infobipSms?.()?.webhookSecret()).toBe(SECRET);
    expect(t.deps.channels.webhookSecret('sms')).toBeNull();
  });
});

describe("Infobip's delivery reports", () => {
  function sentText(t: TestApp, providerId = '2034072219640523073') {
    const c = openPatientConversation(t.db, { channel: 'sms', address: PATIENT }, { kind: 'system' }).conversation;
    const sent = recordOutbound(t.db, c.id, { body: 'See you Tuesday.', author: { kind: 'system' }, delivery: 'sent', provider_message_id: providerId });
    return { c, sent, delivery: () => listMessages(t.db, c.id).find((m) => m.id === sent.id)?.delivery };
  }

  it('records an UNDELIVERABLE text as failed, by its messageId, and logs the numeric error id only', async () => {
    const { t, cap } = await setup();
    const { sent, delivery } = sentText(t);
    expect((await post(t, STATUS, fixture('report-undeliverable.json'))).statusCode).toBe(200);
    expect(delivery()).toBe('failed');
    expect(cap.lines().find((l) => l.outcome === 'delivery_moved')).toMatchObject({ status: 'failed', infobip_error: 27, message_id: sent.id });
    expect(cap.text()).not.toContain('5550142');
    expect(cap.text()).not.toContain('Absent');
    expect(cap.text()).toContain('delivery_moved');
    for (const w of ['Tuesday', SECRET]) expect(cap.text()).not.toContain(w);
  });

  it('maps each status group: DELIVERED to delivered; REJECTED and EXPIRED to failed; PENDING changes nothing', async () => {
    const { t } = await setup();
    const report = (messageId: string, groupName: string) => {
      const doc = JSON.parse(fixture('report-undeliverable.json')) as { results: Record<string, unknown>[] };
      doc.results = doc.results.map((r) => ({ ...r, messageId, status: { ...(r.status as object), groupName } }));
      return JSON.stringify(doc);
    };
    const cases: [string, string, string][] = [
      ['2034072219640523101', 'PENDING', 'sent'],
      ['2034072219640523102', 'DELIVERED', 'delivered'],
      ['2034072219640523103', 'REJECTED', 'failed'],
      ['2034072219640523104', 'EXPIRED', 'failed'],
      ['2034072219640523105', 'UNDELIVERABLE', 'failed'],
    ];
    for (const [id, group, want] of cases) {
      const { delivery } = sentText(t, id);
      expect((await post(t, STATUS, report(id, group))).statusCode).toBe(200);
      expect(delivery(), group).toBe(want);
    }
  });

  it('refuses an unauthenticated report', async () => {
    const { t } = await setup();
    const { delivery } = sentText(t);
    expect((await post(t, STATUS, fixture('report-undeliverable.json'), {})).statusCode).toBe(403);
    expect(delivery()).toBe('sent');
  });
});
