import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, seedAgent, testEnv, TEST_SETTINGS_KEY, type TestApp } from '../../test/helpers.js';
import { handleInbound, inboundIdle, INBOUND_HANDLERS, type InboundHandler } from '../channels/inbound.js';
import { ChannelError, type NormalizedInbound } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { Channel } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { Env } from '../env.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createMessagingModule, listMockMessages } from '../mocks/messaging/module.js';
import { recordInbound } from '../conversations/core.js';
import { createBackgroundJobs } from '../services.js';
import { sendThroughGate } from './gate.js';
import { isOptedOut, OPT_OUT_RETRY_MS, optOutHandler, recordSpokenOptOut, retryPendingOptOuts } from './optOut.js';

const key = parseSettingsKey(TEST_SETTINGS_KEY);
const fastMessaging = createMessagingModule({ retryDelaysMs: [25, 25, 25, 25], pollMs: 10 });
const SEED = 20261110;
const PRACTICE_PHONE = '+16025550100';
const PRACTICE_EMAIL = 'frontdesk@example.com';
const LONE_PHONE = '+14805550143';
const EMAIL = 'wren.halloway@example.com';

// The practice profile's phone, +16025550100, as a patient reads it: a patient who meant a visit is sent to the office.
const UNSUBSCRIBED = "You're unsubscribed from Atlantic Dental texts. Reply START to resubscribe. To change a visit, call (602) 555-0100.";
const RESUBSCRIBED = "You're resubscribed to Atlantic Dental texts. Reply STOP to unsubscribe.";

/** Tuesday 2026-11-10, 10:00 in Phoenix. */
let clockMs = Date.parse('2026-11-10T10:00:00-07:00');
const tick = (ms = 60_000): void => void (clockMs += ms);

const open: { apps: TestApp[]; mocks: RunningMocks[] } = { apps: [], mocks: [] };
afterEach(async () => {
  await inboundIdle();
  for (const t of open.apps.splice(0)) await t.cleanup();
  for (const m of open.mocks.splice(0)) await m.close();
  setClockForTests(null);
});

interface Setup {
  t: TestApp;
  m: RunningMocks;
  db: Db;
  env: Env;
  /** a later handler, as the assistant will be: counts the messages that reach it */
  later: InboundHandler & { calls: number };
  /** a number the mock Dentrix gives to a household of two or more */
  household: { phone: string; ids: string[] };
}

function addChannel(db: Db, channel: 'sms' | 'email', base: string, apiKey: string, webhookSecret: string): void {
  const view = createIntegration(db, {
    kind: 'channel',
    provider: channel === 'sms' ? 'mock_sms' : 'mock_email',
    role: channel,
    name: channel === 'sms' ? 'Mock SMS' : 'Mock email',
    config: channel === 'sms' ? { base_url: base, from_number: PRACTICE_PHONE } : { base_url: base, from_address: PRACTICE_EMAIL },
  });
  setSecret(db, key, view.id, 'api_key', apiKey);
  setSecret(db, key, view.id, 'webhook_secret', webhookSecret);
  setEnabled(db, view.id, true);
}

/** The real app, FD-13's mock SMS and email providers and FD-9's mock Dentrix, in process. `dentrix: false` leaves the pms connector out. */
async function setup(o: { dentrix?: boolean } = {}): Promise<Setup> {
  clockMs = Date.parse('2026-11-10T10:00:00-07:00');
  // Frozen before the mocks start: the Dentrix dataset is generated around today.
  setClockForTests(() => clockMs);
  const m = await startMocks({ modules: [fastMessaging, dentrixModule], seed: SEED });
  open.mocks.push(m);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: m.url, MOCK_DENTRIX_TOKEN: m.token('dentrix') });
  const t = await buildTestApp({ env });
  open.apps.push(t);
  if (o.dentrix !== false) expect(seedConnectorsFromEnv(t.db, env, key).created).toEqual(['pms']);
  addChannel(t.db, 'sms', m.url, m.ctx.secret('MOCK_SMS_API_KEY'), m.ctx.secret('MOCK_SMS_WEBHOOK_SECRET'));
  addChannel(t.db, 'email', m.url, m.ctx.secret('MOCK_EMAIL_API_KEY'), m.ctx.secret('MOCK_EMAIL_WEBHOOK_SECRET'));
  t.deps.channels.reload();

  const byPhone = new Map<string, string[]>();
  for (const p of m.store.list<Patient>('patient')) if (p.phone && p.household_id) byPhone.set(p.phone, [...(byPhone.get(p.phone) ?? []), p.id]);
  const shared = [...byPhone.entries()].find(([, ids]) => ids.length >= 2);
  if (!shared) throw new Error('the mock dataset has no shared number');
  const later = { name: 'later', calls: 0, async run() { later.calls += 1; } };
  return { t, m, db: t.db, env, later, household: { phone: shared[0], ids: shared[1].sort() } };
}

let seq = 0;
/** The patient's message, through the inbound chain as the webhook hands it on: the opt-out handler first, then `later`. */
async function inbound(s: Setup, channel: 'sms' | 'email', from: string, body: string, subject = 'Reminders'): Promise<number> {
  seq += 1;
  const message: NormalizedInbound = {
    channel,
    from,
    to: channel === 'sms' ? PRACTICE_PHONE : PRACTICE_EMAIL,
    body,
    subject: channel === 'email' ? subject : null,
    media: [],
    provider_message_id: channel === 'sms' ? `sms_in_t${seq}` : `<in_t${seq}@example.com>`,
    received_at: new Date(clockMs).toISOString(),
  };
  const result = handleInbound(s.t.deps, message, [...INBOUND_HANDLERS, s.later]);
  await inboundIdle();
  tick();
  return result.conversation.id;
}

const sentTo = (s: Setup, channel: 'sms' | 'email', to: string) =>
  listMockMessages(s.m.ctx, { channel })
    .filter((x) => x.direction === 'outbound' && x.to === to)
    .sort((a, b) => a.seq - b.seq)
    .map((x) => x.body);
const optOutRow = (s: Setup, channel: Channel, address: string) =>
  s.db.prepare('SELECT * FROM channel_opt_outs WHERE channel = ? AND address = ?').get(channel, address) as { pms_pending: number } | undefined;

async function patientPrefs(s: Setup, ids: string[]): Promise<{ sms: boolean; email: boolean }[]> {
  const pms = s.t.deps.connectors.forRole('pms')!;
  const out = [];
  for (const id of ids) {
    const r = await pms.call('get_patient', { patient_id: id });
    if (!r.ok) throw new Error(r.code);
    out.push({ sms: r.value.patient.contact_prefs.sms, email: r.value.patient.contact_prefs.email });
  }
  return out;
}

describe('opt-outs', () => {
  it('STOP opts out, confirms once and stops the assistant handler', async () => {
    const s = await setup();
    expect(INBOUND_HANDLERS[0]).toBe(optOutHandler);
    const id = await inbound(s, 'sms', LONE_PHONE, 'STOP');
    expect(isOptedOut(s.db, 'sms', LONE_PHONE)).toBe(true);
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([UNSUBSCRIBED]);
    expect(s.later.calls).toBe(0);
    // The confirmation is in the thread, sent through the gate.
    const log = s.db.prepare('SELECT kind, author_kind, outcome FROM send_log WHERE conversation_id = ?').all(id);
    expect(log).toEqual([{ kind: 'reply', author_kind: 'system', outcome: 'sent' }]);

    // Whatever the case or the spaces; each opt-out confirms once. Workflows can no longer reach the number.
    await inbound(s, 'sms', LONE_PHONE, '  unsubscribe \n');
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([UNSUBSCRIBED, UNSUBSCRIBED]);
    expect(s.later.calls).toBe(0);
    const wf = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Time for a cleaning.' }, author: { kind: 'workflow', key: 'recall' }, kind: 'proactive', workflow: { key: 'recall', priority: 'recall' } });
    expect(wf).toMatchObject({ outcome: 'blocked', reason: 'opted_out' });

    // Spanish, and email: their own confirmations.
    await inbound(s, 'sms', '+16235550144', 'Baja');
    expect(sentTo(s, 'sms', '+16235550144')).toEqual([
      'Has cancelado los mensajes de texto de Atlantic Dental. Responde ALTA para volver a recibirlos. Para cambiar una cita, llama al (602) 555-0100.',
    ]);
    await inbound(s, 'email', EMAIL, 'STOP');
    expect(isOptedOut(s.db, 'email', EMAIL)).toBe(true);
    expect(isOptedOut(s.db, 'sms', EMAIL)).toBe(false);
    expect(sentTo(s, 'email', EMAIL)).toEqual(["You're unsubscribed from Atlantic Dental emails. Reply START to resubscribe. To change a visit, call (602) 555-0100."]);
    for (const [word, phone] of [['STOPALL', '+15205550151'], ['cancel', '+15205550152'], ['End', '+15205550153'], ['QUIT', '+15205550154']] as const) {
      await inbound(s, 'sms', phone, word);
      expect(isOptedOut(s.db, 'sms', phone), word).toBe(true);
    }
    expect(s.later.calls).toBe(0);
  });

  it('START opts back in', async () => {
    const s = await setup();
    await inbound(s, 'sms', LONE_PHONE, 'STOP');
    const id = await inbound(s, 'sms', LONE_PHONE, 'Start');
    expect(isOptedOut(s.db, 'sms', LONE_PHONE)).toBe(false);
    expect(optOutRow(s, 'sms', LONE_PHONE)).toBeUndefined();
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([UNSUBSCRIBED, RESUBSCRIBED]);
    expect(s.later.calls).toBe(0);
    // Workflows may write again (the next day: the confirmations were replies, and a proactive send is in the window).
    const wf = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Time for a cleaning.' }, author: { kind: 'workflow', key: 'recall' }, kind: 'proactive', workflow: { key: 'recall', priority: 'recall' } });
    expect(wf.outcome).toBe('sent');

    for (const word of ['UNSTOP', 'yes']) {
      await inbound(s, 'sms', LONE_PHONE, 'stop');
      await inbound(s, 'sms', LONE_PHONE, word);
      expect(isOptedOut(s.db, 'sms', LONE_PHONE), word).toBe(false);
    }
    await inbound(s, 'sms', LONE_PHONE, 'BAJA');
    await inbound(s, 'sms', LONE_PHONE, 'alta');
    expect(sentTo(s, 'sms', LONE_PHONE).at(-1)).toBe('Volverás a recibir los mensajes de texto de Atlantic Dental. Responde BAJA para cancelarlos.');
    expect(s.later.calls).toBe(0);
  });

  it('YES from an address that is not opted out passes on', async () => {
    const s = await setup();
    await inbound(s, 'sms', LONE_PHONE, 'YES');
    expect(isOptedOut(s.db, 'sms', LONE_PHONE)).toBe(false);
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([]);
    expect(s.later.calls).toBe(1);
    for (const word of ['START', 'unstop', 'Alta']) await inbound(s, 'sms', LONE_PHONE, word);
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([]);
    expect(s.later.calls).toBe(4);
    // Opted out on email is not opted out on SMS.
    await inbound(s, 'email', EMAIL, 'STOP');
    await inbound(s, 'sms', LONE_PHONE, 'yes');
    expect(s.later.calls).toBe(5);
  });

  it('the opt-out reaches Dentrix for every household member on that number', async () => {
    const s = await setup();
    const pms = s.t.deps.connectors.forRole('pms')!;
    const head = await pms.call('list_changes', { since: 0, limit: 1 });
    if (!head.ok) throw new Error(head.code);
    expect(await patientPrefs(s, s.household.ids)).toEqual(s.household.ids.map(() => ({ sms: true, email: expect.any(Boolean) })));

    await inbound(s, 'sms', s.household.phone, 'STOP');
    const changes = await pms.call('list_changes', { since: head.value.last_seq, kinds: ['patient'] });
    if (!changes.ok) throw new Error(changes.code);
    expect([...new Set(changes.value.changes.map((c) => c.patient_id))].sort()).toEqual(s.household.ids);
    expect((await patientPrefs(s, s.household.ids)).map((p) => p.sms)).toEqual(s.household.ids.map(() => false));
    expect(optOutRow(s, 'sms', s.household.phone)?.pms_pending).toBe(0);

    // START writes the preference back for each of them.
    await inbound(s, 'sms', s.household.phone, 'START');
    expect((await patientPrefs(s, s.household.ids)).map((p) => p.sms)).toEqual(s.household.ids.map(() => true));
  });

  it('with Dentrix down the opt-out is kept and retried', async () => {
    const s = await setup({ dentrix: false });
    expect(s.t.deps.connectors.forRole('pms')).toBeNull();
    await inbound(s, 'sms', s.household.phone, 'STOP');
    // Opted out and confirmed all the same; Dentrix is owed the write.
    expect(isOptedOut(s.db, 'sms', s.household.phone)).toBe(true);
    expect(sentTo(s, 'sms', s.household.phone)).toEqual([UNSUBSCRIBED]);
    expect(optOutRow(s, 'sms', s.household.phone)?.pms_pending).toBe(1);
    expect(await retryPendingOptOuts(s.t.deps)).toBe(0);
    expect(optOutRow(s, 'sms', s.household.phone)?.pms_pending).toBe(1);

    // Dentrix comes back: the retry writes every household member and clears the flag.
    expect(seedConnectorsFromEnv(s.db, s.env, key).created).toEqual(['pms']);
    s.t.deps.connectors.reload();
    expect(await retryPendingOptOuts(s.t.deps)).toBe(1);
    expect(optOutRow(s, 'sms', s.household.phone)?.pms_pending).toBe(0);
    expect((await patientPrefs(s, s.household.ids)).map((p) => p.sms)).toEqual(s.household.ids.map(() => false));
    expect(await retryPendingOptOuts(s.t.deps)).toBe(0);

    // The retry runs every 10 minutes.
    expect(OPT_OUT_RETRY_MS).toBe(10 * 60_000);
  });

  it('the background jobs retry a pending opt-out every 10 minutes', async () => {
    const s = await setup({ dentrix: false });
    await inbound(s, 'sms', s.household.phone, 'STOP');
    expect(optOutRow(s, 'sms', s.household.phone)?.pms_pending).toBe(1);
    // Only the jobs' timers are the test's to move; the mocks' HTTP and the waits below run on real time.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    // Tests never start APP_JOBS: none here.
    const jobs = createBackgroundJobs(s.t.deps, { appJobs: [] });
    jobs.start();
    /** Real time passes until `done` or the bound: the retry's Dentrix calls are real HTTP to the mocks. */
    const until = async (done: () => boolean, boundMs = 5_000): Promise<void> => {
      for (const start = Date.now(); !done() && Date.now() - start < boundMs; ) await new Promise((resolve) => setTimeout(resolve, 20));
    };
    try {
      expect(seedConnectorsFromEnv(s.db, s.env, key).created).toEqual(['pms']);
      s.t.deps.connectors.reload();
      // Not before the ten minutes are up.
      vi.advanceTimersByTime(OPT_OUT_RETRY_MS - 1);
      await until(() => false, 200);
      expect(optOutRow(s, 'sms', s.household.phone)?.pms_pending).toBe(1);
      // Then the retry writes every household member and clears the flag.
      vi.advanceTimersByTime(1);
      await until(() => optOutRow(s, 'sms', s.household.phone)?.pms_pending === 0);
      expect(optOutRow(s, 'sms', s.household.phone)?.pms_pending).toBe(0);
      expect((await patientPrefs(s, s.household.ids)).map((p) => p.sms)).toEqual(s.household.ids.map(() => false));
    } finally {
      await jobs.stop();
      vi.useRealTimers();
    }
  });

  it('STOP inside a sentence is not an opt-out', async () => {
    const s = await setup();
    for (const body of ["please don't stop the reminders", 'stop please', 'Stop texting me', 'Can I start on Friday?', 'STOP\nthe reminders please', '']) {
      await inbound(s, 'sms', LONE_PHONE, body);
    }
    expect(isOptedOut(s.db, 'sms', LONE_PHONE)).toBe(false);
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([]);
    expect(s.later.calls).toBe(6);
    // An email's word is read above its first blank line, and in its subject: below it, it is quoted or signed text.
    await inbound(s, 'email', EMAIL, 'Can we move it to Friday?\n\nSTOP', 'Re: Reminder');
    await inbound(s, 'email', EMAIL, 'Thanks', 'Re: Stop by on Friday');
    expect(isOptedOut(s.db, 'email', EMAIL)).toBe(false);
    expect(s.later.calls).toBe(8);
  });

  // FD-30 E3: the assistant's turn sends the 911 message, then records the opt-out; a row written here first would
  // block the 911 as opted_out.
  it('a keyword above an emergency writes nothing and passes on; a keyword above a signature still stops the chain', async () => {
    const s = await setup();
    for (const [phone, body] of [
      ['+16235550161', 'STOP\n\nmy face is swelling and I have a fever'],
      ['+16235550162', 'BAJA\n\nme sangra mucho y no para'],
    ] as const) {
      await inbound(s, 'sms', phone, body);
      expect.soft(optOutRow(s, 'sms', phone), body).toBeUndefined();
      expect.soft(sentTo(s, 'sms', phone), body).toEqual([]);
    }
    expect(s.later.calls).toBe(2);
    await inbound(s, 'sms', '+16235550163', 'STOP\n\nSent from my iPhone');
    expect(isOptedOut(s.db, 'sms', '+16235550163')).toBe(true);
    expect(sentTo(s, 'sms', '+16235550163')).toEqual([UNSUBSCRIBED]);
    expect(s.later.calls).toBe(2);
    // An opt-in above an emergency also writes nothing and passes on: the turn sends the 911, then records it.
    await inbound(s, 'sms', LONE_PHONE, 'STOP');
    await inbound(s, 'sms', LONE_PHONE, 'START\n\nmy face is swelling and I have a fever');
    expect(isOptedOut(s.db, 'sms', LONE_PHONE)).toBe(true);
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([UNSUBSCRIBED]);
    expect(s.later.calls).toBe(3);
  });

  it('an opt-out word counts with punctuation, symbols, invisible characters, inner spaces or a signature below it', async () => {
    const s = await setup();
    const sms = [
      'Stop.',
      'STOP!',
      '"STOP"',
      'unsubscribe.',
      '\uFF33\uFF34\uFF2F\uFF30', // full-width STOP
      'S\u200BTOP', // zero-width space inside
      'STOP\u200B',
      '\u200BSTOP',
      '\uFEFFstop\u00A0',
      'STOP ALL',
      'STOP 🛑',
      '🛑 STOP', // an emoji before the word: the start walk steps over its surrogate pair
      '~STOP~',
      'STOP!\t!', // white space between two padding characters stays padding
      'STOP\n\nSent from my iPhone',
      'REVOKE',
      'OptOut',
      'opt out',
      'Opt-Out!',
      'quit.',
    ];
    const phone = (i: number): string => `+152055501${String(60 + i)}`;
    for (const [i, body] of sms.entries()) {
      await inbound(s, 'sms', phone(i), body);
      expect(isOptedOut(s.db, 'sms', phone(i)), JSON.stringify(body)).toBe(true);
      expect(sentTo(s, 'sms', phone(i)), JSON.stringify(body)).toEqual([UNSUBSCRIBED]);
    }
    // Spanish, with its punctuation.
    await inbound(s, 'sms', '+15205550190', 'Baja.');
    expect(sentTo(s, 'sms', '+15205550190')[0]).toMatch(/^Has cancelado/);

    // Email: the first paragraph, above a quoted thread or a signature; or the subject, without its Re: and Fwd:.
    const mail: [string, string, string][] = [
      ['stop.one@example.com', 'STOP\n\nOn Tue, Atlantic Dental wrote:\n> Your cleaning is due', 'Re: Reminder'],
      ['stop.two@example.com', '', 'Unsubscribe'],
      ['stop.three@example.com', 'Thanks', 'RE: Fwd: stop'],
      ['stop.four@example.com', 'Unsubscribe\r\n\r\n--\r\nSent from my phone', 'Re: Reminder'],
      ['stop.five@example.com', 'Thanks', 'STOP!\u2028!'], // a line separator between two padding characters
    ];
    for (const [address, body, subject] of mail) {
      await inbound(s, 'email', address, body, subject);
      expect(isOptedOut(s.db, 'email', address), address).toBe(true);
      expect(sentTo(s, 'email', address), address).toHaveLength(1);
    }
    expect(s.later.calls).toBe(0);
  });

  it('an emoji with a variation selector after STOP still opts out', async () => {
    const s = await setup();
    // iOS sends ❤, ☝ and ⚠ as the symbol then U+FE0F; the astral selectors U+E0100–E01EF are padding too.
    const sms: [string, string][] = [
      ['+14805550148', 'STOP ❤\uFE0F'],
      ['+14805550149', '☝\uFE0F STOP'],
      ['+14805550150', 'STOP ⚠\uFE0E\u{E0100}'],
      // The far ends of both ranges, and an astral selector before the word.
      ['+14805550151', 'STOP\uFE00'],
      ['+14805550152', '☝\u{E01EF} STOP'],
    ];
    for (const [phone, body] of sms) {
      await inbound(s, 'sms', phone, body);
      expect(isOptedOut(s.db, 'sms', phone), JSON.stringify(body)).toBe(true);
      expect(sentTo(s, 'sms', phone), JSON.stringify(body)).toEqual([UNSUBSCRIBED]);
    }
    await inbound(s, 'email', 'heart.body@example.com', 'STOP ❤\uFE0F\n\nOdessa Brill', 'Re: Reminder');
    await inbound(s, 'email', 'heart.subject@example.com', 'Thanks', 'Unsubscribe ❤\uFE0F');
    for (const address of ['heart.body@example.com', 'heart.subject@example.com']) {
      expect(isOptedOut(s.db, 'email', address), address).toBe(true);
      expect(sentTo(s, 'email', address), address).toHaveLength(1);
    }
    expect(s.later.calls).toBe(0);
  });

  it('a combining mark or a selector inside the word is not padding', async () => {
    const s = await setup();
    // U+0336 strikes through the P it follows (it has no precomposed form, so NFKC keeps it); a selector between two
    // letters belongs to the word, so it does not join ST and OP into STOP.
    const sms: [string, string][] = [
      ['+14805550153', 'STOP\u0336'],
      ['+14805550154', 'ST\uFE0FOP'],
    ];
    for (const [phone, body] of sms) {
      await inbound(s, 'sms', phone, body);
      expect(isOptedOut(s.db, 'sms', phone), JSON.stringify(body)).toBe(false);
      expect(sentTo(s, 'sms', phone), JSON.stringify(body)).toEqual([]);
    }
    expect(s.later.calls).toBe(2);
  });

  it('a long first paragraph is checked in linear time', async () => {
    const s = await setup();
    // Letters around a run of punctuation: the trim of punctuation at the ends rescans the run from every start, so
    // without a length bound 25,000 characters take about 0.4 s and 100,000 about 6 s on the server's one event loop.
    const long = 'a' + '!'.repeat(24_998) + 'a';
    const shapes: [string, NormalizedInbound][] = [
      ['sms body', { channel: 'sms', from: LONE_PHONE, to: PRACTICE_PHONE, body: long, subject: null, media: [], provider_message_id: 'sms_in_long1', received_at: new Date(clockMs).toISOString() }],
      ['email subject', { channel: 'email', from: EMAIL, to: PRACTICE_EMAIL, body: 'hi', subject: long, media: [], provider_message_id: '<in_long2@example.com>', received_at: new Date(clockMs).toISOString() }],
    ];
    for (const [name, message] of shapes) {
      const result = recordInbound(s.db, { channel: message.channel, address: message.from, body: 'x', provider_message_id: message.provider_message_id });
      let best = Infinity;
      for (let i = 0; i < 5; i += 1) {
        const started = performance.now();
        expect(await optOutHandler.run(s.t.deps, message, result, new AbortController().signal), name).toBeUndefined();
        best = Math.min(best, performance.now() - started);
      }
      // The best of 5: load slows some runs, a defect slows every run. Soft: a slow body and a slow subject each show.
      expect.soft(best, name).toBeLessThan(150);
    }
    expect(isOptedOut(s.db, 'sms', LONE_PHONE)).toBe(false);
    expect(isOptedOut(s.db, 'email', EMAIL)).toBe(false);

    // An opt-out word with 250 KB of padding on its line: read, and in the same bound. An opt-out goes on to send a
    // confirmation and call Dentrix, HTTP the event loop serves other work during (a bare STOP's first takes 35 ms), so
    // the bound is on what the shapes above measure: the time the handler holds the event loop, until its first await.
    const pad = 250_000;
    const padded: [string, NormalizedInbound][] = [
      ['padded email body', { channel: 'email', from: 'pad.body@example.com', to: PRACTICE_EMAIL, body: `STOP${'\u00A0'.repeat(pad)}\n\nOdessa Brill`, subject: 'Re: Reminder', media: [], provider_message_id: '<in_long3@example.com>', received_at: new Date(clockMs).toISOString() }],
      ['dash rule', { channel: 'sms', from: '+14805550147', to: PRACTICE_PHONE, body: `STOP\n${'-'.repeat(pad)}\n\n`, subject: null, media: [], provider_message_id: 'sms_in_long4', received_at: new Date(clockMs).toISOString() }],
      ['padded email subject', { channel: 'email', from: 'pad.subject@example.com', to: PRACTICE_EMAIL, body: 'hi', subject: `STOP${'\u00A0'.repeat(pad)}`, media: [], provider_message_id: '<in_long5@example.com>', received_at: new Date(clockMs).toISOString() }],
    ];
    for (const [name, message] of padded) {
      const result = recordInbound(s.db, { channel: message.channel, address: message.from, body: 'x', provider_message_id: message.provider_message_id });
      let best = Infinity;
      for (let i = 0; i < 5; i += 1) {
        const started = performance.now();
        const run = optOutHandler.run(s.t.deps, message, result, new AbortController().signal);
        best = Math.min(best, performance.now() - started);
        expect(await run, name).toBe('stop');
      }
      // The best of 5: load slows some runs, a defect slows every run.
      expect.soft(best, name).toBeLessThan(150);
      expect(isOptedOut(s.db, message.channel, message.from), name).toBe(true);
    }
  });

  it('STOP padded past the guard on its line still opts out', async () => {
    const s = await setup();
    // The body: STOP, no-break spaces to the end of its line, a blank line, then a signature.
    await inbound(s, 'email', 'pad.one@example.com', `STOP${'\u00A0'.repeat(260)}\n\nOdessa Brill\nSent from my phone`, 'Re: Reminder');
    expect(isOptedOut(s.db, 'email', 'pad.one@example.com')).toBe(true);
    expect(sentTo(s, 'email', 'pad.one@example.com')).toHaveLength(1);
    // The subject: STOP and no-break spaces, above a body that is no word.
    await inbound(s, 'email', 'pad.two@example.com', 'Thanks', `STOP${'\u00A0'.repeat(300)}`);
    expect(isOptedOut(s.db, 'email', 'pad.two@example.com')).toBe(true);
    expect(sentTo(s, 'email', 'pad.two@example.com')).toHaveLength(1);
    expect(s.later.calls).toBe(0);
  });

  it('STOP above a long dash rule still opts out', async () => {
    const s = await setup();
    const body = `STOP\n${'-'.repeat(300)}\n\n`;
    await inbound(s, 'sms', '+14805550145', body);
    expect(isOptedOut(s.db, 'sms', '+14805550145')).toBe(true);
    expect(sentTo(s, 'sms', '+14805550145')).toEqual([UNSUBSCRIBED]);
    await inbound(s, 'email', 'dash.rule@example.com', body);
    expect(isOptedOut(s.db, 'email', 'dash.rule@example.com')).toBe(true);
    expect(s.later.calls).toBe(0);
  });

  it('a long sentence that ends in STOP is still not an opt-out', async () => {
    const s = await setup();
    const words = 'I keep getting these reminders and I would rather you called me instead because ';
    const sentence = `${words.repeat(4).slice(0, 300)}STOP`;
    expect(sentence.length).toBe(304);
    await inbound(s, 'sms', '+14805550146', sentence);
    await inbound(s, 'email', 'long.sentence@example.com', sentence, sentence);
    expect(isOptedOut(s.db, 'sms', '+14805550146')).toBe(false);
    expect(isOptedOut(s.db, 'email', 'long.sentence@example.com')).toBe(false);
    expect(sentTo(s, 'sms', '+14805550146')).toEqual([]);
    expect(s.later.calls).toBe(2);
  });

  it('an email whose body is an opt-in word and whose subject is an opt-out word stays opted out', async () => {
    const s = await setup();
    const unsubscribed = "You're unsubscribed from Atlantic Dental emails. Reply START to resubscribe. To change a visit, call (602) 555-0100.";
    await inbound(s, 'email', EMAIL, 'STOP');
    expect(isOptedOut(s.db, 'email', EMAIL)).toBe(true);
    // Both words in one message: the opt-out wins, whichever part it is in.
    await inbound(s, 'email', EMAIL, 'YES', 'STOP');
    expect(isOptedOut(s.db, 'email', EMAIL)).toBe(true);
    expect(sentTo(s, 'email', EMAIL)).toEqual([unsubscribed, unsubscribed]);
    expect(s.later.calls).toBe(0);
  });
});

// After STOP, the confirmation is the only message that answers it. Anything else waits for the patient to write again.
describe('replies to an opted-out address', () => {
  /** The SMS provider as the test directs it: pass, fail, or hold its answer until released. */
  function steerSms(s: Setup): { mode: 'pass' | 'fail' | 'hang'; release(): void } {
    const ctl = { mode: 'pass' as 'pass' | 'fail' | 'hang', release: () => {} };
    const real = s.t.deps.channels;
    s.t.deps.channels = {
      ...real,
      forChannel(c) {
        const p = real.forChannel(c);
        if (!p || c !== 'sms') return p;
        return {
          ...p,
          async send(to, content, opts, signal) {
            if (ctl.mode === 'fail') throw new ChannelError('unavailable');
            if (ctl.mode === 'hang') await new Promise<void>((resolve) => (ctl.release = resolve));
            return p.send(to, content, opts, signal);
          },
        };
      },
    };
    return ctl;
  }
  const assistantReply = (conversationId: number) => ({ conversationId, content: { body: 'Friday at 9 is open.' }, author: { kind: 'assistant' as const }, kind: 'reply' as const });

  it('after STOP, a reply is blocked while the confirmation is pending or after it failed, and a look-alike confirmation is too', async () => {
    const s = await setup();
    const sms = steerSms(s);

    // The confirmation failed: the STOP is still the patient's latest message, and a reply to it is blocked.
    sms.mode = 'fail';
    const failed = await inbound(s, 'sms', LONE_PHONE, 'STOP');
    expect(isOptedOut(s.db, 'sms', LONE_PHONE)).toBe(true);
    expect(s.db.prepare('SELECT outcome, reason FROM send_log WHERE conversation_id = ?').all(failed)).toEqual([{ outcome: 'failed', reason: 'unavailable' }]);
    sms.mode = 'pass';
    expect(await sendThroughGate(s.t.deps, assistantReply(failed))).toMatchObject({ outcome: 'blocked', reason: 'opted_out' });
    const staff = seedAgent(s.db, { first_name: 'Odile', last_name: 'Marsh', email: 'odile.marsh@example.com', whatsapp: '+16025550173' });
    expect(await sendThroughGate(s.t.deps, { ...assistantReply(failed), author: { kind: 'staff', id: staff.id } })).toMatchObject({ outcome: 'blocked', reason: 'opted_out' });
    // A request shaped like the confirmation, from outside the handler: no field of a request opens the exception.
    const lookAlike = { conversationId: failed, content: { body: UNSUBSCRIBED }, author: { kind: 'system' as const }, kind: 'reply' as const };
    expect(await sendThroughGate(s.t.deps, { ...lookAlike, client_ref: 'optout_999999' })).toMatchObject({ outcome: 'blocked', reason: 'opted_out' });
    expect(await sendThroughGate(s.t.deps, lookAlike)).toMatchObject({ outcome: 'blocked', reason: 'opted_out' });
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([]);

    // The confirmation still waiting on the provider: a reply is blocked meanwhile.
    sms.mode = 'hang';
    const message: NormalizedInbound = { channel: 'sms', from: '+16235550144', to: PRACTICE_PHONE, body: 'STOP', subject: null, media: [], provider_message_id: 'sms_in_hang1', received_at: new Date(clockMs).toISOString() };
    const result = recordInbound(s.db, { channel: 'sms', address: message.from, body: message.body, provider_message_id: message.provider_message_id });
    const run = optOutHandler.run(s.t.deps, message, result, new AbortController().signal);
    expect(s.db.prepare('SELECT outcome FROM send_log WHERE conversation_id = ?').pluck().all(result.conversation.id)).toEqual(['reserved']);
    sms.mode = 'pass';
    expect(await sendThroughGate(s.t.deps, assistantReply(result.conversation.id))).toMatchObject({ outcome: 'blocked', reason: 'opted_out' });
    sms.release();
    expect(await run).toBe('stop');
    expect(sentTo(s, 'sms', '+16235550144')).toEqual([UNSUBSCRIBED]);
    expect(await sendThroughGate(s.t.deps, assistantReply(result.conversation.id))).toMatchObject({ outcome: 'blocked', reason: 'opted_out' });
    expect(sentTo(s, 'sms', '+16235550144')).toEqual([UNSUBSCRIBED]);
  });

  it('the patient writes again after opting out, and that message is answered', async () => {
    const s = await setup();
    const id = await inbound(s, 'sms', LONE_PHONE, 'STOP');
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([UNSUBSCRIBED]);
    await inbound(s, 'sms', LONE_PHONE, 'Is Friday still open?');
    expect(s.later.calls).toBe(1);
    expect(outcomeOf(await sendThroughGate(s.t.deps, assistantReply(id)))).toBe('sent');
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([UNSUBSCRIBED, 'Friday at 9 is open.']);
    // One answer: the next is not a reply to anything new.
    expect(outcomeOf(await sendThroughGate(s.t.deps, assistantReply(id)))).toBe('blocked:opted_out');
  });

  it('a second STOP moves the opt-out time, so a reply to it is blocked', async () => {
    const s = await setup();
    const sms = steerSms(s);
    await inbound(s, 'sms', LONE_PHONE, 'STOP');
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([UNSUBSCRIBED]);
    // Already opted out, the patient sends STOP again and its confirmation fails: that STOP is still the patient's
    // latest message and is newer than the practice's last one, so only the opt-out time keeps a reply from answering it.
    sms.mode = 'fail';
    const id = await inbound(s, 'sms', LONE_PHONE, 'STOP');
    sms.mode = 'pass';
    expect(s.db.prepare('SELECT outcome FROM send_log WHERE conversation_id = ? ORDER BY id').pluck().all(id)).toEqual(['sent', 'failed']);
    expect(outcomeOf(await sendThroughGate(s.t.deps, assistantReply(id)))).toBe('blocked:opted_out');
    expect(sentTo(s, 'sms', LONE_PHONE)).toEqual([UNSUBSCRIBED]);
    expect(s.later.calls).toBe(0);
  });
});

const outcomeOf = (d: { outcome: string; reason?: string }): string => (d.outcome === 'blocked' ? `blocked:${d.reason}` : d.outcome);

// The handler takes its signal on to the Dentrix write: aborted, the write stops and stays owed.
describe('the handler signal', () => {
  it('an aborted handler leaves the Dentrix write pending', async () => {
    const s = await setup();
    const message: NormalizedInbound = { channel: 'sms', from: s.household.phone, to: PRACTICE_PHONE, body: 'STOP', subject: null, media: [], provider_message_id: 'sms_in_abort1', received_at: new Date(clockMs).toISOString() };
    const result = recordInbound(s.db, { channel: 'sms', address: message.from, body: message.body, provider_message_id: message.provider_message_id });
    tick();
    expect(await optOutHandler.run(s.t.deps, message, result, AbortSignal.abort())).toBe('stop');
    expect(isOptedOut(s.db, 'sms', s.household.phone)).toBe(true);
    expect(optOutRow(s, 'sms', s.household.phone)?.pms_pending).toBe(1);
    expect((await patientPrefs(s, s.household.ids)).map((p) => p.sms)).toEqual(s.household.ids.map(() => true));
  });
});

// FD-64: "stop calling" on a call. The row stops calls (the gate's dial rule reads it with the SMS one); Dentrix gets the
// phone preference for every patient on the number, with the same retry.
describe('a spoken opt-out', () => {
  async function phonePrefs(s: Setup, ids: string[]): Promise<boolean[]> {
    const pms = s.t.deps.connectors.forRole('pms')!;
    const out: boolean[] = [];
    for (const id of ids) {
      const r = await pms.call('get_patient', { patient_id: id });
      if (!r.ok) throw new Error(r.code);
      out.push(r.value.patient.contact_prefs.phone);
    }
    return out;
  }

  it("writes a voice opt-out and Dentrix's phone preference for the number, and leaves texts on", async () => {
    const s = await setup();
    expect(await phonePrefs(s, s.household.ids)).toEqual(s.household.ids.map(() => true));
    await recordSpokenOptOut(s.t.deps, s.household.phone);
    expect(isOptedOut(s.db, 'voice', s.household.phone)).toBe(true);
    expect(optOutRow(s, 'voice', s.household.phone)?.pms_pending).toBe(0);
    expect(await phonePrefs(s, s.household.ids)).toEqual(s.household.ids.map(() => false));
    // Texts stay on: nothing about SMS changed, here or in Dentrix.
    expect(isOptedOut(s.db, 'sms', s.household.phone)).toBe(false);
    expect((await patientPrefs(s, s.household.ids)).map((p) => p.sms)).toEqual(s.household.ids.map(() => true));
  });

  it('with Dentrix down it is kept and retried', async () => {
    const s = await setup({ dentrix: false });
    await recordSpokenOptOut(s.t.deps, s.household.phone);
    expect(optOutRow(s, 'voice', s.household.phone)?.pms_pending).toBe(1);
    expect(await retryPendingOptOuts(s.t.deps)).toBe(0);
    expect(seedConnectorsFromEnv(s.db, s.env, key).created).toEqual(['pms']);
    s.t.deps.connectors.reload();
    expect(await retryPendingOptOuts(s.t.deps)).toBe(1);
    expect(optOutRow(s, 'voice', s.household.phone)?.pms_pending).toBe(0);
    expect(await phonePrefs(s, s.household.ids)).toEqual(s.household.ids.map(() => false));
  });

  it('a second spoken STOP moves the voice opt-out time to the new one', async () => {
    const s = await setup();
    const at = (): string => s.db.prepare("SELECT opted_out_at FROM channel_opt_outs WHERE channel = 'voice' AND address = ?").pluck().get(s.household.phone) as string;
    await recordSpokenOptOut(s.t.deps, s.household.phone);
    const first = at();
    tick(60_000);
    await recordSpokenOptOut(s.t.deps, s.household.phone);
    expect(at()).toBe(new Date(Date.parse(first) + 60_000).toISOString());
  });
});
