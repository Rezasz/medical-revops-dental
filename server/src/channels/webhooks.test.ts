import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authCookie, buildTestApp, captureLogger, makeDeps, seedAgent, testEnv, tmpDb, TEST_SETTINGS_KEY, type TestApp } from '../../test/helpers.js';
import { buildApp } from '../app.js';
import type { ConversationRow, MessageRow } from '../contracts.js';
import { openPatientConversation, recordOutbound } from '../conversations/core.js';
import { openDb, type Db } from '../db/index.js';
import type { Logger } from '../deps.js';
import type { Env } from '../env.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook } from '../integrations/contracts/mockProvider.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { realNowMs, setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createMessagingModule, listMockMessages, listOutbox } from '../mocks/messaging/module.js';
import { inboundIdle, type InboundHandler } from './inbound.js';
import { emailThreadFor } from './thread.js';

// The handler list the webhook runs: empty in this task, so the tests put their own in it.
const testHandlers = vi.hoisted(() => [] as InboundHandler[]);
vi.mock('./inbound.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./inbound.js')>()), INBOUND_HANDLERS: testHandlers }));

const key = parseSettingsKey(TEST_SETTINGS_KEY);
// Short retry delays and polls, so the mock's deliveries arrive in milliseconds.
const fastMessaging = createMessagingModule({ retryDelaysMs: [25, 25, 25, 25], pollMs: 10 });

// The practice's invented number and address, and fictional patients.
const PRACTICE_PHONE = '+16025550100';
const PRACTICE_EMAIL = 'frontdesk@example.com';
const PATIENT_PHONE = '+16025550142';
const PATIENT_EMAIL = 'wren.halloway@example.com';
const SMS_TEXT = 'Can I move my cleaning to Friday?';

const SECRET_NAMES = ['MOCK_SMS_API_KEY', 'MOCK_SMS_WEBHOOK_SECRET', 'MOCK_EMAIL_API_KEY', 'MOCK_EMAIL_WEBHOOK_SECRET'] as const;
type SecretName = (typeof SECRET_NAMES)[number];

interface Setup {
  t: TestApp;
  m: RunningMocks | null;
  env: Env;
  secret(name: SecretName): string;
  ids: { sms: number; email: number };
  /** Points the mock's deliveries at the listening app. */
  connect(): Promise<void>;
}

const open: { apps: TestApp[]; mocks: RunningMocks[]; closers: (() => Promise<void>)[] } = { apps: [], mocks: [], closers: [] };
afterEach(async () => {
  await inboundIdle();
  testHandlers.length = 0;
  setDemoOffsetMs(0);
  // Real time back on the wall clock, after a test that moved it.
  setClockForTests(null);
  for (const m of open.mocks.splice(0)) await m.close();
  for (const t of open.apps.splice(0)) await t.cleanup();
  // Last opened, first closed: the apps before the database files under them.
  for (const close of open.closers.splice(0).reverse()) await close();
});

/** A channel integration as an admin would make one. */
function addChannel(db: Db, channel: 'sms' | 'email', base: string, apiKey: string, webhookSecret: string, enabled = true): number {
  const view = createIntegration(db, {
    kind: 'channel',
    provider: channel === 'sms' ? 'mock_sms' : 'mock_email',
    role: channel,
    name: channel === 'sms' ? 'Mock SMS' : 'Mock email',
    config: channel === 'sms' ? { base_url: base, from_number: PRACTICE_PHONE } : { base_url: base, from_address: PRACTICE_EMAIL },
  });
  setSecret(db, key, view.id, 'api_key', apiKey);
  setSecret(db, key, view.id, 'webhook_secret', webhookSecret);
  if (enabled) setEnabled(db, view.id, true);
  return view.id;
}

/**
 * The real app with both mock channels set up. With `mocks`, FD-13's messaging module runs in-process and its keys and
 * secrets are the channels'; otherwise they are made at run time.
 */
async function setup(o: { mocks?: boolean; log?: Logger; enabled?: { sms?: boolean; email?: boolean } } = {}): Promise<Setup> {
  const m = o.mocks ? await startMocks({ modules: [fastMessaging] }) : null;
  if (m) open.mocks.push(m);
  const made = Object.fromEntries(SECRET_NAMES.map((n) => [n, randomBytes(24).toString('hex')])) as Record<SecretName, string>;
  const secret = (name: SecretName): string => (m ? m.ctx.secret(name) : made[name]);
  const base = m?.url ?? 'http://127.0.0.1:9';
  // SEED_CONNECTORS=mocks puts MOCKS_URL's host:port on the egress allowlist.
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: base });
  const t = await buildTestApp({ env, ...(o.log ? { log: o.log } : {}) });
  open.apps.push(t);
  const ids = {
    sms: addChannel(t.db, 'sms', base, secret('MOCK_SMS_API_KEY'), secret('MOCK_SMS_WEBHOOK_SECRET'), o.enabled?.sms ?? true),
    email: addChannel(t.db, 'email', base, secret('MOCK_EMAIL_API_KEY'), secret('MOCK_EMAIL_WEBHOOK_SECRET'), o.enabled?.email ?? true),
  };
  t.deps.channels.reload();
  return {
    t,
    m,
    env,
    secret,
    ids,
    async connect() {
      if (!m) throw new Error('no mocks');
      if (!t.app.server.listening) await t.app.listen({ port: 0, host: '127.0.0.1' });
      m.env.MOCKS_APP_WEBHOOK_BASE = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}/webhooks`;
    },
  };
}

let seq = 0;
const eventId = (): string => `evt_test${++seq}`;
const at = (): string => new Date(realNowMs()).toISOString();

/** Real time held still, moved by the test: signatures, the event-id memory and the retry window all read it. */
function heldClock(): { advance(ms: number): void } {
  let t = realNowMs();
  setClockForTests(() => t);
  return { advance: (ms) => void (t += ms) };
}
const smsInbound = (o: Record<string, unknown> = {}) => ({
  type: 'sms.inbound',
  event_id: eventId(),
  id: `sms_in${seq}`,
  from: PATIENT_PHONE,
  to: PRACTICE_PHONE,
  body: SMS_TEXT,
  received_at: at(),
  ...o,
});
const smsStatus = (id: string, status: 'sent' | 'delivered' | 'failed') => ({
  type: 'sms.status',
  event_id: eventId(),
  id,
  status,
  error_code: status === 'failed' ? 'undeliverable' : null,
  at: at(),
});
const emailInbound = (o: Record<string, unknown> = {}) => ({
  type: 'email.inbound',
  event_id: eventId(),
  id: `eml_in${seq}`,
  message_id: `<in${seq}.thread@example.com>`,
  in_reply_to: null,
  from: PATIENT_EMAIL,
  to: PRACTICE_EMAIL,
  subject: 'Cleaning question',
  text: 'Is Friday open?',
  received_at: at(),
  ...o,
});

function signedHeaders(secret: string, raw: string, ts = realNowMs()): Record<string, string> {
  return { [MOCK_TIMESTAMP_HEADER]: String(ts), [MOCK_SIGNATURE_HEADER]: signMockWebhook(secret, ts, raw) };
}

function post(app: FastifyInstance, channel: 'sms' | 'email', raw: string, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'POST', url: `/webhooks/${channel}/mock`, headers: { 'content-type': 'application/json', ...headers }, payload: raw });
}

/** Posts the event as JSON, signed with the channel's secret now. */
function postSigned(s: Setup, channel: 'sms' | 'email', event: unknown, app = s.t.app): Promise<LightMyRequestResponse> {
  const raw = JSON.stringify(event);
  return post(app, channel, raw, signedHeaders(s.secret(channel === 'sms' ? 'MOCK_SMS_WEBHOOK_SECRET' : 'MOCK_EMAIL_WEBHOOK_SECRET'), raw));
}

function simulate(m: RunningMocks, channel: 'sms' | 'email', body: unknown): Promise<Response> {
  return fetch(`${m.url}/admin/messaging/${channel}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${m.adminToken}` },
    body: JSON.stringify(body),
  });
}

const counts = (db: Db) => ({
  conversations: db.prepare('SELECT COUNT(*) FROM conversations').pluck().get() as number,
  messages: db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get() as number,
  events: db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get() as number,
});
const thread = (db: Db, channel: string, address: string) =>
  db.prepare("SELECT * FROM conversations WHERE kind = 'patient' AND channel = ? AND address = ?").get(channel, address) as ConversationRow | undefined;
const messagesOf = (db: Db, conversationId: number) =>
  db.prepare('SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY id').all(conversationId) as MessageRow[];
const messageRow = (db: Db, id: number) => db.prepare('SELECT * FROM conversation_messages WHERE id = ?').get(id) as MessageRow;
const waitFor = (fn: () => void): Promise<void> => vi.waitFor(fn, { timeout: 5000, interval: 10 });

/** An outbound message as the send gate will record it before the provider confirms. */
function outbound(db: Db, channel: 'sms' | 'email', address: string, providerId: string): MessageRow {
  const conversation = openPatientConversation(db, { channel, address }, { kind: 'system' }).conversation;
  return recordOutbound(db, conversation.id, { body: 'See you Friday.', author: { kind: 'system' }, delivery: 'pending', provider_message_id: providerId });
}

describe('signed inbound webhooks', () => {
  it('an inbound SMS from the mock opens a conversation and runs the handlers once', async () => {
    const s = await setup({ mocks: true });
    await s.connect();
    const seen: string[] = [];
    testHandlers.push({ name: 'test_handler', run: async (_deps, inbound, result) => void seen.push(`${inbound.provider_message_id}:${result.message?.id}`) });

    const res = await simulate(s.m!, 'sms', { from: PATIENT_PHONE, to: PRACTICE_PHONE, body: SMS_TEXT });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    await waitFor(() => expect(listOutbox(s.m!.ctx, 'sms')[0]?.state).toBe('delivered'));
    await inboundIdle();

    const conversation = thread(s.t.db, 'sms', PATIENT_PHONE);
    expect(conversation).toBeDefined();
    const messages = messagesOf(s.t.db, conversation!.id);
    expect(messages).toEqual([expect.objectContaining({ direction: 'in', body: SMS_TEXT, provider_message_id: id, subject: null, media: '[]' })]);
    expect(seen).toEqual([`${id}:${messages[0]!.id}`]);
  });

  it('an inbound email keeps its subject, lower-cased address and Message-ID', async () => {
    const s = await setup({ mocks: true });
    await s.connect();
    const res = await simulate(s.m!, 'email', { from: 'Wren.Halloway@Example.com', to: PRACTICE_EMAIL, subject: 'Cleaning question', text: 'Is Friday open?' });
    expect(res.status).toBe(200);
    const { message_id } = (await res.json()) as { id: string; message_id: string };
    await waitFor(() => expect(thread(s.t.db, 'email', PATIENT_EMAIL)).toBeDefined());
    const messages = messagesOf(s.t.db, thread(s.t.db, 'email', PATIENT_EMAIL)!.id);
    expect(messages).toEqual([expect.objectContaining({ direction: 'in', subject: 'Cleaning question', body: 'Is Friday open?', provider_message_id: message_id })]);
  });

  it('a sent SMS moves to delivered, an undeliverable one to failed', async () => {
    const s = await setup({ mocks: true });
    const sms = s.t.deps.channels.forChannel('sms');
    const email = s.t.deps.channels.forChannel('email');
    expect(sms && email).toBeTruthy();
    // The mock holds its status events until the app is connected, so each message is recorded before its events.
    const sent = await sms!.send(PATIENT_PHONE, { body: 'See you Friday.' });
    const ok = outbound(s.t.db, 'sms', PATIENT_PHONE, sent.provider_message_id);
    const refused = await sms!.send('+16025550199', { body: 'See you Friday.' });
    const failed = outbound(s.t.db, 'sms', '+16025550199', refused.provider_message_id);
    const mailed = await email!.send(PATIENT_EMAIL, { body: 'See you Friday.', subject: 'Your visit' });
    const mailOk = outbound(s.t.db, 'email', PATIENT_EMAIL, mailed.provider_message_id);
    const bounced = await email!.send('pat.quill@bounce.example.com', { body: 'See you Friday.', subject: 'Your visit' });
    const mailBounced = outbound(s.t.db, 'email', 'pat.quill@bounce.example.com', bounced.provider_message_id);
    await s.connect();

    await waitFor(() => expect(listOutbox(s.m!.ctx).every((e) => e.state === 'delivered')).toBe(true));
    expect(messageRow(s.t.db, ok.id).delivery).toBe('delivered');
    expect(messageRow(s.t.db, failed.id).delivery).toBe('failed');
    expect(messageRow(s.t.db, mailOk.id).delivery).toBe('delivered');
    expect(messageRow(s.t.db, mailBounced.id).delivery).toBe('failed');
  });

  it('delivery never moves backwards', async () => {
    const s = await setup();
    const msg = outbound(s.t.db, 'sms', PATIENT_PHONE, 'sms_out1');
    expect((await postSigned(s, 'sms', smsStatus('sms_out1', 'delivered'))).json()).toEqual({ ok: true });
    expect(messageRow(s.t.db, msg.id).delivery).toBe('delivered');
    const before = messageRow(s.t.db, msg.id);
    // A late "sent" after "delivered" is answered and changes nothing.
    const late = await postSigned(s, 'sms', smsStatus('sms_out1', 'sent'));
    expect(late.statusCode).toBe(200);
    expect(messageRow(s.t.db, msg.id)).toEqual(before);
    // A status about a message the app never sent: retried for 30 s from its first sighting, then answered unknown.
    const clock = heldClock();
    const nobody = smsStatus('sms_nobody', 'delivered');
    expect((await postSigned(s, 'sms', nobody)).statusCode).toBe(409);
    clock.advance(30_000);
    expect((await postSigned(s, 'sms', nobody)).json()).toEqual({ ok: true, unknown: true });
  });

  it('an early status is answered 409, then applied when the same event comes again after the id is stored', async () => {
    const s = await setup();
    const before = counts(s.t.db);
    // The provider's status arrives before the send gate has stored the provider id.
    const early = smsStatus('sms_early1', 'delivered');
    const res = await postSigned(s, 'sms', early);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'unknown_message' });
    expect(counts(s.t.db)).toEqual(before);
    // The email path too.
    const mail = { type: 'email.status', event_id: eventId(), id: 'eml_early1', status: 'delivered', at: at() };
    expect((await postSigned(s, 'email', mail)).statusCode).toBe(409);

    // The id is stored; the provider's retry of the same event (not seen, so not a duplicate) is applied.
    const msg = outbound(s.t.db, 'sms', PATIENT_PHONE, 'sms_early1');
    expect((await postSigned(s, 'sms', early)).json()).toEqual({ ok: true });
    expect(messageRow(s.t.db, msg.id).delivery).toBe('delivered');
    expect((await postSigned(s, 'sms', early)).json()).toEqual({ ok: true, duplicate: true });
  });

  it('an unknown status is answered 409 for 30 s from its first sighting, then 200 unknown', async () => {
    const s = await setup();
    const before = counts(s.t.db);
    const clock = heldClock();
    const status = smsStatus('sms_never1', 'failed');
    // The first sighting starts the window, and the provider's retries inside it are answered 409 too.
    for (const step of [0, 1_000, 5_000, 23_999]) {
      clock.advance(step);
      const res = await postSigned(s, 'sms', status);
      expect(res.statusCode, `after ${step} ms`).toBe(409);
      expect(res.json()).toEqual({ error: 'unknown_message' });
    }
    // 30 s after the first sighting: the provider stops retrying, and the event is seen.
    clock.advance(1);
    expect((await postSigned(s, 'sms', status)).json()).toEqual({ ok: true, unknown: true });
    expect((await postSigned(s, 'sms', status)).json()).toEqual({ ok: true, duplicate: true });
    expect(counts(s.t.db)).toEqual(before);
  });

  it('a flood past the 10,000 cap evicts the oldest, so its window restarts', async () => {
    const s = await setup();
    const clock = heldClock();
    // Each from its own address, as a flood would come: the per-address rate limit is not what is under test.
    const from = (event: unknown, remoteAddress: string) => {
      const raw = JSON.stringify(event);
      return s.t.app.inject({
        method: 'POST',
        url: '/webhooks/sms/mock',
        headers: { 'content-type': 'application/json', ...signedHeaders(s.secret('MOCK_SMS_WEBHOOK_SECRET'), raw) },
        payload: raw,
        remoteAddress,
      });
    };
    const oldest = smsStatus('sms_flood_oldest', 'delivered');
    expect((await from(oldest, '10.9.0.1')).statusCode).toBe(409);
    let last: ReturnType<typeof smsStatus> | undefined;
    for (let k = 0; k < 10_000; k++) {
      last = smsStatus(`sms_flood${k}`, 'delivered');
      expect((await from(last, `10.${(k >> 16) & 255}.${(k >> 8) & 255}.${k & 255}`)).statusCode).toBe(409);
    }
    // 30 s on: kept, the oldest would be past its window (200 unknown); evicted, it is a first sighting again.
    clock.advance(30_000);
    expect((await from(oldest, '10.9.0.2')).statusCode).toBe(409);
    // The newest is still remembered, so its window has run out.
    expect((await from(last!, '10.9.0.3')).json()).toEqual({ ok: true, unknown: true });
  }, 120_000);

  it('a status resent 91 s after its first sighting is answered 409 again', async () => {
    const s = await setup();
    const clock = heldClock();
    const status = smsStatus('sms_aged1', 'delivered');
    expect((await postSigned(s, 'sms', status)).statusCode).toBe(409);
    // A sighting is kept for the window plus a minute; past that the same status starts a new window.
    clock.advance(91_000);
    const again = await postSigned(s, 'sms', status);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'unknown_message' });
    // That new window runs its 30 s, then the status is answered as unknown.
    clock.advance(30_000);
    expect((await postSigned(s, 'sms', status)).json()).toEqual({ ok: true, unknown: true });
  });

  it('an `at` 3 days ahead, as under a demo offset, is still answered 409 at its first sighting', async () => {
    const s = await setup();
    const days = 3 * 86_400_000;
    // The mock stamps `at` in practice time; the window never reads it, whichever way the demo moved.
    for (const shift of [days, -days]) {
      const res = await postSigned(s, 'sms', { ...smsStatus('sms_shifted1', 'delivered'), at: new Date(realNowMs() + shift).toISOString() });
      expect(res.statusCode, `at shifted ${shift} ms`).toBe(409);
      expect(res.json()).toEqual({ error: 'unknown_message' });
    }
  });

  it('the signature is checked on the raw bytes', async () => {
    const s = await setup();
    const secret = s.secret('MOCK_SMS_WEBHOOK_SECRET');
    // Extra spaces and the keys in another order: what was signed is these bytes, not a canonical form.
    const raw = `{ "body" : "${SMS_TEXT}",  "to":"${PRACTICE_PHONE}", "type": "sms.inbound", "id": "sms_raw1", "event_id": "evt_raw1",
      "from": "${PATIENT_PHONE}", "received_at": "${at()}" }`;
    const res = await post(s.t.app, 'sms', raw, signedHeaders(secret, raw));
    expect(res.statusCode, res.body).toBe(200);
    expect(counts(s.t.db).messages).toBe(1);

    // The same JSON re-serialised, sent under the signature of the bytes as written: refused.
    const other = raw.replace('evt_raw1', 'evt_raw2').replace('sms_raw1', 'sms_raw2');
    const res2 = await post(s.t.app, 'sms', JSON.stringify(JSON.parse(other)), signedHeaders(secret, other));
    expect(res2.statusCode).toBe(401);
    expect(counts(s.t.db).messages).toBe(1);
  });

  it('a missing, wrong or stale signature, or a changed body, is 401 and writes nothing', async () => {
    const s = await setup();
    const secret = s.secret('MOCK_SMS_WEBHOOK_SECRET');
    const raw = JSON.stringify(smsInbound());
    const now = realNowMs();
    const good = signedHeaders(secret, raw, now);
    const before = counts(s.t.db);
    const cases: [string, string, Record<string, string>][] = [
      ['no headers', raw, {}],
      ['no timestamp', raw, { [MOCK_SIGNATURE_HEADER]: good[MOCK_SIGNATURE_HEADER]! }],
      ['no signature', raw, { [MOCK_TIMESTAMP_HEADER]: good[MOCK_TIMESTAMP_HEADER]! }],
      ['another secret', raw, signedHeaders(randomBytes(24).toString('hex'), raw, now)],
      ["the email channel's secret", raw, signedHeaders(s.secret('MOCK_EMAIL_WEBHOOK_SECRET'), raw, now)],
      ['stale', raw, signedHeaders(secret, raw, now - 301_000)],
      ['from the future', raw, signedHeaders(secret, raw, now + 301_000)],
      ['a changed body', raw.replace('Friday', 'Monday'), good],
      ['a zero-padded timestamp', raw, { ...good, [MOCK_TIMESTAMP_HEADER]: `0${now}` }],
    ];
    for (const [name, body, headers] of cases) {
      const res = await post(s.t.app, 'sms', body, headers);
      expect(res.statusCode, name).toBe(401);
      // One body for every reason: the reason is only in the log.
      expect(res.json(), name).toEqual({ error: 'invalid_signature' });
    }
    expect(counts(s.t.db)).toEqual(before);
    // The same message, correctly signed, is accepted.
    expect((await post(s.t.app, 'sms', raw, good)).statusCode).toBe(200);
  });

  it('signatures and replays run on real time', async () => {
    const s = await setup({ mocks: true });
    await s.connect();
    // FD-13's clock endpoint: the demo moves a day ahead; signatures and the replay window stay on real time.
    const clock = await fetch(`${s.m!.url}/admin/clock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${s.m!.adminToken}` },
      body: JSON.stringify({ offset_ms: 86_400_000 }),
    });
    expect(clock.status).toBe(200);
    expect((await simulate(s.m!, 'sms', { from: PATIENT_PHONE, to: PRACTICE_PHONE, body: SMS_TEXT })).status).toBe(200);
    await waitFor(() => expect(listOutbox(s.m!.ctx, 'sms')[0]?.state).toBe('delivered'));
    expect(listOutbox(s.m!.ctx, 'sms')[0]?.last_status).toBe(200);
    expect(counts(s.t.db).messages).toBe(1);

    // The mock's own event again, as a replay: answered, nothing written.
    const event = listOutbox(s.m!.ctx, 'sms')[0]!.event;
    const replay = await postSigned(s, 'sms', event);
    expect(replay.json()).toEqual({ ok: true, duplicate: true });
    expect(counts(s.t.db).messages).toBe(1);
  });

  it('a replay inside the window writes nothing', async () => {
    const s = await setup();
    const inbound = smsInbound();
    expect((await postSigned(s, 'sms', inbound)).json()).toEqual({ ok: true });
    const msg = outbound(s.t.db, 'sms', '+14805550143', 'sms_out2');
    const status = smsStatus('sms_out2', 'delivered');
    expect((await postSigned(s, 'sms', status)).json()).toEqual({ ok: true });
    const before = counts(s.t.db);
    const row = messageRow(s.t.db, msg.id);

    // Each posted again, freshly signed: the event id has been seen.
    expect((await postSigned(s, 'sms', inbound)).json()).toEqual({ ok: true, duplicate: true });
    expect((await postSigned(s, 'sms', status)).json()).toEqual({ ok: true, duplicate: true });
    expect(counts(s.t.db)).toEqual(before);
    expect(messagesOf(s.t.db, thread(s.t.db, 'sms', PATIENT_PHONE)!.id)).toHaveLength(1);
    expect(messageRow(s.t.db, msg.id)).toEqual(row);
  });

  it('an event is marked seen only once it is handled: its retry after a 500 is recorded', async () => {
    const s = await setup();
    // The first attempt fails on the way: the database refuses the message.
    s.t.db.exec("CREATE TRIGGER test_refuse_message BEFORE INSERT ON conversation_messages BEGIN SELECT RAISE(ABORT, 'refused by the test'); END");
    const inbound = smsInbound();
    const first = await postSigned(s, 'sms', inbound);
    expect(first.statusCode).toBe(500);
    expect(first.json()).toEqual({ error: 'internal' });
    expect(counts(s.t.db).messages).toBe(0);

    // The provider retries the same event once the fault is gone: it is recorded, not answered as a duplicate.
    s.t.db.exec('DROP TRIGGER test_refuse_message');
    const retry = await postSigned(s, 'sms', inbound);
    expect(retry.json()).toEqual({ ok: true });
    expect(messagesOf(s.t.db, thread(s.t.db, 'sms', PATIENT_PHONE)!.id)).toEqual([expect.objectContaining({ direction: 'in', body: SMS_TEXT, provider_message_id: inbound.id })]);
    // And now it has been handled, a third copy is the duplicate.
    expect((await postSigned(s, 'sms', inbound)).json()).toEqual({ ok: true, duplicate: true });
  });

  it('a replay after a restart writes nothing', async () => {
    const tmp = tmpDb();
    open.closers.push(async () => tmp.cleanup());
    const secrets = Object.fromEntries(SECRET_NAMES.map((n) => [n, randomBytes(24).toString('hex')])) as Record<SecretName, string>;
    const env = testEnv();
    addChannel(tmp.db, 'sms', 'http://127.0.0.1:9', secrets.MOCK_SMS_API_KEY, secrets.MOCK_SMS_WEBHOOK_SECRET);
    const first = await buildApp(makeDeps({ env }, tmp).deps);
    open.closers.push(() => first.close());
    const s = { secret: (n: SecretName) => secrets[n] } as Setup;
    const inbound = smsInbound();
    expect((await postSigned(s, 'sms', inbound, first)).json()).toEqual({ ok: true });
    await first.close();

    // A second app on the same database file: its replay cache is empty, and the database still knows the message.
    const db2 = openDb(tmp.file);
    open.closers.push(async () => void db2.close());
    const second = await buildApp(makeDeps({ env }, { ...tmp, db: db2, cleanup: () => db2.close() }).deps);
    open.closers.push(() => second.close());
    const before = counts(db2);
    const replay = await postSigned(s, 'sms', inbound, second);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ ok: true, duplicate: true });
    expect(counts(db2)).toEqual(before);
    expect(before.messages).toBe(1);
  });

  it('a body that is not a mock event is 400 with field paths and no values', async () => {
    const s = await setup();
    const event = smsInbound({ from: 'call-me-602-555-0177-SENTINEL', body: 42 });
    delete (event as Record<string, unknown>).received_at;
    const res = await postSigned(s, 'sms', event);
    expect(res.statusCode).toBe(400);
    for (const field of ['from', 'body', 'received_at']) expect(res.body).toContain(field);
    expect(res.body).not.toContain('SENTINEL');
    expect(res.body).not.toContain('555');
    // Signed bytes that are not JSON at all.
    const raw = '{"type": "sms.inbound", SENTINEL';
    const notJson = await post(s.t.app, 'sms', raw, signedHeaders(s.secret('MOCK_SMS_WEBHOOK_SECRET'), raw));
    expect(notJson.statusCode).toBe(400);
    expect(notJson.body).not.toContain('SENTINEL');
    expect(counts(s.t.db).messages).toBe(0);
  });

  it('an email event on the SMS path is 400', async () => {
    const s = await setup();
    // Signed with the SMS secret, so only the event's channel is wrong.
    const raw = JSON.stringify(emailInbound());
    const res = await post(s.t.app, 'sms', raw, signedHeaders(s.secret('MOCK_SMS_WEBHOOK_SECRET'), raw));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'wrong_channel' });
    expect(counts(s.t.db).messages).toBe(0);
  });

  it('with no enabled SMS channel the route is 404 and reads no secret', async () => {
    const s = await setup({ enabled: { sms: false } });
    const read = vi.spyOn(s.t.deps.channels, 'webhookSecret');
    const res = await postSigned(s, 'sms', smsInbound());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_configured' });
    expect(read).not.toHaveBeenCalled();
    expect(counts(s.t.db).messages).toBe(0);
    // The email channel is still set up and answers.
    expect((await postSigned(s, 'email', emailInbound())).statusCode).toBe(200);
  });

  it('an address that does not normalise, or a message to another number, is dropped with 200', async () => {
    const s = await setup();
    // E.164-shaped, but no real number.
    expect((await postSigned(s, 'sms', smsInbound({ from: '+1234567' }))).json()).toEqual({ ok: true, dropped: 'invalid_address' });
    expect((await postSigned(s, 'sms', smsInbound({ to: '+16025550111' }))).json()).toEqual({ ok: true, dropped: 'unknown_recipient' });
    expect((await postSigned(s, 'email', emailInbound({ to: 'billing@example.com' }))).json()).toEqual({ ok: true, dropped: 'unknown_recipient' });
    expect(counts(s.t.db)).toEqual({ conversations: 0, messages: 0, events: 0 });
    // The practice's address in another case is still the practice's.
    expect((await postSigned(s, 'email', emailInbound({ to: 'FrontDesk@Example.com' }))).json()).toEqual({ ok: true });
  });

  it("an SMS from the practice's own number is dropped as own_address, and no handler runs", async () => {
    const s = await setup();
    const ran: string[] = [];
    testHandlers.push({ name: 'test_handler', run: async (_d, inbound) => void ran.push(inbound.provider_message_id) });
    expect((await postSigned(s, 'sms', smsInbound({ from: PRACTICE_PHONE }))).json()).toEqual({ ok: true, dropped: 'own_address' });
    await inboundIdle();
    expect(ran).toEqual([]);
    expect(counts(s.t.db)).toEqual({ conversations: 0, messages: 0, events: 0 });
  });

  it("an email from the practice's own address, in any case, is dropped as own_address, and no handler runs", async () => {
    const s = await setup();
    const ran: string[] = [];
    testHandlers.push({ name: 'test_handler', run: async (_d, inbound) => void ran.push(inbound.provider_message_id) });
    for (const from of [PRACTICE_EMAIL, 'FrontDesk@Example.COM']) {
      expect((await postSigned(s, 'email', emailInbound({ from }))).json(), from).toEqual({ ok: true, dropped: 'own_address' });
    }
    await inboundIdle();
    expect(ran).toEqual([]);
    expect(counts(s.t.db)).toEqual({ conversations: 0, messages: 0, events: 0 });
  });

  it('over 256 KB is 413 and a non-JSON body 415', async () => {
    const s = await setup();
    const big = JSON.stringify(smsInbound({ body: 'x'.repeat(256 * 1024) }));
    const tooBig = await post(s.t.app, 'sms', big, signedHeaders(s.secret('MOCK_SMS_WEBHOOK_SECRET'), big));
    expect(tooBig.statusCode).toBe(413);
    const raw = JSON.stringify(smsInbound());
    const plain = await s.t.app.inject({
      method: 'POST',
      url: '/webhooks/sms/mock',
      headers: { 'content-type': 'text/plain', ...signedHeaders(s.secret('MOCK_SMS_WEBHOOK_SECRET'), raw) },
      payload: raw,
    });
    expect(plain.statusCode).toBe(415);
    expect(counts(s.t.db).messages).toBe(0);
  });

  it('the routes are rate-limited', async () => {
    const s = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 601; i++) statuses.push((await post(s.t.app, 'sms', '{}')).statusCode);
    expect(statuses.slice(0, 600).every((code) => code === 401)).toBe(true);
    expect(statuses[600]).toBe(429);
  });

  it('a signed webhook needs no session or Origin, and a must-change session changes nothing', async () => {
    const s = await setup();
    // No cookie and no Origin header: the signature is the webhook's only authentication.
    expect((await postSigned(s, 'sms', smsInbound())).json()).toEqual({ ok: true });

    // A member who must change their password, on a request from another site: neither applies to a webhook.
    const member = seedAgent(s.t.db, { email: 'tamsin.orr@example.com', whatsapp: '+16025550172' });
    s.t.db.prepare('UPDATE agents SET password_must_change = 1 WHERE id = ?').run(member.id);
    const cookie = authCookie(s.t.app, s.t.db, { role: 'agent', agent_id: member.id });
    const event = smsInbound({ from: '+14805550144' });
    const raw = JSON.stringify(event);
    const res = await post(s.t.app, 'sms', raw, { ...signedHeaders(s.secret('MOCK_SMS_WEBHOOK_SECRET'), raw), cookie, origin: 'https://other.example.com' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(thread(s.t.db, 'sms', '+14805550144')).toBeDefined();
  });

  it('logs carry ids only', async () => {
    const captured = captureLogger();
    captured.log.level = 'debug';
    const s = await setup({ mocks: true, log: captured.log });
    await s.connect();
    const signatures: string[] = [];
    const postAndKeep = async (channel: 'sms' | 'email', event: unknown) => {
      const raw = JSON.stringify(event);
      const headers = signedHeaders(s.secret(channel === 'sms' ? 'MOCK_SMS_WEBHOOK_SECRET' : 'MOCK_EMAIL_WEBHOOK_SECRET'), raw);
      signatures.push(headers[MOCK_SIGNATURE_HEADER]!);
      return post(s.t.app, channel, raw, headers);
    };

    // Inbound by the mock, a send with its statuses, a replay, a drop, a bad signature and a bad body.
    await simulate(s.m!, 'sms', { from: PATIENT_PHONE, to: PRACTICE_PHONE, body: SMS_TEXT });
    await simulate(s.m!, 'email', { from: PATIENT_EMAIL, to: PRACTICE_EMAIL, subject: 'Cleaning question', text: 'Is Friday open?' });
    const sms = s.t.deps.channels.forChannel('sms');
    expect(sms).not.toBeNull();
    const sent = await sms!.send('+14805550143', { body: 'Your crown is ready.' });
    outbound(s.t.db, 'sms', '+14805550143', sent.provider_message_id);
    await waitFor(() => expect(listOutbox(s.m!.ctx).length).toBe(4));
    await waitFor(() => expect(listOutbox(s.m!.ctx).every((e) => e.state === 'delivered')).toBe(true));
    await postAndKeep('sms', listOutbox(s.m!.ctx, 'sms')[0]!.event);
    await postAndKeep('sms', smsInbound({ to: '+16025550111', body: 'Wrong number, sorry.' }));
    await post(s.t.app, 'email', JSON.stringify(emailInbound({ subject: 'Forged subject' })), { [MOCK_TIMESTAMP_HEADER]: String(realNowMs()), [MOCK_SIGNATURE_HEADER]: 'ab'.repeat(32) });
    await postAndKeep('email', emailInbound({ from: 'not-an-address-quill@', subject: 'Malformed subject' }));
    await inboundIdle();

    const lines = captured.lines();
    // The webhook says what happened by ids and outcomes.
    expect(lines.filter((l) => typeof l.event_id === 'string' && typeof l.outcome === 'string').length).toBeGreaterThanOrEqual(6);
    expect(lines.some((l) => l.outcome === 'invalid_signature' && l.reason === 'bad_signature')).toBe(true);
    const text = captured.text();
    const never = [
      SMS_TEXT,
      'Is Friday open?',
      'Your crown is ready.',
      'Wrong number',
      'Cleaning question',
      'Forged subject',
      'Malformed subject',
      '5550142',
      '5550143',
      '5550100',
      '5550111',
      PATIENT_EMAIL,
      PRACTICE_EMAIL,
      'quill',
      ...signatures,
      'ab'.repeat(32),
      ...SECRET_NAMES.map((n) => s.secret(n)),
    ];
    for (const value of never) expect(text, value).not.toContain(value);
  });

  it('a reply to an inbound email whose subject and Message-ID carry CR/LF reaches the provider without them', async () => {
    const s = await setup({ mocks: true });
    // The thread's first message is well formed; the second tries to add a header to the reply.
    expect((await postSigned(s, 'email', emailInbound({ message_id: '<w1.thread@example.com>' }))).json()).toEqual({ ok: true });
    const injected = emailInbound({ subject: 'Hi\r\nBcc: leak@example.com', message_id: '<a1@example.com>\r\nBcc: leak@example.com' });
    expect((await postSigned(s, 'email', injected)).json()).toEqual({ ok: true });
    const conversation = thread(s.t.db, 'email', PATIENT_EMAIL)!;

    const reply = emailThreadFor(s.t.db, conversation.id);
    const email = s.t.deps.channels.forChannel('email');
    expect(email).not.toBeNull();
    const sent = await email!.send(PATIENT_EMAIL, { body: 'Friday at 9 is open.', subject: reply.subject }, { in_reply_to: reply.in_reply_to, references: reply.references });
    const seen = listMockMessages(s.m!.ctx, { channel: 'email' }).find((x) => x.id === sent.provider_message_id);
    expect(seen).toBeDefined();
    expect(seen!.subject).not.toMatch(/[\r\n]/);
    expect(seen!.in_reply_to ?? '').not.toMatch(/[\r\n]/);
    // The words stay in the subject; the injected Message-ID is left out, the good one still threads the reply.
    expect(seen!.subject).toBe('Re: Hi Bcc: leak@example.com');
    expect(reply).toMatchObject({ in_reply_to: null, references: ['<w1.thread@example.com>'] });
  });
});
