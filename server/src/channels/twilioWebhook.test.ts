import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, captureLogger, testEnv, TEST_SETTINGS_KEY, type TestApp } from '../../test/helpers.js';
import { listMessages, openPatientConversation, recordOutbound } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import { addToDemoAllowlist } from '../gate/allowlist.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { inboundIdle, type InboundHandler } from './inbound.js';
import { TWILIO_SIGNATURE_HEADER, twilioSignature } from './twilioSignature.js';

// The handlers the inbound path runs: none here, so a recorded text triggers nothing.
const testHandlers = vi.hoisted(() => [] as InboundHandler[]);
vi.mock('./inbound.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./inbound.js')>()), INBOUND_HANDLERS: testHandlers }));

const key = parseSettingsKey(TEST_SETTINGS_KEY);
// Provisional fixtures (test/fixtures/twilio/README.md).
const fixture = (name: string): string => readFileSync(new URL(`../../test/fixtures/twilio/${name}`, import.meta.url), 'utf8');

// An invented account; the practice's and fictional patients' 555 numbers.
const ACCOUNT = 'AC0123456789abcdef0123456789abcdef';
const TOKEN = 'f00dfeedf00dfeedf00dfeedf00dfeed';
const PRACTICE = '+16025550100';
const PATIENT = '+16025550142';
const STRANGER = '+16025550177';
const PUBLIC_URL = 'https://medrev.example.test';
const INBOUND = '/webhooks/twilio/sms';
const STATUS = '/webhooks/twilio/sms/status';

const open: TestApp[] = [];
afterEach(async () => {
  await inboundIdle();
  for (const t of open.splice(0)) await t.cleanup();
});

/** The Twilio SMS channel as an admin would add it in the Integrations screen. */
function addTwilio(db: Db, enabled = true, withToken = true): number {
  const view = createIntegration(db, { kind: 'channel', provider: 'twilio_sms', role: 'sms', name: 'Twilio SMS', config: { account_sid: ACCOUNT, from_number: PRACTICE } });
  if (withToken) setSecret(db, key, view.id, 'auth_token', TOKEN);
  if (enabled) setEnabled(db, view.id, true);
  return view.id;
}

async function setup(o: { twilio?: boolean; token?: boolean } = {}) {
  const cap = captureLogger();
  const t = await buildTestApp({ env: testEnv({ PUBLIC_URL }), log: cap.log });
  open.push(t);
  const id = o.twilio === false ? null : addTwilio(t.db, true, o.token !== false);
  t.deps.channels.reload();
  addToDemoAllowlist(t.db, { phone: PATIENT, label: 'Demo phone' }, null);
  return { t, cap, id };
}

/** The form with some fields changed, signed as Twilio signs it, unless `sign` says otherwise. */
function post(t: TestApp, path: string, form: string, o: { set?: Record<string, string>; token?: string; url?: string; signature?: string | null } = {}) {
  const params = new URLSearchParams(form);
  for (const [k, v] of Object.entries(o.set ?? {})) params.set(k, v);
  const payload = params.toString();
  const signature = o.signature === undefined ? twilioSignature(o.token ?? TOKEN, o.url ?? `${PUBLIC_URL}${path}`, [...params.entries()]) : o.signature;
  return t.app.inject({
    method: 'POST',
    url: path,
    payload,
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', ...(signature !== null ? { [TWILIO_SIGNATURE_HEADER]: signature } : {}) },
  });
}

const patientThread = (db: Db, phone = PATIENT) =>
  db.prepare("SELECT id FROM conversations WHERE kind = 'patient' AND channel = 'sms' AND address = ?").pluck().get(phone) as number | undefined;

describe("Twilio's inbound SMS webhook", () => {
  it('lands a signed text in a conversation and answers an empty TwiML response', async () => {
    const { t, cap } = await setup();
    const res = await post(t, INBOUND, fixture('inbound-sms.form'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/xml/);
    expect(res.body).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');
    const id = patientThread(t.db);
    expect(id).toBeDefined();
    const [message] = listMessages(t.db, id as number);
    expect(message).toMatchObject({ direction: 'in', body: 'Hi, can I book a cleaning next week?', provider_message_id: 'SM0123456789abcdef0123456789ab0101' });
    // Ids and outcomes only.
    expect(cap.text()).not.toContain('cleaning');
    expect(cap.text()).not.toContain('5550142');
    expect(cap.text()).not.toContain(TOKEN);
  });

  it('ignores a MessageSid already handled', async () => {
    const { t } = await setup();
    expect((await post(t, INBOUND, fixture('inbound-sms.form'))).statusCode).toBe(200);
    const again = await post(t, INBOUND, fixture('inbound-sms.form'));
    expect(again.statusCode).toBe(200);
    expect(listMessages(t.db, patientThread(t.db) as number)).toHaveLength(1);
  });

  it('drops a sender off the demo allowlist in fictional mode: a count, no conversation', async () => {
    const { t, cap } = await setup();
    const res = await post(t, INBOUND, fixture('inbound-sms.form'), { set: { From: STRANGER, MessageSid: 'SM0123456789abcdef0123456789ab0102' } });
    expect(res.statusCode).toBe(200);
    expect(patientThread(t.db, STRANGER)).toBeUndefined();
    expect(t.db.prepare("SELECT COUNT(*) FROM conversations WHERE channel = 'sms'").pluck().get()).toBe(0);
    expect(t.db.prepare("SELECT channel, reason, count FROM inbound_drops").all()).toEqual([{ channel: 'sms', reason: 'not_allowlisted', count: 1 }]);
    // Ids and outcomes only: not the stranger's number, not the text.
    expect(cap.text()).not.toContain('5550177');
    expect(cap.text()).not.toContain('cleaning');
  });

  it('refuses with 403 a changed parameter, a wrong URL, a missing header or another token, and records nothing', async () => {
    const { t, cap } = await setup();
    const form = fixture('inbound-sms.form');
    const signed = new URLSearchParams(form);
    const good = twilioSignature(TOKEN, `${PUBLIC_URL}${INBOUND}`, [...signed.entries()]);
    const refusals = [
      // Signed over the fixture, then one parameter changed on the way.
      await post(t, INBOUND, form, { set: { Body: 'Changed' }, signature: good }),
      await post(t, INBOUND, form, { url: `${PUBLIC_URL}/webhooks/twilio/other` }),
      await post(t, INBOUND, form, { signature: null }),
      await post(t, INBOUND, form, { token: 'beadbeadbeadbeadbeadbeadbeadbead' }),
    ];
    expect(refusals.map((r) => r.statusCode)).toEqual([403, 403, 403, 403]);
    for (const s of ['5550142', 'cleaning', 'Changed', TOKEN, good]) expect(cap.text()).not.toContain(s);
    expect(t.db.prepare("SELECT COUNT(*) FROM conversations WHERE channel = 'sms'").pluck().get()).toBe(0);
  });

  it('refuses every request while the Twilio channel has no Auth Token, and records nothing', async () => {
    const { t } = await setup({ token: false });
    const empty = await post(t, INBOUND, fixture('inbound-sms.form'), { token: '' });
    const none = await post(t, INBOUND, fixture('inbound-sms.form'), { signature: null });
    const status = await post(t, STATUS, fixture('status-undelivered.form'), { token: '' });
    expect([empty.statusCode, none.statusCode, status.statusCode]).toEqual([403, 403, 403]);
    expect(t.db.prepare("SELECT COUNT(*) FROM conversations WHERE channel = 'sms'").pluck().get()).toBe(0);
  });

  it('is 404 while the mock holds the SMS channel, with a Twilio channel added but disabled', async () => {
    const { t } = await setup({ twilio: false });
    const mock = createIntegration(t.db, { kind: 'channel', provider: 'mock_sms', role: 'sms', name: 'Mock SMS', config: { base_url: 'http://127.0.0.1:9', from_number: PRACTICE } });
    setEnabled(t.db, mock.id, true);
    addTwilio(t.db, false);
    t.deps.channels.reload();
    expect(t.deps.channels.forChannel('sms')?.integrationId).toBe(mock.id);
    expect((await post(t, INBOUND, fixture('inbound-sms.form'))).statusCode).toBe(404);
    expect(t.deps.channels.twilioSms?.()).toBeNull();
  });
});

describe("Twilio's status callback", () => {
  it('records a carrier-filtered text as failed, by its MessageSid, and logs the error code', async () => {
    const { t, cap } = await setup();
    const c = openPatientConversation(t.db, { channel: 'sms', address: PATIENT }, { kind: 'system' }).conversation;
    const sent = recordOutbound(t.db, c.id, { body: 'See you Tuesday.', author: { kind: 'system' }, delivery: 'sent', provider_message_id: 'SM0123456789abcdef0123456789ab0001' });
    const res = await post(t, STATUS, fixture('status-undelivered.form'));
    expect(res.statusCode).toBe(200);
    expect(listMessages(t.db, c.id).find((m) => m.id === sent.id)?.delivery).toBe('failed');
    expect(cap.lines().find((l) => l.outcome === 'delivery_moved')).toMatchObject({ status: 'failed', twilio_code: 30034, message_id: sent.id });
    for (const s of ['5550142', '5550100', 'See you']) expect(cap.text()).not.toContain(s);
  });

  it('moves a delivered text forward, and refuses an unsigned status', async () => {
    const { t } = await setup();
    const c = openPatientConversation(t.db, { channel: 'sms', address: PATIENT }, { kind: 'system' }).conversation;
    const sent = recordOutbound(t.db, c.id, { body: 'See you Tuesday.', author: { kind: 'system' }, delivery: 'sent', provider_message_id: 'SM0123456789abcdef0123456789ab0001' });
    expect((await post(t, STATUS, fixture('status-undelivered.form'), { signature: null })).statusCode).toBe(403);
    expect(listMessages(t.db, c.id).find((m) => m.id === sent.id)?.delivery).toBe('sent');
    expect((await post(t, STATUS, fixture('status-undelivered.form'), { set: { MessageStatus: 'delivered', ErrorCode: '' } })).statusCode).toBe(200);
    expect(listMessages(t.db, c.id).find((m) => m.id === sent.id)?.delivery).toBe('delivered');
  });
});
