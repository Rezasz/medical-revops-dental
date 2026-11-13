// FD-73's ad leads end to end on a real database: FD-70's signed connector webhook (POST /webhooks/connectors/ads/mock)
// with events signed by signMockWebhook under the seeded connector's own secret, FD-16's gate, and FD-7's ads mock
// in-process for the reconcile. SMS and email go to recording providers, so a test can make a send fail or throw.
// The people are invented, at the 602 55501xx numbers.
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, captureLogger, testEnv, TEST_SETTINGS_KEY, type TestApp } from '../../test/helpers.js';
import type { ChannelRegistry } from '../channels/registry.js';
import { ChannelError, type ChannelProvider, type SendContent } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { listEvents, listMessages } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { openDb } from '../db/index.js';
import type { AdLead } from '../integrations/contracts/ads.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook } from '../integrations/contracts/mockProvider.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import { adsModule, storeAdLead } from '../mocks/ads/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { receiveAdLead, reconcileAdLeads, sendSpeedToLead, settleAdLeadSends, startAdLeads, sweepAdLeads } from './leads.js';

const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00'); // open
const SUNDAY_22 = Date.parse('2026-11-15T22:00:00-07:00'); // closed: only a web request may text now
const SECOND = 1_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
const WREN_TEXT =
  "Hi Wren, this is Atlantic Dental's virtual assistant — thanks for reaching out! Would you like to book a visit? Reply with a day that suits you. Reply STOP to opt out.";

let clockMs = TUESDAY_10;
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Sent {
  channel: string;
  to: string;
  body: string;
  subject: string | null;
}

interface Rig {
  t: TestApp;
  mocks: RunningMocks;
  connectorId: number;
  secret: string;
  sent: Sent[];
  log: ReturnType<typeof captureLogger>;
  /** forChannel throws this many more times (a send that fails before the gate decides) */
  throwNext: number;
  /** every provider send fails with ChannelError (the gate decides `failed`) */
  providerDown: boolean;
  /** while set, every provider send waits for it: a text still in flight */
  hold: Promise<void> | null;
  post(raw: string, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  signed(raw: string, key?: string, ts?: number): Record<string, string>;
  rows(): Record<string, unknown>[];
}

async function rig(at = TUESDAY_10): Promise<Rig> {
  clockMs = at;
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [adsModule] });
  cleanups.push(() => mocks.close());
  const secret = mocks.ctx.secret('MOCK_ADS_WEBHOOK_SECRET');
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_ADS_TOKEN: mocks.token('ads'), MOCK_ADS_WEBHOOK_SECRET: secret });
  const log = captureLogger();
  const t = await buildTestApp({ env, log: log.log });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, KEY);
  createTeam(t.db, { key: 'front_office', name: 'Front Office' });
  const connectorId = t.db.prepare("SELECT id FROM integrations WHERE role = 'ads'").pluck().get() as number;

  const r = { t, mocks, connectorId, secret, sent: [] as Sent[], log, throwNext: 0, providerDown: false, hold: null } as Rig;
  const provider = (channel: 'sms' | 'email', from: string): ChannelProvider => ({
    channel,
    integrationId: 0,
    from,
    async send(to: string, content: SendContent) {
      if (r.hold) await r.hold;
      if (r.providerDown) throw new ChannelError('unavailable');
      r.sent.push({ channel, to, body: content.body, subject: content.subject ?? null });
      return { provider_message_id: `${channel}_${r.sent.length}` };
    },
  });
  const sms = provider('sms', '+16025550100');
  const email = provider('email', 'desk@example.com');
  const inner: ChannelRegistry = t.deps.channels;
  t.deps.channels = {
    forChannel: (c) => {
      if (r.throwNext > 0) {
        r.throwNext -= 1;
        throw new Error('registry unavailable');
      }
      return c === 'sms' ? sms : c === 'email' ? email : inner.forChannel(c);
    },
    reload: () => inner.reload(),
    webhookSecret: (c) => inner.webhookSecret(c),
  };
  r.post = (raw, headers = {}) =>
    t.app.inject({ method: 'POST', url: '/webhooks/connectors/ads/mock', headers: { 'content-type': 'application/json', ...headers }, payload: raw });
  r.signed = (raw, key = secret, ts = realNowMs()) => ({ [MOCK_TIMESTAMP_HEADER]: String(ts), [MOCK_SIGNATURE_HEADER]: signMockWebhook(key, ts, raw) });
  r.rows = () =>
    t.db.prepare('SELECT id, connector_id, external_id, campaign_id, platform, state, conversation_id, web_request_id, attempts, received_at, texted_at FROM ad_leads ORDER BY id').all() as Record<
      string,
      unknown
    >[];
  return r;
}

let n = 0;
function lead(over: Partial<AdLead> = {}): AdLead {
  n += 1;
  return {
    id: `lead_t${String(n).padStart(8, '0')}`,
    campaign_id: 'ad_0004',
    platform: 'meta',
    created_at: new Date(clockMs).toISOString(),
    first_name: 'Wren',
    last_name: 'Ashby',
    phone: '+16025550131',
    message: 'Do you see children on Saturdays?',
    locale: 'en',
    ...over,
  };
}
const event = (l: AdLead, eventId = `evt_${++n}`): string => JSON.stringify({ type: 'ad.lead', event_id: eventId, lead: l });

/** Posts a signed event and waits for the send it nudged. */
async function deliver(r: Rig, raw: string): Promise<LightMyRequestResponse> {
  const res = await r.post(raw, r.signed(raw));
  await settleAdLeadSends(r.t.deps);
  return res;
}

const convs = (r: Rig) => r.t.db.prepare('SELECT id, channel, address, team_id FROM conversations ORDER BY id').all() as { id: number; channel: string; address: string; team_id: number | null }[];
const notes = (r: Rig, id: number) => listMessages(r.t.db, id).filter((m) => m.kind === 'note').map((m) => m.body);
const leadEvents = (r: Rig, id: number) => listEvents(r.t.db, id).filter((e) => e.type === 'lead_received').map((e) => e.detail);
const teamKey = (r: Rig, id: number | null) => (id === null ? null : (r.t.db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(id) as string));

describe('ad leads', () => {
  it('a signed lead opens an SMS conversation, notes it, attributes it and texts it once through the gate', async () => {
    const r = await rig();
    const l = lead();
    const raw = event(l);
    const res = await deliver(r, raw);
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true }]);

    const [row] = r.rows();
    const [conv] = convs(r);
    expect(convs(r)).toHaveLength(1);
    expect(conv).toMatchObject({ channel: 'sms', address: '+16025550131' });
    expect(teamKey(r, conv!.team_id)).toBe('front_office');
    expect(row).toEqual({
      id: row!.id,
      connector_id: r.connectorId,
      external_id: l.id,
      campaign_id: 'ad_0004',
      platform: 'meta',
      state: 'texted',
      conversation_id: conv!.id,
      web_request_id: row!.web_request_id,
      attempts: 1,
      received_at: '2026-11-10T17:00:00.000Z',
      texted_at: '2026-11-10T17:00:00.000Z',
    });
    // The name and the message live in the private note only; the event carries our own id.
    expect(notes(r, conv!.id)).toEqual(['Ad lead · Meta\nFirst name: Wren\nLast name: Ashby\nMessage: Do you see children on Saturdays?']);
    expect(leadEvents(r, conv!.id)).toEqual([{ source: 'ad', lead: row!.id }]);
    expect(r.t.db.prepare('SELECT source, conversation_id, ref, page_id, utm_source, utm_medium, utm_campaign, click_id FROM attributions').all()).toEqual([
      { source: 'ad_lead', conversation_id: conv!.id, ref: String(row!.id), page_id: null, utm_source: 'meta', utm_medium: 'lead_form', utm_campaign: 'ad_0004', click_id: null },
    ]);
    expect(r.t.db.prepare('SELECT id, kind, conversation_id, state FROM web_requests').all()).toEqual([
      { id: row!.web_request_id, kind: 'ad_lead', conversation_id: conv!.id, state: 'answered' },
    ]);
    // One text, the assistant's, through the gate under the request's key.
    expect(r.sent).toEqual([{ channel: 'sms', to: '+16025550131', body: WREN_TEXT, subject: null }]);
    expect(r.t.db.prepare('SELECT client_ref, author_kind, kind, outcome FROM send_log').all()).toEqual([
      { client_ref: `web:${row!.web_request_id}`, author_kind: 'assistant', kind: 'reply', outcome: 'sent' },
    ]);
    const out = listMessages(r.t.db, conv!.id).filter((m) => m.direction === 'out');
    expect(out.map((m) => [m.author_kind, m.body])).toEqual([['assistant', WREN_TEXT]]);

    // The same event again is the webhook's duplicate; nothing more is sent, stored or noted.
    const again = await deliver(r, raw);
    expect([again.statusCode, again.json()]).toEqual([200, { ok: true, duplicate: true }]);
    expect([r.rows().length, r.sent.length, notes(r, conv!.id).length]).toEqual([1, 1, 1]);

    // Only an email: an email thread, in the lead's language, with a subject.
    const es = lead({ phone: undefined, email: 'ines.ravel@example.com', first_name: 'Inés', last_name: undefined, message: undefined, locale: 'es', platform: 'google', campaign_id: 'ad_0001' });
    expect((await deliver(r, event(es))).statusCode).toBe(200);
    expect(r.sent[1]).toEqual({
      channel: 'email',
      to: 'ines.ravel@example.com',
      body: 'Hola Inés, le escribe el asistente virtual de Atlantic Dental — ¡gracias por contactarnos! ¿Le gustaría agendar una visita? Responda con el día que le convenga. Responda STOP para no recibir más mensajes.',
      subject: 'Su visita en Atlantic Dental',
    });
    // Neither a number nor an email: stored as no_contact, with no thread and no text.
    const none = lead({ phone: undefined, email: undefined });
    expect((await deliver(r, event(none))).statusCode).toBe(200);
    expect(r.rows().map((x) => [x.state, x.conversation_id === null])).toEqual([
      ['texted', false],
      ['texted', false],
      ['no_contact', true],
    ]);
    expect([convs(r).length, r.sent.length]).toEqual([2, 2]);

    // Logs carry ids, states and codes: never a name, a number, an email or the message.
    expect(r.log.text()).not.toMatch(/Wren|Ashby|Inés|5550131|ines\.ravel|Saturdays/);
  });

  it('the text goes out at 22:00 on a Sunday', async () => {
    const r = await rig(SUNDAY_22);
    const res = await deliver(r, event(lead({ phone: '+16025550132' })));
    expect(res.statusCode).toBe(200);
    // A reply to the person's own ask (FD-69's web request), so the closed practice does not hold it to the morning.
    expect(r.sent.map((s) => [s.to, s.body])).toEqual([['+16025550132', WREN_TEXT]]);
    expect(r.rows().map((x) => [x.state, x.texted_at])).toEqual([['texted', '2026-11-16T05:00:00.000Z']]);
    expect(r.t.db.prepare('SELECT kind, outcome, reason FROM send_log').all()).toEqual([{ kind: 'reply', outcome: 'sent', reason: null }]);
  });

  it('an opted-out number is blocked and nothing else is sent', async () => {
    const r = await rig();
    r.t.db.prepare('INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES (?, ?, ?)').run('sms', '+16025550133', new Date(clockMs - 86_400_000).toISOString());
    // An email too: an opted-out number never falls back to another channel.
    const res = await deliver(r, event(lead({ phone: '+16025550133', email: 'wren.ashby@example.com' })));
    expect(res.statusCode).toBe(200);
    expect(r.rows().map((x) => [x.state, x.texted_at])).toEqual([['blocked', null]]);
    expect(r.t.db.prepare('SELECT outcome, reason FROM send_log').all()).toEqual([{ outcome: 'blocked', reason: 'opted_out' }]);
    // The sweep leaves a blocked lead alone.
    clockMs += 15 * SECOND;
    expect(await sweepAdLeads(r.t.deps, new Date(clockMs))).toEqual({ retried: 0, failed: 0 });
    expect(r.sent).toEqual([]);
    expect(r.t.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(1);
  });

  it('the same lead twice at once makes one row and one text', async () => {
    const r = await rig();
    const l = lead({ phone: '+16025550134' });
    // The platform sends it twice under two event ids, at once: the webhook's event-id memory does not catch it.
    const [a, b] = [event(l), event(l)];
    const both = await Promise.all([r.post(a, r.signed(a)), r.post(b, r.signed(b))]);
    await settleAdLeadSends(r.t.deps);
    expect(both.map((x) => [x.statusCode, x.json()])).toEqual([
      [200, { ok: true }],
      [200, { ok: true }],
    ]);
    expect(r.rows()).toHaveLength(1);
    const [conv] = convs(r);
    expect(convs(r)).toHaveLength(1);
    expect(notes(r, conv!.id)).toHaveLength(1);
    expect(leadEvents(r, conv!.id)).toHaveLength(1);
    expect(r.t.db.prepare('SELECT COUNT(*) FROM web_requests').pluck().get()).toBe(1);
    expect(r.t.db.prepare('SELECT COUNT(*) FROM attributions').pluck().get()).toBe(1);
    expect(r.sent.map((s) => s.to)).toEqual(['+16025550134']);
  });

  it('a bad, missing or stale signature is 401 and stores nothing', async () => {
    const r = await rig();
    const raw = event(lead({ phone: '+16025550135' }));
    const bad = [
      {},
      r.signed(raw, 'not-the-connectors-secret-0123456789abcdef'),
      r.signed(raw, r.secret, realNowMs() - 400_000),
      r.signed(`${raw} `),
      { ...r.signed(raw), [MOCK_SIGNATURE_HEADER]: 'v1=00' },
      { [MOCK_SIGNATURE_HEADER]: r.signed(raw)[MOCK_SIGNATURE_HEADER]! },
    ];
    for (const headers of bad) {
      const res = await r.post(raw, headers);
      expect([res.statusCode, res.json()]).toEqual([401, { error: 'invalid_signature' }]);
    }
    await settleAdLeadSends(r.t.deps);
    expect(r.rows()).toEqual([]);
    expect(convs(r)).toEqual([]);
    expect(r.t.db.prepare('SELECT COUNT(*) FROM web_requests').pluck().get()).toBe(0);
    expect(r.sent).toEqual([]);
    // The same body, signed with the connector's secret, is taken.
    expect((await deliver(r, raw)).statusCode).toBe(200);
    expect(r.sent).toHaveLength(1);
  });

  it('the sweep retries a failed send and gives up after 10 minutes', async () => {
    const r = await rig(SUNDAY_22);
    // A: the first try fails before the gate decides; the sweep 15 s later sends it, still a reply to the request.
    r.throwNext = 1;
    await deliver(r, event(lead({ phone: '+16025550136' })));
    expect(r.rows().map((x) => [x.state, x.attempts])).toEqual([['received', 1]]);
    expect(r.sent).toEqual([]);
    clockMs += 15 * SECOND;
    expect(await sweepAdLeads(r.t.deps, new Date(clockMs))).toEqual({ retried: 1, failed: 0 });
    expect(r.rows().map((x) => [x.state, x.attempts])).toEqual([['texted', 2]]);
    expect(r.sent.map((s) => s.to)).toEqual(['+16025550136']);

    // B: every try fails; after 4 tries it is failed.
    r.throwNext = 1_000;
    await deliver(r, event(lead({ phone: '+16025550137' })));
    for (let i = 0; i < 3; i++) {
      clockMs += 15 * SECOND;
      await sweepAdLeads(r.t.deps, new Date(clockMs));
    }
    expect(r.rows()[1]).toMatchObject({ state: 'received', attempts: 4 });
    clockMs += 15 * SECOND;
    expect(await sweepAdLeads(r.t.deps, new Date(clockMs))).toEqual({ retried: 0, failed: 1 });
    expect(r.rows()[1]).toMatchObject({ state: 'failed', attempts: 4 });

    // C: one failed try, then its request passes 10 minutes: it fails and nothing is sent, though sends work again.
    r.throwNext = 1;
    await deliver(r, event(lead({ phone: '+16025550138' })));
    clockMs += 10 * MINUTE + SECOND;
    expect(await sweepAdLeads(r.t.deps, new Date(clockMs))).toEqual({ retried: 0, failed: 1 });
    expect(r.rows()[2]).toMatchObject({ state: 'failed', attempts: 1 });

    // D: the provider refused it: the gate's decision under the request's key is final, so the sweep sends nothing.
    r.providerDown = true;
    await deliver(r, event(lead({ phone: '+16025550139' })));
    r.providerDown = false;
    expect(r.rows()[3]).toMatchObject({ state: 'failed', attempts: 1 });
    clockMs += 15 * SECOND;
    expect(await sweepAdLeads(r.t.deps, new Date(clockMs))).toEqual({ retried: 0, failed: 0 });

    expect(r.sent.map((s) => s.to)).toEqual(['+16025550136']);
    expect(r.t.db.prepare("SELECT COUNT(*) FROM send_log WHERE outcome = 'sent'").pluck().get()).toBe(1);
  });

  it('reconcile adds a lead the webhook lost, once', async () => {
    const r = await rig();
    // The platform holds a lead whose webhook never arrived.
    const stored = storeAdLead(r.mocks.ctx, { campaign_id: 'ad_0002', first_name: 'Odile', phone: '+16025550140', locale: 'en' });
    const signal = (): AbortSignal => AbortSignal.timeout(10_000);
    expect(await reconcileAdLeads(r.t.deps, signal())).toEqual({ seen: 1, added: 1 });
    expect(r.rows().map((x) => [x.external_id, x.platform, x.campaign_id, x.state])).toEqual([[stored.id, 'google', 'ad_0002', 'texted']]);
    expect(r.sent.map((s) => [s.to, s.body.slice(0, 8)])).toEqual([['+16025550140', 'Hi Odile']]);
    expect(r.t.db.prepare("SELECT value FROM settings WHERE key = 'ads_leads_cursor'").pluck().get()).toBe(JSON.stringify('2026-11-10T17:00:00.000Z'));

    // Five minutes on, it is read again (the 10-minute overlap), and stored and texted once.
    clockMs += 5 * MINUTE;
    expect(await reconcileAdLeads(r.t.deps, signal())).toEqual({ seen: 1, added: 0 });
    // The webhook arriving late is the same lead: nothing more.
    const late = await deliver(r, event({ ...stored }));
    expect([late.statusCode, late.json()]).toEqual([200, { ok: true }]);
    expect(r.rows()).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
    // Each round reads from its predecessor's start less 10 minutes: once a round starts more than 10 minutes after
    // the lead, the lead is no longer read.
    clockMs += 11 * MINUTE;
    expect(await reconcileAdLeads(r.t.deps, signal())).toEqual({ seen: 1, added: 0 });
    clockMs += 11 * MINUTE;
    expect(await reconcileAdLeads(r.t.deps, signal())).toEqual({ seen: 0, added: 0 });
    expect(r.sent).toHaveLength(1);
  });

  it('stop() waits for a round in flight, and no tick follows', async () => {
    const r = await rig();
    const { deps } = r.t;
    const job = startAdLeads(deps, 5, 5);
    let stopped = false;
    cleanups.push(async () => {
      if (!stopped) await job.stop();
    });
    // The sweep: a lead whose first send threw is sent on a tick.
    r.throwNext = 1;
    await deliver(r, event(lead({ phone: '+16025550141' })));
    await vi.waitFor(() => expect(r.sent.map((s) => s.to)).toEqual(['+16025550141']), { timeout: 4000, interval: 10 });
    // The reconcile: a lead only the platform holds is stored and texted on a tick.
    storeAdLead(r.mocks.ctx, { campaign_id: 'ad_0003', first_name: 'Pell', phone: '+16025550142', locale: 'en' });
    await vi.waitFor(() => expect(r.sent.map((s) => s.to)).toEqual(['+16025550141', '+16025550142']), { timeout: 4000, interval: 10 });

    // A reconcile whose platform call hangs: stop() aborts it, waits for it, and no tick follows.
    const real = deps.connectors;
    let calls = 0;
    let aborted = 0;
    deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'ads' || client === null) return client;
        return {
          ...client,
          call: (_name: string, _args: unknown, s?: AbortSignal) => {
            calls += 1;
            return new Promise((resolve) =>
              s?.addEventListener('abort', () => {
                aborted += 1;
                // Late, as a slow platform answers: stop() must still wait for it.
                setTimeout(() => resolve({ ok: false, code: 'timeout' }), 30);
              }),
            );
          },
        };
      }) as typeof real.forRole,
    };
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 4000, interval: 5 });
    let settled = false;
    const stopping = job.stop().then(() => {
      settled = true;
    });
    stopped = true;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect([aborted, settled]).toEqual([1, false]);
    await stopping;
    expect(settled).toBe(true);
    // After stop: a lead left received is not swept, and the platform is not called again.
    r.throwNext = 1;
    await deliver(r, event(lead({ phone: '+16025550143' })));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toBe(1);
    expect(r.rows().at(-1)).toMatchObject({ state: 'received', attempts: 1 });
    expect(r.sent).toHaveLength(2);
    // A second stop is harmless.
    await expect(job.stop()).resolves.toBeUndefined();
  });

  it("a restart before the text still greets by name, in the lead's language", async () => {
    const r = await rig(SUNDAY_22);
    // Stored, and the process ends before its text goes: nothing is sent on this handle.
    const { id } = receiveAdLead(r.t.deps, r.connectorId, lead({ phone: '+16025550144', first_name: 'Inés', last_name: 'Ravel', locale: 'es' }));
    expect(r.sent).toEqual([]);
    // What a restart leaves: a second handle on the same database file, with nothing of the first one's memory.
    const db = openDb(r.t.db.name);
    cleanups.push(() => {
      db.close();
    });
    expect(await sendSpeedToLead({ ...r.t.deps, db }, id)).toBe('texted');
    expect(r.sent.map((s) => [s.to, s.body])).toEqual([
      [
        '+16025550144',
        'Hola Inés, le escribe el asistente virtual de Atlantic Dental — ¡gracias por contactarnos! ¿Le gustaría agendar una visita? Responda con el día que le convenga. Responda STOP para no recibir más mensajes.',
      ],
    ]);
    // The row keeps the greeting only as greetingName read it, and the language.
    expect(r.t.db.prepare('SELECT greeting_name, locale, state FROM ad_leads WHERE id = ?').get(id)).toEqual({ greeting_name: 'Inés', locale: 'es', state: 'texted' });
    const odd = receiveAdLead(r.t.deps, r.connectorId, lead({ phone: '+16025550145', first_name: 'www.cheap-meds.example' }));
    expect(r.t.db.prepare('SELECT greeting_name, locale FROM ad_leads WHERE id = ?').get(odd.id)).toEqual({ greeting_name: null, locale: 'en' });
  });

  it('a lead reconcile finds more than 10 minutes late opens its request and is never texted', async () => {
    const r = await rig(SUNDAY_22);
    const signal = (): AbortSignal => AbortSignal.timeout(10_000);
    // A first round sets the cursor; then the app is down for half an hour while the platform takes three leads.
    expect(await reconcileAdLeads(r.t.deps, signal())).toEqual({ seen: 0, added: 0 });
    const start = clockMs;
    clockMs = start + SECOND;
    const old = storeAdLead(r.mocks.ctx, { campaign_id: 'ad_0004', first_name: 'Odile', phone: '+16025550146', locale: 'en' });
    clockMs = start + 20 * MINUTE - SECOND;
    const edge = storeAdLead(r.mocks.ctx, { campaign_id: 'ad_0004', first_name: 'Pell', phone: '+16025550147', locale: 'en' });
    clockMs = start + 20 * MINUTE;
    const fresh = storeAdLead(r.mocks.ctx, { campaign_id: 'ad_0004', first_name: 'Quill', phone: '+16025550148', locale: 'en' });
    // The round after the outage starts 30 minutes in: `old` is 29 minutes late and `edge` 10 minutes and 1 second;
    // `fresh` is 10 minutes old to the millisecond, not more, so it is still texted.
    clockMs = start + 30 * MINUTE;
    expect(await reconcileAdLeads(r.t.deps, signal())).toEqual({ seen: 3, added: 3 });
    const byExternal = (ext: string) => r.rows().find((x) => x.external_id === ext)!;
    expect([old, edge, fresh].map((l) => byExternal(l.id).state)).toEqual(['late', 'late', 'texted']);
    expect(r.sent.map((s) => s.to)).toEqual(['+16025550148']);

    // A late lead keeps everything else: the thread, the note, the event, the attribution and an open web request.
    const late = byExternal(old.id);
    expect(late).toMatchObject({ attempts: 0, texted_at: null });
    const convId = late.conversation_id as number;
    expect(convs(r).find((c) => c.id === convId)).toMatchObject({ channel: 'sms', address: '+16025550146' });
    expect(notes(r, convId)).toEqual(['Ad lead · Meta\nFirst name: Odile']);
    expect(leadEvents(r, convId)).toEqual([{ source: 'ad', lead: late.id }]);
    expect(r.t.db.prepare('SELECT utm_campaign FROM attributions WHERE conversation_id = ?').pluck().all(convId)).toEqual(['ad_0004']);
    expect(r.t.db.prepare('SELECT kind, state FROM web_requests WHERE id = ?').get(late.web_request_id)).toEqual({ kind: 'ad_lead', state: 'open' });

    // Never texted: not by the sweep, nor by a direct ask, nor by the next round.
    clockMs += 15 * SECOND;
    expect(await sweepAdLeads(r.t.deps, new Date(clockMs))).toEqual({ retried: 0, failed: 0 });
    await sendSpeedToLead(r.t.deps, late.id as number);
    clockMs += 5 * MINUTE;
    await reconcileAdLeads(r.t.deps, signal());
    expect([old, edge].map((l) => byExternal(l.id).state)).toEqual(['late', 'late']);
    expect(r.sent.map((s) => s.to)).toEqual(['+16025550148']);
    expect(r.t.db.prepare("SELECT COUNT(*) FROM send_log WHERE conversation_id = ?").pluck().get(convId)).toBe(0);

    // A webhook lead is never late, however old the platform says it is.
    const raw = event(lead({ phone: '+16025550149', created_at: new Date(clockMs - 60 * MINUTE).toISOString() }));
    expect((await deliver(r, raw)).statusCode).toBe(200);
    expect(r.rows().at(-1)).toMatchObject({ state: 'texted' });
    expect(r.sent.map((s) => s.to)).toEqual(['+16025550148', '+16025550149']);
  });

  it('one number gets one speed-to-lead text in 24 hours: a second lead inside them is blocked, one after them is texted', async () => {
    const r = await rig();
    const phone = '+16025550160';
    expect((await deliver(r, event(lead({ phone })))).statusCode).toBe(200);
    expect(r.sent.map((s) => s.to)).toEqual([phone]);

    // The same number on another campaign, a second short of 24 hours later on the practice clock.
    clockMs += 24 * HOUR - SECOND;
    expect((await deliver(r, event(lead({ phone, campaign_id: 'ad_0001', platform: 'google', first_name: 'Odile' })))).statusCode).toBe(200);
    const [first, second] = r.rows();
    expect([first!.state, second!.state, second!.texted_at, second!.attempts]).toEqual(['texted', 'blocked', null, 0]);
    expect(r.sent).toHaveLength(1);
    // Nothing reached the gate for it, and staff still see it: its note, its event and its open request.
    expect(r.t.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(1);
    expect(second!.conversation_id).toBe(first!.conversation_id);
    expect(notes(r, second!.conversation_id as number)).toHaveLength(2);
    expect(leadEvents(r, second!.conversation_id as number)).toEqual([
      { source: 'ad', lead: first!.id },
      { source: 'ad', lead: second!.id },
    ]);
    expect(r.t.db.prepare('SELECT id, state FROM web_requests ORDER BY id').all()).toEqual([
      { id: first!.web_request_id, state: 'answered' },
      { id: second!.web_request_id, state: 'open' },
    ]);
    // Its own line: the id, the state and the reason only.
    expect(r.log.lines().filter((l) => l.msg === 'ad lead' && l.ad_lead_id === second!.id)).toEqual([
      expect.objectContaining({ ad_lead_id: second!.id, state: 'blocked', reason: 'recent_lead_text' }),
    ]);
    // The sweep and a direct ask leave a blocked lead alone.
    clockMs += 15 * SECOND;
    expect(await sweepAdLeads(r.t.deps, new Date(clockMs))).toEqual({ retried: 0, failed: 0 });
    expect(await sendSpeedToLead(r.t.deps, second!.id as number)).toBe('blocked');

    // Another number inside the 24 hours is texted.
    expect((await deliver(r, event(lead({ phone: '+16025550161' })))).statusCode).toBe(200);
    // Past 24 hours from the one text (a blocked lead does not restart them), the same number is texted again.
    clockMs = Date.parse(first!.texted_at as string) + 24 * HOUR + SECOND;
    expect((await deliver(r, event(lead({ phone })))).statusCode).toBe(200);
    expect(r.rows().map((x) => x.state)).toEqual(['texted', 'blocked', 'texted', 'texted']);
    expect(r.sent.map((s) => s.to)).toEqual([phone, '+16025550161', phone]);
    expect(r.log.text()).not.toMatch(/Wren|Odile|Ashby|5550160|5550161|Saturdays/);
  });

  it('two leads from one number at once send one text', async () => {
    const r = await rig();
    const phone = '+16025550162';
    // The first text is still at the provider when the second lead arrives.
    let release!: () => void;
    r.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const [a, b] = [event(lead({ phone })), event(lead({ phone, campaign_id: 'ad_0006', platform: 'tiktok' }))];
    const both = await Promise.all([r.post(a, r.signed(a)), r.post(b, r.signed(b))]);
    expect(both.map((x) => x.statusCode)).toEqual([200, 200]);
    // Each asks again at once too, as the sweep would.
    const ids = r.rows().map((x) => x.id as number);
    const asked = Promise.all(ids.map((id) => sendSpeedToLead(r.t.deps, id)));
    release();
    r.hold = null;
    expect((await asked).sort()).toEqual(['blocked', 'texted']);
    await settleAdLeadSends(r.t.deps);

    expect(r.sent.map((s) => s.to)).toEqual([phone]);
    expect(r.rows().map((x) => x.state).sort()).toEqual(['blocked', 'texted']);
    expect(convs(r)).toHaveLength(1);
    expect(r.t.db.prepare("SELECT COUNT(*) FROM send_log WHERE outcome = 'sent'").pluck().get()).toBe(1);
    expect(r.t.db.prepare('SELECT state FROM web_requests ORDER BY id').pluck().all().sort()).toEqual(['answered', 'open']);
  });
});
