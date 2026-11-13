import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EmailSendResponse,
  MOCK_SIGNATURE_HEADER,
  MOCK_TIMESTAMP_HEADER,
  MockWebhookEvent,
  SmsSendResponse,
  verifyMockWebhook,
} from '../../integrations/contracts/mockProvider.js';
import { setClockForTests } from '../../lib/clock.js';
import { createAdsModule, storeAdLead } from '../ads/module.js';
import type { MockContext, MockModule } from '../app.js';
import { startMocks, type RunningMocks } from '../harness.js';
import {
  MESSAGING_RETRY_DELAYS_MS,
  createMessagingModule,
  listMockMessages,
  messagingModule,
  simulateInboundEmail,
  simulateInboundSms,
} from './module.js';
import { listAdsOutbox } from './outbox.js';

// A small node:http server stands in for the app: it records every delivery and answers with a scripted status.
interface Hit {
  path: string;
  headers: IncomingHttpHeaders;
  raw: string;
  status: number;
}

interface Receiver {
  base: string;
  hits: Hit[];
  close(): Promise<void>;
}

async function startReceiver(answer: (hit: Omit<Hit, 'status'>, index: number) => number = () => 200): Promise<Receiver> {
  const hits: Hit[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const partial = { path: req.url ?? '', headers: req.headers, raw: Buffer.concat(chunks).toString('utf8') };
      const status = answer(partial, hits.length);
      hits.push({ ...partial, status });
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}/webhooks`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const accepted = (r: Receiver): Hit[] => r.hits.filter((h) => h.status >= 200 && h.status < 300);
const eventOf = (h: Hit): MockWebhookEvent => MockWebhookEvent.parse(JSON.parse(h.raw));
const header = (h: Hit, name: string): string | undefined => {
  const v = h.headers[name];
  return Array.isArray(v) ? v[0] : v;
};
const waitUntil = (fn: () => void): Promise<void> => vi.waitFor(fn, { timeout: 5000, interval: 10 });

const SMS_FROM = '+16025550142';
const SMS_TO = '+14805550177';
const EMAIL_FROM = 'front.desk@example.com';
const EMAIL_TO = 'patient.one@example.com';

// Short delays so a retry test does not wait seconds; the real schedule is pinned in its own test.
const fast = createMessagingModule({ retryDelaysMs: [25, 25, 25, 25], pollMs: 10 });

let probeCtx: MockContext | undefined;
const probe: MockModule = {
  name: 'probe',
  register(_app, ctx) {
    probeCtx = ctx;
  },
};

const open: { mocks: RunningMocks[]; receivers: Receiver[] } = { mocks: [], receivers: [] };
afterEach(async () => {
  for (const m of open.mocks.splice(0)) await m.close();
  for (const r of open.receivers.splice(0)) await r.close();
  probeCtx = undefined;
  vi.restoreAllMocks();
  setClockForTests(null);
});

async function setup(
  opts: { module?: MockModule; answer?: Parameters<typeof startReceiver>[0]; env?: Record<string, string> } = {},
): Promise<{ m: RunningMocks; app: Receiver }> {
  const app = await startReceiver(opts.answer);
  open.receivers.push(app);
  const m = await startMocks({ modules: [opts.module ?? fast, probe], env: { MOCKS_APP_WEBHOOK_BASE: app.base, ...opts.env } });
  open.mocks.push(m);
  return { m, app };
}

function send(m: RunningMocks, channel: 'sms' | 'email', body: unknown, key?: string): Promise<Response> {
  const secret = channel === 'sms' ? 'MOCK_SMS_API_KEY' : 'MOCK_EMAIL_API_KEY';
  return fetch(`${m.url}/${channel}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key ?? m.ctx.secret(secret)}` },
    body: JSON.stringify(body),
  });
}

function simulate(m: RunningMocks, channel: 'sms' | 'email', body: unknown, token?: string): Promise<Response> {
  return fetch(`${m.url}/admin/messaging/${channel}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token ?? m.adminToken}` },
    body: JSON.stringify(body),
  });
}

describe('mock SMS and email providers', () => {
  it('the default retry schedule is 1 s, 5 s, 30 s and 2 min', () => {
    expect(MESSAGING_RETRY_DELAYS_MS).toEqual([1000, 5000, 30_000, 120_000]);
  });

  it('declares the four secrets', async () => {
    expect(messagingModule.name).toBe('messaging');
    expect(messagingModule.secrets).toEqual(['MOCK_SMS_API_KEY', 'MOCK_SMS_WEBHOOK_SECRET', 'MOCK_EMAIL_API_KEY', 'MOCK_EMAIL_WEBHOOK_SECRET']);
  });

  it('sending needs the API key', async () => {
    const { m, app } = await setup();
    const sms = { from: SMS_FROM, to: SMS_TO, body: 'Your visit is tomorrow.' };
    const email = { from: EMAIL_FROM, to: EMAIL_TO, subject: 'Your visit', text: 'See you tomorrow.' };

    const refused: Record<string, string>[] = [{}, { authorization: 'Bearer wrong-key-wrong-key-wrong-key-wrong-key' }, { authorization: `Bearer ${m.adminToken}` }];
    for (const headers of refused) {
      const res = await fetch(`${m.url}/sms/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(sms) });
      expect(res.status).toBe(401);
    }
    // One channel's key does not open the other channel.
    expect((await send(m, 'sms', sms, m.ctx.secret('MOCK_EMAIL_API_KEY'))).status).toBe(401);
    expect((await send(m, 'email', email, m.ctx.secret('MOCK_SMS_API_KEY'))).status).toBe(401);
    // Nothing was stored or delivered for any refused call.
    expect(listMockMessages(m.ctx, { channel: 'sms' })).toEqual([]);
    expect(listMockMessages(m.ctx, { channel: 'email' })).toEqual([]);

    const ok = await send(m, 'sms', sms);
    expect(ok.status).toBe(202);
    expect(SmsSendResponse.parse(await ok.json()).status).toBe('queued');
    expect((await send(m, 'email', email)).status).toBe(202);
    await waitUntil(() => expect(accepted(app).length).toBe(4));
  });

  it('a sent SMS is stored and its sent and delivered statuses arrive signed, in order', async () => {
    const { m, app } = await setup();
    const res = await send(m, 'sms', { from: SMS_FROM, to: SMS_TO, body: 'Your cleaning is Tuesday at 9.', client_ref: 'ref-1' });
    expect(res.status).toBe(202);
    const { id } = SmsSendResponse.parse(await res.json());

    const stored = listMockMessages(m.ctx, { channel: 'sms' });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id, channel: 'sms', direction: 'outbound', from: SMS_FROM, to: SMS_TO, body: 'Your cleaning is Tuesday at 9.' });

    await waitUntil(() => expect(accepted(app)).toHaveLength(2));
    const hits = accepted(app);
    const events = hits.map(eventOf);
    expect(events.map((e) => (e.type === 'sms.status' ? e.status : e.type))).toEqual(['sent', 'delivered']);
    for (const e of events) expect(e).toMatchObject({ type: 'sms.status', id, error_code: null });
    expect(new Set(events.map((e) => e.event_id)).size).toBe(2);

    const secret = m.ctx.secret('MOCK_SMS_WEBHOOK_SECRET');
    for (const hit of hits) {
      expect(hit.path).toBe('/webhooks/sms/mock');
      const check = verifyMockWebhook(
        secret,
        { signature: header(hit, MOCK_SIGNATURE_HEADER), timestamp: header(hit, MOCK_TIMESTAMP_HEADER) },
        hit.raw,
        Date.now(),
      );
      expect(check).toEqual({ ok: true });
      // The email channel's secret does not sign SMS webhooks.
      expect(
        verifyMockWebhook(
          m.ctx.secret('MOCK_EMAIL_WEBHOOK_SECRET'),
          { signature: header(hit, MOCK_SIGNATURE_HEADER), timestamp: header(hit, MOCK_TIMESTAMP_HEADER) },
          hit.raw,
          Date.now(),
        ),
      ).toEqual({ ok: false, reason: 'bad_signature' });
    }
  });

  it('an undeliverable number gets a failed status', async () => {
    const { m, app } = await setup();
    const res = await send(m, 'sms', { from: SMS_FROM, to: '+16025550199', body: 'Reminder for tomorrow.' });
    expect(res.status).toBe(202);
    const { id } = SmsSendResponse.parse(await res.json());
    await waitUntil(() => expect(accepted(app).length).toBeGreaterThanOrEqual(1));
    // Give a stray delivered event time to show up if the mock wrongly queued one.
    await new Promise((r) => setTimeout(r, 100));
    const events = accepted(app).map(eventOf);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'sms.status', id, status: 'failed', error_code: 'undeliverable' });
  });

  it('an inbound SMS from the simulator reaches the app, signed and schema-valid', async () => {
    const { m, app } = await setup();
    const res = await simulate(m, 'sms', { from: SMS_TO, to: SMS_FROM, body: 'Can I move my visit?' });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };

    await waitUntil(() => expect(accepted(app)).toHaveLength(1));
    const hit = accepted(app)[0] as Hit;
    const event = eventOf(hit);
    expect(event).toMatchObject({ type: 'sms.inbound', id, from: SMS_TO, to: SMS_FROM, body: 'Can I move my visit?' });
    expect(hit.path).toBe('/webhooks/sms/mock');
    expect(
      verifyMockWebhook(
        m.ctx.secret('MOCK_SMS_WEBHOOK_SECRET'),
        { signature: header(hit, MOCK_SIGNATURE_HEADER), timestamp: header(hit, MOCK_TIMESTAMP_HEADER) },
        hit.raw,
        Date.now(),
      ),
    ).toEqual({ ok: true });
    expect(listMockMessages(m.ctx, { channel: 'sms' })[0]).toMatchObject({ id, direction: 'inbound', from: SMS_TO, to: SMS_FROM });
  });

  it('a module that declares no secrets can simulate an inbound SMS, and the app receives it correctly signed', async () => {
    const { m, app } = await setup();
    expect(probe.secrets).toBeUndefined();
    const ctx = probeCtx;
    if (!ctx) throw new Error('the probe module was not registered');
    // The probe cannot read the messaging secrets; the messaging module signs with its own context.
    expect(() => ctx.secret('MOCK_SMS_WEBHOOK_SECRET')).toThrow(/MOCK_SMS_WEBHOOK_SECRET/);

    const { id } = simulateInboundSms(ctx, { from: SMS_TO, to: SMS_FROM, body: 'Running ten minutes late.' });
    await waitUntil(() => expect(accepted(app)).toHaveLength(1));
    const hit = accepted(app)[0] as Hit;
    expect(eventOf(hit)).toMatchObject({ type: 'sms.inbound', id, body: 'Running ten minutes late.' });
    expect(
      verifyMockWebhook(
        m.ctx.secret('MOCK_SMS_WEBHOOK_SECRET'),
        { signature: header(hit, MOCK_SIGNATURE_HEADER), timestamp: header(hit, MOCK_TIMESTAMP_HEADER) },
        hit.raw,
        Date.now(),
      ),
    ).toEqual({ ok: true });

    // The same goes for email.
    const mail = simulateInboundEmail(ctx, { from: EMAIL_TO, to: EMAIL_FROM, subject: 'Question', text: 'Do you take my plan?' });
    await waitUntil(() => expect(accepted(app)).toHaveLength(2));
    const mailHit = accepted(app)[1] as Hit;
    expect(mailHit.path).toBe('/webhooks/email/mock');
    expect(eventOf(mailHit)).toMatchObject({ type: 'email.inbound', id: mail.id, message_id: mail.message_id });
    expect(
      verifyMockWebhook(
        m.ctx.secret('MOCK_EMAIL_WEBHOOK_SECRET'),
        { signature: header(mailHit, MOCK_SIGNATURE_HEADER), timestamp: header(mailHit, MOCK_TIMESTAMP_HEADER) },
        mailHit.raw,
        Date.now(),
      ),
    ).toEqual({ ok: true });
  });

  it('delivery retries until the receiver answers 2xx', async () => {
    const { app } = await setup({ answer: (_hit, index) => (index < 2 ? 503 : 200) });
    const { id } = simulateInboundSms(await ctxOf(), { from: SMS_TO, to: SMS_FROM, body: 'Hello there.' });

    await waitUntil(() => expect(accepted(app)).toHaveLength(1));
    // Let any duplicate show up before counting.
    await new Promise((r) => setTimeout(r, 150));
    expect(app.hits.map((h) => h.status)).toEqual([503, 503, 200]);
    const ids = app.hits.map((h) => eventOf(h).event_id);
    expect(new Set(ids).size).toBe(1);
    expect(eventOf(accepted(app)[0] as Hit)).toMatchObject({ type: 'sms.inbound', id });
    // Each attempt is signed afresh, so a retry is never "stale".
    const stamps = app.hits.map((h) => header(h, MOCK_TIMESTAMP_HEADER));
    expect(new Set(stamps).size).toBe(3);
  });

  it('events are delivered in order: a retrying event holds back the ones behind it on its channel only', async () => {
    let smsAttempts = 0;
    const { m, app } = await setup({
      answer: (hit) => {
        if (!hit.path.endsWith('/sms/mock')) return 200;
        smsAttempts += 1;
        return smsAttempts <= 3 ? 500 : 200;
      },
    });
    const ctx = await ctxOf();
    const first = simulateInboundSms(ctx, { from: SMS_TO, to: SMS_FROM, body: 'first' });
    const second = simulateInboundSms(ctx, { from: SMS_TO, to: SMS_FROM, body: 'second' });
    const mail = simulateInboundEmail(ctx, { from: EMAIL_TO, to: EMAIL_FROM, subject: 'Hi', text: 'email while sms retries' });

    await waitUntil(() => expect(accepted(app)).toHaveLength(3));
    const smsOk = accepted(app).filter((h) => h.path.endsWith('/sms/mock')).map(eventOf);
    expect(smsOk.map((e) => e.id)).toEqual([first.id, second.id]);
    // While the first SMS was failing, the email went through.
    const order = app.hits.map((h) => (h.path.endsWith('/email/mock') ? 'email' : 'sms'));
    expect(order.indexOf('email')).toBeLessThan(app.hits.findIndex((h) => h.status === 200 && h.path.endsWith('/sms/mock')));
    expect(eventOf(accepted(app).find((h) => h.path.endsWith('/email/mock')) as Hit)).toMatchObject({ id: mail.id });
    expect(m.store.list('messaging.outbox')).toHaveLength(3);
  });

  it('an event the receiver never accepts is marked dead after the last retry, still listed, and does not block the next', async () => {
    let calls = 0;
    const { m, app } = await setup({
      answer: (hit) => {
        calls += 1;
        // The first event's five attempts fail; the next one is accepted.
        return calls <= 5 && hit.raw.includes('doomed') ? 500 : 200;
      },
    });
    const ctx = await ctxOf();
    const doomed = simulateInboundSms(ctx, { from: SMS_TO, to: SMS_FROM, body: 'doomed' });
    const next = simulateInboundSms(ctx, { from: SMS_TO, to: SMS_FROM, body: 'after' });

    await waitUntil(() => expect(accepted(app)).toHaveLength(1));
    expect(eventOf(accepted(app)[0] as Hit)).toMatchObject({ id: next.id });
    expect(app.hits.filter((h) => h.raw.includes('doomed'))).toHaveLength(5);

    // The mock writes a row's new state only after the receiver's answer is read, so the hit is seen first.
    await waitUntil(() => {
      const rows = m.store.list<{ state: string; attempts: number; event: { id: string } }>('messaging.outbox');
      expect(rows.map((r) => [r.event.id, r.state, r.attempts])).toEqual([
        [doomed.id, 'dead', 5],
        [next.id, 'delivered', 1],
      ]);
    });
    // Nothing more is sent for a dead event.
    const before = app.hits.length;
    await new Promise((r) => setTimeout(r, 150));
    expect(app.hits).toHaveLength(before);
  });

  it('an email send returns a message id, and an inbound reply carries in_reply_to', async () => {
    const { m, app } = await setup();
    const res = await send(m, 'email', { from: EMAIL_FROM, to: EMAIL_TO, subject: 'Your visit', text: 'See you Tuesday.' });
    expect(res.status).toBe(202);
    const sent = EmailSendResponse.parse(await res.json());
    expect(sent.message_id).toMatch(/^<.+@.+>$/);
    expect(sent.message_id).not.toBe(sent.id);

    await waitUntil(() => expect(accepted(app)).toHaveLength(2));
    const statuses = accepted(app).map(eventOf);
    expect(statuses.map((e) => (e.type === 'email.status' ? e.status : e.type))).toEqual(['sent', 'delivered']);
    for (const e of statuses) expect(e).toMatchObject({ type: 'email.status', id: sent.id });
    for (const hit of accepted(app)) {
      expect(hit.path).toBe('/webhooks/email/mock');
      expect(
        verifyMockWebhook(
          m.ctx.secret('MOCK_EMAIL_WEBHOOK_SECRET'),
          { signature: header(hit, MOCK_SIGNATURE_HEADER), timestamp: header(hit, MOCK_TIMESTAMP_HEADER) },
          hit.raw,
          Date.now(),
        ),
      ).toEqual({ ok: true });
    }

    const reply = await simulate(m, 'email', { from: EMAIL_TO, to: EMAIL_FROM, subject: 'Re: Your visit', text: 'Thanks, see you.', in_reply_to: sent.message_id });
    expect(reply.status).toBe(200);
    const replyBody = (await reply.json()) as { id: string; message_id: string };
    await waitUntil(() => expect(accepted(app)).toHaveLength(3));
    expect(eventOf(accepted(app)[2] as Hit)).toMatchObject({
      type: 'email.inbound',
      id: replyBody.id,
      message_id: replyBody.message_id,
      in_reply_to: sent.message_id,
      from: EMAIL_TO,
      to: EMAIL_FROM,
      subject: 'Re: Your visit',
      text: 'Thanks, see you.',
    });

    // A fresh message has no parent.
    await simulate(m, 'email', { from: EMAIL_TO, to: EMAIL_FROM, subject: 'New question', text: 'Hello?' });
    await waitUntil(() => expect(accepted(app)).toHaveLength(4));
    expect(eventOf(accepted(app)[3] as Hit)).toMatchObject({ type: 'email.inbound', in_reply_to: null });
  });

  it('an address at bounce.example.com bounces', async () => {
    const { m, app } = await setup();
    const res = await send(m, 'email', { from: EMAIL_FROM, to: 'nobody@bounce.example.com', subject: 'Hello', text: 'Hello.' });
    expect(res.status).toBe(202);
    const { id } = EmailSendResponse.parse(await res.json());
    await waitUntil(() => expect(accepted(app)).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 100));
    const events = accepted(app).map(eventOf);
    expect(events.map((e) => (e.type === 'email.status' ? e.status : e.type))).toEqual(['sent', 'bounced']);
    expect(events[1]).toMatchObject({ id });
  });

  it('an SMS body over 1600 characters is refused', async () => {
    const { m, app } = await setup();
    const long = 'x'.repeat(1601);
    const res = await send(m, 'sms', { from: SMS_FROM, to: SMS_TO, body: long });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ fields: ['body'] });
    expect(text).not.toContain('xxxx');
    expect(text).not.toContain(SMS_TO);

    // A bad number and an empty body are named by field, without echoing what was sent.
    const bad = await send(m, 'sms', { from: SMS_FROM, to: 'not-a-number', body: '' });
    expect(bad.status).toBe(400);
    const badText = await bad.text();
    expect((JSON.parse(badText) as { fields: string[] }).fields.sort()).toEqual(['body', 'to']);
    expect(badText).not.toContain('not-a-number');
    // A body that is not JSON, or not an object, is refused too.
    const junk = await fetch(`${m.url}/sms/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${m.ctx.secret('MOCK_SMS_API_KEY')}` },
      body: '{"to": ',
    });
    expect(junk.status).toBe(400);
    expect((await send(m, 'sms', { from: SMS_FROM, to: SMS_TO, body: 'x'.repeat(1600) })).status).toBe(202);

    expect(listMockMessages(m.ctx, { channel: 'sms' })).toHaveLength(1);
    await waitUntil(() => expect(accepted(app)).toHaveLength(2));
  });

  it('the simulate endpoints refuse bad bodies by field name', async () => {
    const { m } = await setup();
    const res = await simulate(m, 'email', { from: 'not-an-address', to: EMAIL_FROM, subject: '', text: 'ok' });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect((JSON.parse(text) as { fields: string[] }).fields.sort()).toEqual(['from', 'subject']);
    expect(text).not.toContain('not-an-address');
    expect((await simulate(m, 'sms', { from: SMS_TO, to: SMS_FROM })).status).toBe(400);
    expect(listMockMessages(m.ctx, { channel: 'email' })).toEqual([]);
  });

  it('the account endpoints need the API key, and the simulate endpoints the admin token', async () => {
    const { m } = await setup();
    const smsKey = m.ctx.secret('MOCK_SMS_API_KEY');
    const emailKey = m.ctx.secret('MOCK_EMAIL_API_KEY');
    const get = (path: string, token?: string): Promise<Response> =>
      fetch(`${m.url}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

    expect((await get('/sms/v1/account')).status).toBe(401);
    expect((await get('/sms/v1/account', emailKey)).status).toBe(401);
    expect((await get('/sms/v1/account', m.adminToken)).status).toBe(401);
    const smsOk = await get('/sms/v1/account', smsKey);
    expect(smsOk.status).toBe(200);
    expect(await smsOk.json()).toEqual({ ok: true });
    expect((await get('/email/v1/account')).status).toBe(401);
    expect((await get('/email/v1/account', smsKey)).status).toBe(401);
    const emailOk = await get('/email/v1/account', emailKey);
    expect(emailOk.status).toBe(200);
    expect(await emailOk.json()).toEqual({ ok: true });

    const sms = { from: SMS_TO, to: SMS_FROM, body: 'hello' };
    const email = { from: EMAIL_TO, to: EMAIL_FROM, subject: 'Hello', text: 'hello' };
    for (const channel of ['sms', 'email'] as const) {
      const body = channel === 'sms' ? sms : email;
      const res = await fetch(`${m.url}/admin/messaging/${channel}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(res.status).toBe(401);
      expect((await simulate(m, channel, body, smsKey)).status).toBe(401);
      expect((await simulate(m, channel, body, emailKey)).status).toBe(401);
      expect((await simulate(m, channel, body)).status).toBe(200);
    }
    // Only the authorised simulations were recorded.
    expect(listMockMessages(m.ctx, { channel: 'sms' })).toHaveLength(1);
    expect(listMockMessages(m.ctx, { channel: 'email' })).toHaveLength(1);
  });

  it('lists both directions newest first and filters by party', async () => {
    const { m } = await setup();
    const other = '+16235550111';
    await send(m, 'sms', { from: SMS_FROM, to: SMS_TO, body: 'one' });
    await simulate(m, 'sms', { from: SMS_TO, to: SMS_FROM, body: 'two' });
    await send(m, 'sms', { from: SMS_FROM, to: other, body: 'three' });
    await simulate(m, 'email', { from: EMAIL_TO, to: EMAIL_FROM, subject: 'Hi', text: 'email' });

    expect(listMockMessages(m.ctx, { channel: 'sms' }).map((x) => x.body)).toEqual(['three', 'two', 'one']);
    const mine = listMockMessages(m.ctx, { channel: 'sms', party: SMS_TO });
    expect(mine.map((x) => x.body)).toEqual(['two', 'one']);
    expect(listMockMessages(m.ctx, { channel: 'sms', party: '+16025550000' })).toEqual([]);
    expect(listMockMessages(m.ctx, { channel: 'email' })).toHaveLength(1);
    expect(listMockMessages(m.ctx, { channel: 'email', party: EMAIL_TO.toUpperCase() })).toHaveLength(1);
  });

  it('without MOCKS_APP_WEBHOOK_BASE nothing is delivered, and the events wait in the outbox', async () => {
    const app = await startReceiver();
    open.receivers.push(app);
    const m = await startMocks({ modules: [fast, probe] });
    open.mocks.push(m);
    simulateInboundSms(await ctxOf(), { from: SMS_TO, to: SMS_FROM, body: 'waiting' });
    await new Promise((r) => setTimeout(r, 150));
    expect(app.hits).toHaveLength(0);
    expect(m.store.list<{ state: string }>('messaging.outbox').map((r) => r.state)).toEqual(['pending']);
  });

  it('an ad lead queued more than 10 minutes ago is expired, never posted, and the next one goes', async () => {
    // Real time that the test moves on: the outbox stamps an entry, and expires it, on real time.
    let shiftMs = 0;
    setClockForTests(() => Date.now() + shiftMs);
    const app = await startReceiver();
    open.receivers.push(app);
    // No webhook base yet: the leads wait in the outbox, as they do while the mocks cannot reach the app.
    const m = await startMocks({ modules: [createAdsModule({ retryDelaysMs: [25], pollMs: 10 })] });
    open.mocks.push(m);
    const warn = vi.spyOn(m.ctx.log, 'warn');
    const form = { campaign_id: 'ad_0004', first_name: 'Ondine', locale: 'en' } as const;
    const stale = storeAdLead(m.ctx, { ...form, phone: '+16025550163' });
    // An entry queued before FD-146 carries no stamp: it is expired too, however recent.
    const legacy = storeAdLead(m.ctx, { ...form, phone: '+16025550164' });
    const unstamped: Record<string, unknown> = { ...listAdsOutbox(m.ctx).find((e) => e.event.lead.id === legacy.id) };
    delete unstamped.queued_at_ms;
    m.store.put('messaging.outbox', unstamped.id as string, unstamped);
    // Ten minutes and a second of real time on, a fresh lead, and the app is reachable again.
    shiftMs += 10 * 60_000 + 1_000;
    const fresh = storeAdLead(m.ctx, { ...form, phone: '+16025550165' });
    m.env.MOCKS_APP_WEBHOOK_BASE = app.base;

    await waitUntil(() => expect(listAdsOutbox(m.ctx).filter((e) => e.state === 'pending')).toEqual([]));
    expect(app.hits.map((h) => (JSON.parse(h.raw) as { lead: { id: string } }).lead.id)).toEqual([fresh.id]);
    const rows = listAdsOutbox(m.ctx);
    expect(rows.map((e) => [e.event.lead.id, e.state, e.attempts, e.last_status])).toEqual([
      [stale.id, 'dead', 0, null],
      [legacy.id, 'dead', 0, null],
      [fresh.id, 'delivered', 1, 200],
    ]);
    // Each expiry is one line with the outbox id only.
    expect(warn.mock.calls.filter((c) => c[1] === 'webhook expired')).toEqual([
      [{ outbox: rows[0]!.id }, 'webhook expired'],
      [{ outbox: rows[1]!.id }, 'webhook expired'],
    ]);
  });

  it('an sms event queued more than 10 minutes ago is still delivered', async () => {
    let shiftMs = 0;
    setClockForTests(() => Date.now() + shiftMs);
    const app = await startReceiver();
    open.receivers.push(app);
    const m = await startMocks({ modules: [fast, probe] });
    open.mocks.push(m);
    const { id } = simulateInboundSms(await ctxOf(), { from: SMS_TO, to: SMS_FROM, body: 'Still open on Saturday?' });
    shiftMs += 10 * 60_000 + 1_000;
    m.env.MOCKS_APP_WEBHOOK_BASE = app.base;

    await waitUntil(() => expect(m.store.list<{ state: string }>('messaging.outbox').map((r) => r.state)).not.toEqual(['pending']));
    expect(m.store.list<{ state: string; attempts: number }>('messaging.outbox').map((r) => [r.state, r.attempts])).toEqual([['delivered', 1]]);
    expect(accepted(app).map(eventOf)).toEqual([expect.objectContaining({ type: 'sms.inbound', id })]);
  });
});

async function ctxOf(): Promise<MockContext> {
  const ctx = probeCtx;
  if (!ctx) throw new Error('the probe module was not registered');
  return ctx;
}
