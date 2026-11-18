import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, captureLogger, seedAgent, testEnv, TEST_SETTINGS_KEY, tmpDb, type TestApp, type TmpDb } from '../../test/helpers.js';
import { AI_REPLY_LIMIT } from './rules.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { createInfobipSmsProvider } from '../channels/infobipSms.js';
import type { FetchLike } from '../connectors/safeFetch.js';
import type { Channel, ConversationActor, GateDecision, GateRequest, MessageRow, OutreachPriority } from '../contracts.js';
import { fixedMessage } from '../assistant/guardrails/messages.js';
import { ConversationError, findOutboundByProviderId, getConversation, listMessages, recordInbound, recordOutbound, updateConversation } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import type { Logger } from '../deps.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { setClockForTests } from '../lib/clock.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createMessagingModule, listMockMessages } from '../mocks/messaging/module.js';
import { addToDemoAllowlist } from './allowlist.js';
import { batchCaps, conversationFor, gateIdle, outreachPaused, sendEmergencyMessage, sendThroughGate, setOutreachPaused } from './gate.js';
import { openWebRequest } from '../booking/webRequests.js';

const key = parseSettingsKey(TEST_SETTINGS_KEY);
const fastMessaging = createMessagingModule({ retryDelaysMs: [25, 25, 25, 25], pollMs: 10 });

// The practice's invented number and address, and fictional patients.
const PRACTICE_PHONE = '+16025550100';
const PRACTICE_EMAIL = 'frontdesk@example.com';
const PHONE = '+16025550142';
const PHONE_2 = '+14805550143';
const PHONE_3 = '+16235550144';
const EMAIL = 'wren.halloway@example.com';
const STAFF_NAME = 'Quillon';

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Tuesday 2026-11-10, 10:00 in Phoenix: inside the send window. */
const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00');

let clockMs = TUESDAY_10;
const tick = (ms = MINUTE): void => void (clockMs += ms);
const clockAt = (iso: string): void => void (clockMs = Date.parse(iso));

const open: { apps: TestApp[]; mocks: RunningMocks[]; tmps: TmpDb[] } = { apps: [], mocks: [], tmps: [] };
afterEach(async () => {
  for (const t of open.apps.splice(0)) await t.cleanup();
  for (const m of open.mocks.splice(0)) await m.close();
  for (const t of open.tmps.splice(0)) t.cleanup();
  setClockForTests(null);
});

interface Setup {
  t: TestApp;
  m: RunningMocks;
  db: Db;
  /** what the fake WhatsApp provider was asked to send */
  whatsapp: { to: string; body: string }[];
  staff: ConversationActor;
}

function addChannel(db: Db, channel: 'sms' | 'email', base: string, apiKey: string, webhookSecret: string): number {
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
  return view.id;
}

/**
 * The real app with FD-15's mock SMS and email channels on FD-13's in-process mock provider, and a fake WhatsApp
 * provider beside them (FD-22 makes WhatsApp a provider; until then the registry has none).
 */
async function setup(o: { log?: Logger } = {}): Promise<Setup> {
  clockMs = TUESDAY_10;
  setClockForTests(() => clockMs);
  const m = await startMocks({ modules: [fastMessaging] });
  open.mocks.push(m);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: m.url });
  const t = await buildTestApp({ env, ...(o.log ? { log: o.log } : {}) });
  open.apps.push(t);
  addChannel(t.db, 'sms', m.url, m.ctx.secret('MOCK_SMS_API_KEY'), m.ctx.secret('MOCK_SMS_WEBHOOK_SECRET'));
  addChannel(t.db, 'email', m.url, m.ctx.secret('MOCK_EMAIL_API_KEY'), m.ctx.secret('MOCK_EMAIL_WEBHOOK_SECRET'));
  t.deps.channels.reload();
  const whatsapp: { to: string; body: string }[] = [];
  t.deps.channels = withWhatsapp(t.deps.channels, whatsapp);
  const member = seedAgent(t.db, { first_name: STAFF_NAME, last_name: 'Varrow', email: 'quillon.varrow@example.com', whatsapp: '+16025550171' });
  return { t, m, db: t.db, whatsapp, staff: { kind: 'staff', id: member.id } };
}

function withWhatsapp(inner: ChannelRegistry, sent: { to: string; body: string }[]): ChannelRegistry {
  const wa: ChannelProvider = {
    channel: 'whatsapp',
    integrationId: 0,
    from: PRACTICE_PHONE,
    async send(to, content) {
      sent.push({ to, body: content.body });
      return { provider_message_id: `wa_${sent.length}` };
    },
  };
  return { forChannel: (c) => (c === 'whatsapp' ? wa : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

let inboundSeq = 0;
/** The patient writes in; the clock then moves a minute so the practice's answer is newer. */
function patientWrites(db: Db, channel: Channel, address: string, body = 'Can I move my cleaning?', subject: string | null = null): number {
  inboundSeq += 1;
  // The provider's id, as the webhook records it: an email's is its Message-ID, which threading reads.
  const providerId = channel === 'email' ? `<in${inboundSeq}.gate@example.com>` : `${channel}_in${inboundSeq}`;
  const id = recordInbound(db, { channel, address, body, subject, provider_message_id: providerId }).conversation.id;
  tick();
  return id;
}

const linked = (db: Db, channel: Channel, address: string, patientId: string | null): number =>
  conversationFor({ db }, { channel, address, patient_id: patientId }, { kind: 'system' }).conversation.id;

const workflowSend = (conversationId: number, key: string, priority: OutreachPriority, body = 'Time for your cleaning.'): GateRequest => ({
  conversationId,
  content: { body },
  author: { kind: 'workflow', key },
  kind: 'proactive',
  workflow: { key, priority },
});

const outcomeOf = (d: GateDecision): string => (d.outcome === 'blocked' ? `blocked:${d.reason}` : d.outcome === 'failed' ? `failed:${d.error}` : 'sent');

/**
 * The code a refused request throws, or undefined when it is not refused. A refusal is asserted as a value, so a
 * request that goes through fails on that assertion rather than on vitest's `rejects`, which the plant runner reads
 * as a broken plant.
 */
async function codeOf(send: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await send();
  } catch (e) {
    return e instanceof ConversationError ? e.code : `other:${e instanceof Error ? e.constructor.name : typeof e}`;
  }
  return undefined;
}

interface SendLogRow {
  id: number;
  client_ref: string | null;
  conversation_id: number | null;
  message_id: number | null;
  channel: string;
  patient_id: string | null;
  address_key: string;
  kind: string;
  author_kind: string;
  workflow_key: string | null;
  priority: string | null;
  outcome: string;
  reason: string | null;
  practice_day: string;
  at: string;
}
const sendLog = (db: Db): SendLogRow[] => db.prepare('SELECT * FROM send_log ORDER BY id').all() as SendLogRow[];
/** What the mock provider took, oldest first. */
const smsOut = (m: RunningMocks) => listMockMessages(m.ctx, { channel: 'sms' }).filter((x) => x.direction === 'outbound').sort((a, b) => a.seq - b.seq);
const emailOut = (m: RunningMocks) => listMockMessages(m.ctx, { channel: 'email' }).filter((x) => x.direction === 'outbound').sort((a, b) => a.seq - b.seq);
const outbound = (db: Db, conversationId: number): MessageRow[] => listMessages(db, conversationId).filter((x) => x.direction === 'out');

describe('the send gate', () => {
  it('a reply goes out and is recorded sent with the provider id', async () => {
    const s = await setup();
    const id = patientWrites(s.db, 'sms', PHONE);
    const d = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' });
    expect(outcomeOf(d)).toBe('sent');
    if (d.outcome !== 'sent') return;

    const provider = smsOut(s.m);
    expect(provider).toHaveLength(1);
    expect(provider[0]).toMatchObject({ to: PHONE, from: PRACTICE_PHONE, body: 'Friday at 9 is open.' });
    expect(d.message).toMatchObject({ conversation_id: id, direction: 'out', author_kind: 'staff', delivery: 'sent', provider_message_id: provider[0]!.id, body: 'Friday at 9 is open.' });
    expect(listMessages(s.db, id).at(-1)).toEqual(d.message);
    expect(findOutboundByProviderId(s.db, 'sms', provider[0]!.id)?.id).toBe(d.message.id);
    expect(getConversation(s.db, id)?.last_outbound_at).toBe(d.message.created_at);
    expect(sendLog(s.db)).toEqual([
      expect.objectContaining({ conversation_id: id, message_id: d.message.id, channel: 'sms', kind: 'reply', author_kind: 'staff', outcome: 'sent', reason: null, practice_day: '2026-11-10' }),
    ]);

    // An email reply joins the patient's thread: "Re:" their subject.
    const mail = patientWrites(s.db, 'email', EMAIL, 'Is Friday open?', 'Cleaning question');
    const e = await sendThroughGate(s.t.deps, { conversationId: mail, content: { body: 'Friday at 9 is open.' }, author: { kind: 'assistant' }, kind: 'reply' });
    expect(outcomeOf(e)).toBe('sent');
    expect(emailOut(s.m)).toEqual([expect.objectContaining({ to: EMAIL, from: PRACTICE_EMAIL, subject: 'Re: Cleaning question', body: 'Friday at 9 is open.' })]);
    expect(e.outcome === 'sent' && e.message.subject).toBe('Re: Cleaning question');
  });

  it('the provider id is stored before anything else is awaited', async () => {
    const s = await setup();
    const id = patientWrites(s.db, 'sms', PHONE);
    const real = s.t.deps.channels;
    const seen: (MessageRow | null)[] = [];
    // A provider whose answer is followed by a status as soon as the event loop turns: the message must be findable by
    // then, so FD-15's webhook never has to answer it 409.
    s.t.deps.channels = {
      ...real,
      forChannel(c) {
        const p = real.forChannel(c);
        if (!p) return null;
        return {
          ...p,
          async send(to, content, opts, signal) {
            const answer = await p.send(to, content, opts, signal);
            setImmediate(() => seen.push(findOutboundByProviderId(s.db, 'sms', answer.provider_message_id)));
            return answer;
          },
        };
      },
    };
    const d = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(outcomeOf(d)).toBe('sent');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ id: d.outcome === 'sent' ? d.message.id : -1, delivery: 'sent' });
  });

  it('a proactive message outside the window is blocked with the next window', async () => {
    const s = await setup();
    const id = linked(s.db, 'sms', PHONE, 'pat_w1');
    clockAt('2026-11-15T12:00:00-07:00'); // Sunday noon
    const d = await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall'));
    expect(d).toEqual({ outcome: 'blocked', reason: 'outside_window', message: null, next_window_at: new Date('2026-11-16T08:00:00-07:00').toISOString() });
    expect(smsOut(s.m)).toEqual([]);
    expect(outbound(s.db, id)).toEqual([]);
    expect(sendLog(s.db)).toEqual([expect.objectContaining({ outcome: 'blocked', reason: 'outside_window', kind: 'proactive', workflow_key: 'recall', priority: 'recall', message_id: null })]);

    // Friday 19:00 is past the window; Saturday's opens at 09:00. A staff member's first message waits too.
    clockAt('2026-11-13T19:00:00-07:00');
    const staff = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Your crown is ready.' }, author: s.staff, kind: 'proactive' });
    expect(staff).toMatchObject({ outcome: 'blocked', reason: 'outside_window', next_window_at: new Date('2026-11-14T09:00:00-07:00').toISOString() });
    // At the opening it goes.
    clockAt('2026-11-14T09:00:00-07:00');
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Your crown is ready.' }, author: s.staff, kind: 'proactive' }))).toBe('sent');
  });

  it('pausing outreach blocks proactive sends and never replies', async () => {
    const s = await setup();
    setOutreachPaused(s.db, true);
    const quiet = linked(s.db, 'sms', PHONE_2, 'pat_w2');
    expect(await sendThroughGate(s.t.deps, workflowSend(quiet, 'recall', 'recall'))).toEqual({ outcome: 'blocked', reason: 'paused', message: null, next_window_at: null });
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: quiet, content: { body: 'Hello' }, author: s.staff, kind: 'proactive' }))).toBe('blocked:paused');
    // A "reply" to nothing new is proactive, so it waits too.
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: quiet, content: { body: 'Hello' }, author: s.staff, kind: 'reply' }))).toBe('blocked:paused');

    // The patient's own new message is answered.
    const id = patientWrites(s.db, 'sms', PHONE);
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: { kind: 'assistant' }, kind: 'reply' }))).toBe('sent');
    expect(smsOut(s.m).map((x) => x.to)).toEqual([PHONE]);

    setOutreachPaused(s.db, false);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(quiet, 'recall', 'recall')))).toBe('sent');
  });

  it("a staff reply after the assistant's or the system's message is still a reply; after a person's own, it is proactive", async () => {
    const s = await setup();
    clockAt('2026-11-15T12:00:00-07:00'); // Sunday noon: outside the window, so only a reply goes
    const say = (conversationId: number, author: ConversationActor, kind: 'reply' | 'proactive', body: string): Promise<GateDecision> => {
      tick();
      return sendThroughGate(s.t.deps, { conversationId, content: { body }, author, kind });
    };
    const logOf = (d: GateDecision): SendLogRow | undefined => sendLog(s.db).find((r) => r.message_id === d.message?.id);

    // The assistant's holding message does not answer the patient for the staff member who follows it.
    const held = patientWrites(s.db, 'sms', PHONE, 'Why is my bill so high?');
    expect(outcomeOf(await say(held, { kind: 'assistant' }, 'reply', 'A person from Billing will answer you here.'))).toBe('sent');
    const answer = await say(held, s.staff, 'reply', 'The insurance part is still pending.');
    expect(outcomeOf(answer)).toBe('sent');
    expect(logOf(answer)).toMatchObject({ kind: 'reply', author_kind: 'staff', outcome: 'sent' });
    // The staff member's own answer does: a second message is proactive, and waits for the window.
    const again = await say(held, s.staff, 'reply', 'Anything else?');
    expect(outcomeOf(again)).toBe('blocked:outside_window');
    expect(logOf(again)).toMatchObject({ kind: 'proactive', outcome: 'blocked', reason: 'outside_window' });

    // Nor does the system's.
    const sys = patientWrites(s.db, 'sms', PHONE_2, 'Can I text you on WhatsApp?');
    expect(outcomeOf(await say(sys, { kind: 'system' }, 'reply', 'Please send us a text message instead.'))).toBe('sent');
    expect(outcomeOf(await say(sys, s.staff, 'reply', 'We will set it up on Monday.'))).toBe('sent');

    // A person's message that never reached the patient does not answer them.
    const blocked = patientWrites(s.db, 'sms', PHONE_3, 'Is my crown ready?');
    expect(outcomeOf(await say(blocked, s.staff, 'proactive', 'Your crown is ready.'))).toBe('blocked:outside_window');
    expect(outbound(s.db, blocked).map((x) => [x.author_kind, x.delivery])).toEqual([['staff', 'blocked']]);
    expect(outcomeOf(await say(blocked, s.staff, 'reply', 'Yes, it is ready.'))).toBe('sent');
    expect(smsOut(s.m).map((x) => x.to)).toEqual([PHONE, PHONE, PHONE_2, PHONE_2, PHONE_3]);
  });

  it("an assistant reply after a workflow's or the system's message is still a reply; after a person's or the assistant's own, it is proactive", async () => {
    const s = await setup();
    // Tuesday 10:00, inside the window: a proactive send goes too, so the kind is read from send_log.
    const kindOf = (d: GateDecision): string | undefined => sendLog(s.db).find((r) => r.message_id === d.message?.id)?.kind;
    const say = async (conversationId: number, author: ConversationActor, body: string): Promise<GateDecision> => {
      tick();
      const d = await sendThroughGate(s.t.deps, { conversationId, content: { body }, author, kind: 'reply' });
      expect(outcomeOf(d), body).toBe('sent');
      return d;
    };
    const assistant: ConversationActor = { kind: 'assistant' };

    // A waitlist offer reached the patient after their message: it does not answer them. The offer took the patient's
    // one proactive message of the day, so a proactive answer would be held by the daily cap.
    const offered = linked(s.db, 'sms', PHONE, 'pat_r3a');
    patientWrites(s.db, 'sms', PHONE, 'How much is a crown?');
    tick();
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(offered, 'waitlist', 'waitlist_offer', 'A cleaning opened Thursday at 9:00 AM. Reply YES to take it.')))).toBe('sent');
    expect(kindOf(await say(offered, assistant, 'Billing will call you about the crown.'))).toBe('reply');

    // Nor does the system's (an opt-in confirmation).
    const confirmed = patientWrites(s.db, 'sms', PHONE_2, 'START');
    await say(confirmed, { kind: 'system' }, "You're resubscribed to our texts. Reply STOP to unsubscribe.");
    expect(kindOf(await say(confirmed, assistant, 'Welcome back.'))).toBe('reply');

    // A person's message does: the assistant's next one is proactive.
    const answered = patientWrites(s.db, 'sms', PHONE_3, 'Is my crown ready?');
    await say(answered, s.staff, 'Yes, it is ready.');
    expect(kindOf(await say(answered, assistant, 'Anything else?'))).toBe('proactive');

    // So does the assistant's own earlier answer.
    const twice = patientWrites(s.db, 'email', EMAIL, 'Is Friday open?', 'Cleaning question');
    expect(kindOf(await say(twice, assistant, 'Friday at 9 is open.'))).toBe('reply');
    expect(kindOf(await say(twice, assistant, 'And Friday at 10.'))).toBe('proactive');
  });

  it('an unexpected kill-switch or batch-cap value fails closed', async () => {
    const s = await setup();
    const id = linked(s.db, 'sms', PHONE, 'pat_fc1');
    const setRaw = (key: string, value: string | null): void => {
      if (value === null) s.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
      else s.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
    };
    // Only false lets outreach run: any other value, or none, is paused.
    for (const value of ['true', '1', '"true"', 'TRUE', 'garbage', 'null', '"false"', '0', '', null]) {
      setRaw('outreach_paused', value);
      expect(outreachPaused(s.db), String(value)).toBe(true);
      expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall'))), String(value)).toBe('blocked:paused');
    }
    setRaw('outreach_paused', 'false');
    expect(outreachPaused(s.db)).toBe(false);

    // A cap entry that is not a whole number of zero or more is 0; a setting that is not a map holds every workflow.
    for (const value of ['{"recall":"0"}', '{"recall":"50"}', '{"recall":-1}', '{"recall":1.5}', '{"recall":null}', '[50]', 'garbage', '"50"', 'null']) {
      setRaw('outreach_batch_caps', value);
      expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall'))), value).toBe('blocked:batch_cap');
    }
    setRaw('outreach_batch_caps', '{"recall":"0","balance":3}');
    expect(batchCaps(s.db)).toEqual({ recall: 0, balance: 3 });
    // Another workflow's entry leaves recall at its default.
    setRaw('outreach_batch_caps', '{"balance":0}');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall')))).toBe('sent');
    expect(smsOut(s.m)).toHaveLength(1);
  });

  it('opted-out addresses get replies only', async () => {
    const s = await setup();
    const id = linked(s.db, 'sms', PHONE, 'pat_w3');
    s.db.prepare('INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES (?, ?, ?)').run('sms', PHONE, new Date(clockMs).toISOString());
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall')))).toBe('blocked:opted_out');
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Hello' }, author: s.staff, kind: 'proactive' }))).toBe('blocked:opted_out');
    expect(smsOut(s.m)).toEqual([]);

    // The patient writes again, after the opt-out: that one message is answered.
    tick();
    patientWrites(s.db, 'sms', PHONE);
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' }))).toBe('sent');
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'And bring your card.' }, author: s.staff, kind: 'reply' }))).toBe('blocked:opted_out');

    // The opt-out is the channel's and the address's: the same patient's email is still open.
    const mail = linked(s.db, 'email', EMAIL, 'pat_w3');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(mail, 'recall', 'recall')))).toBe('sent');
  });

  it('daily, weekly and batch caps count across workflows and channels', async () => {
    const s = await setup();
    const sms = linked(s.db, 'sms', PHONE, 'pat_cap1');
    const mail = linked(s.db, 'email', EMAIL, 'pat_cap1');
    // Tuesday: one message a day, whichever workflow or channel takes it.
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(sms, 'recall', 'recall')))).toBe('sent');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(mail, 'balance', 'balance')))).toBe('blocked:daily_cap');
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: mail, content: { body: 'Hello' }, author: s.staff, kind: 'proactive' }))).toBe('blocked:daily_cap');
    // Wednesday and Thursday: the second and third of the week.
    tick(DAY);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(mail, 'balance', 'balance')))).toBe('sent');
    tick(DAY);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(sms, 'treatment', 'treatment')))).toBe('sent');
    // Friday: three in the last seven practice days.
    tick(DAY);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(sms, 'recall', 'recall')))).toBe('blocked:weekly_cap');
    // Next Tuesday: the first Tuesday has left the seven days; blocked sends never counted.
    tick(4 * DAY);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(sms, 'recall', 'recall')))).toBe('sent');
    expect(smsOut(s.m)).toHaveLength(3);
    expect(emailOut(s.m)).toHaveLength(1);

    // A thread with no patient linked is capped by its address.
    const unknown = linked(s.db, 'sms', PHONE_3, null);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(unknown, 'reactivation', 'reactivation')))).toBe('sent');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(unknown, 'recall', 'recall')))).toBe('blocked:daily_cap');

    // A workflow's batch cap: two a day for recall, counted across its patients and channels.
    s.db.prepare("UPDATE settings SET value = ? WHERE key = 'outreach_batch_caps'").run(JSON.stringify({ recall: 2 }));
    tick(DAY);
    const a = linked(s.db, 'sms', PHONE_2, 'pat_cap2');
    const b = linked(s.db, 'email', 'tamsin.orr@example.com', 'pat_cap3');
    const c = linked(s.db, 'sms', '+15205550145', 'pat_cap4');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(a, 'recall', 'recall')))).toBe('sent');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(b, 'recall', 'recall')))).toBe('sent');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(c, 'recall', 'recall')))).toBe('blocked:batch_cap');
    // Another workflow keeps its default of 50.
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(c, 'balance', 'balance')))).toBe('sent');
  });

  it("a thread linked to a patient after a send still counts that send in the patient's caps", async () => {
    const s = await setup();
    // Sent to a number no patient was linked to yet; then the front desk links it.
    const sms = linked(s.db, 'sms', PHONE, null);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(sms, 'reactivation', 'reactivation')))).toBe('sent');
    updateConversation(s.db, sms, { patient_id: 'pat_late1' }, s.staff);
    // The same patient's email, the same day: the day is taken.
    const mail = linked(s.db, 'email', EMAIL, 'pat_late1');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(mail, 'recall', 'recall')))).toBe('blocked:daily_cap');
    // And the week: two more days, then a fourth message is one too many.
    tick(DAY);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(mail, 'recall', 'recall')))).toBe('sent');
    tick(DAY);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(mail, 'recall', 'recall')))).toBe('sent');
    tick(DAY);
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(mail, 'recall', 'recall')))).toBe('blocked:weekly_cap');
    expect(emailOut(s.m)).toHaveLength(2);
  });

  it('two sends at once cannot both take the last daily slot', async () => {
    const tmp = tmpDb();
    open.tmps.push(tmp);
    const rounds = 150;
    const ids: number[] = [];
    clockMs = TUESDAY_10;
    setClockForTests(() => clockMs);
    // Fictional numbers: 55501xx in 602, then in 480.
    const phone = (i: number): string => `+1${i < 100 ? '602' : '480'}55501${String(i % 100).padStart(2, '0')}`;
    for (let i = 0; i < rounds; i++) ids.push(linked(tmp.db, 'sms', phone(i), `pat_race${i}`));
    // More rounds than the default batch cap: only the daily cap may hold a send back.
    tmp.db.prepare("UPDATE settings SET value = ? WHERE key = 'outreach_batch_caps'").run(JSON.stringify({ recall: 1000, balance: 1000 }));
    // Two connections, each in its own thread, start in the same instant and send to the same patients in turn.
    const outcomes = await raceWorkers(tmp.file, ids, TUESDAY_10);
    expect(outcomes.flatMap((o) => o.errors)).toEqual([]);
    const rows = tmp.db.prepare("SELECT patient_id, outcome, reason FROM send_log WHERE outcome != 'blocked'").all() as { patient_id: string }[];
    const perPatient = new Map<string, number>();
    for (const r of rows) perPatient.set(r.patient_id, (perPatient.get(r.patient_id) ?? 0) + 1);
    expect([...perPatient.values()].filter((n) => n > 1)).toEqual([]);
    expect(rows).toHaveLength(rounds);
    const blocked = tmp.db.prepare("SELECT reason, COUNT(*) AS n FROM send_log WHERE outcome = 'blocked' GROUP BY reason").all();
    expect(blocked).toEqual([{ reason: 'daily_cap', n: rounds }]);
    expect(outcomes.reduce((n, o) => n + o.sent, 0)).toBe(rounds);
  }, 60_000);

  it('the same client_ref from two connections at once is one send, and never an error', async () => {
    const tmp = tmpDb();
    open.tmps.push(tmp);
    const rounds = 100;
    clockMs = TUESDAY_10;
    setClockForTests(() => clockMs);
    const ids: number[] = [];
    for (let i = 0; i < rounds; i++) ids.push(linked(tmp.db, 'sms', `+1602555${String(100 + i).padStart(4, '0')}`, `pat_key${i}`));
    tmp.db.prepare("UPDATE settings SET value = ? WHERE key = 'outreach_batch_caps'").run(JSON.stringify({ recall: 1000, balance: 1000 }));
    // Both connections decide each conversation's send at the same moment, with the same key.
    const outcomes = await raceWorkers(tmp.file, ids, TUESDAY_10, { sameKey: true });
    expect(outcomes.flatMap((o) => o.thrown)).toEqual([]);
    expect(outcomes.reduce((n, o) => n + o.provider, 0)).toBe(rounds);
    // One send_log row per key, and one message per conversation.
    expect(tmp.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(rounds);
    const twice = tmp.db.prepare("SELECT conversation_id FROM conversation_messages WHERE direction = 'out' GROUP BY conversation_id HAVING COUNT(*) > 1").all();
    expect(twice).toEqual([]);
  }, 60_000);

  it('a client_ref used on another conversation is refused and sends nothing', async () => {
    const s = await setup();
    const a = patientWrites(s.db, 'sms', PHONE);
    const b = patientWrites(s.db, 'sms', PHONE_2);
    const req: GateRequest = { conversationId: a, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply', client_ref: 'inbox:shared1' };
    expect(outcomeOf(await sendThroughGate(s.t.deps, req))).toBe('sent');
    const before = { log: sendLog(s.db), sms: smsOut(s.m).length };
    expect(await codeOf(() => sendThroughGate(s.t.deps, { ...req, conversationId: b }))).toBe('invalid_input');
    // Still in flight, too: the key names the first conversation's send.
    const c = patientWrites(s.db, 'sms', PHONE_3);
    const flying = sendThroughGate(s.t.deps, { ...req, conversationId: c, client_ref: 'inbox:shared2' });
    expect(await codeOf(() => sendThroughGate(s.t.deps, { ...req, client_ref: 'inbox:shared2' }))).toBe('invalid_input');
    expect(outcomeOf(await flying)).toBe('sent');
    expect(sendLog(s.db).filter((r) => r.conversation_id !== c)).toEqual(before.log);
    expect(outbound(s.db, b)).toEqual([]);
    expect(smsOut(s.m).map((x) => x.to)).toEqual([PHONE, PHONE_3]);
  });

  it('the twenty-first assistant message in a conversation is blocked, and a staff message resets the count', async () => {
    const s = await setup();
    const assistantTurns = async (id: number, n: number): Promise<string[]> => {
      const got: string[] = [];
      for (let i = 0; i < n; i++) {
        patientWrites(s.db, 'sms', PHONE, `question ${i}`);
        got.push(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: `answer ${i}` }, author: { kind: 'assistant' }, kind: 'reply' })));
        tick();
      }
      return got;
    };
    const id = patientWrites(s.db, 'sms', PHONE);
    expect(await assistantTurns(id, AI_REPLY_LIMIT)).toEqual(Array(AI_REPLY_LIMIT).fill('sent'));
    const capped = await assistantTurns(id, 1);
    expect(capped).toEqual(['blocked:reply_cap']);
    // The thread shows the refused message.
    expect(outbound(s.db, id).at(-1)).toMatchObject({ author_kind: 'assistant', delivery: 'blocked', body: 'answer 0' });

    // A staff message resets the count.
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Robin here.' }, author: s.staff, kind: 'reply' }))).toBe('sent');
    expect(await assistantTurns(id, AI_REPLY_LIMIT)).toEqual(Array(AI_REPLY_LIMIT).fill('sent'));
    expect(await assistantTurns(id, 1)).toEqual(['blocked:reply_cap']);

    // So does reopening the conversation.
    updateConversation(s.db, id, { status: 'resolved' }, s.staff);
    tick();
    expect(await assistantTurns(id, 1)).toEqual(['sent']);
  }, 60_000);

  it("the gate's emergency message is a reply after a newer practice message, and past the reply cap", async () => {
    const s = await setup();
    const logOf = (d: GateDecision): SendLogRow | undefined => sendLog(s.db).find((r) => r.message_id === d.message?.id);
    const assistantReply = (conversationId: number, body: string): Promise<GateDecision> =>
      sendThroughGate(s.t.deps, { conversationId, content: { body }, author: { kind: 'assistant' }, kind: 'reply' });

    // Sunday noon, outside the window. A staff member wrote after the patient's message, so an assistant reply is
    // proactive and waits for Monday; the 911 still goes, as a reply, in the gate's own text.
    clockAt('2026-11-15T12:00:00-07:00');
    const id = patientWrites(s.db, 'sms', PHONE, 'My face is swelling and I have a fever');
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Calling you now.' }, author: s.staff, kind: 'reply' }))).toBe('sent');
    tick();
    expect(outcomeOf(await assistantReply(id, 'Please call 911.'))).toBe('blocked:outside_window');
    const d = await sendEmergencyMessage(s.t.deps, id, 'en', 'assistant_7_1');
    expect(outcomeOf(d)).toBe('sent');
    expect(d.message).toMatchObject({ author_kind: 'assistant', direction: 'out', delivery: 'sent', body: fixedMessage('emergency_911', 'en', { humanName: '' }) });
    expect(logOf(d)).toMatchObject({ client_ref: 'assistant_7_1', kind: 'reply', author_kind: 'assistant', outcome: 'sent' });
    expect(smsOut(s.m).map((x) => x.body)).toEqual(['Calling you now.', fixedMessage('emergency_911', 'en', { humanName: '' })]);
    // Its client_ref is an idempotency key as any other: a repeat sends nothing.
    expect(await sendEmergencyMessage(s.t.deps, id, 'en', 'assistant_7_1')).toEqual(d);
    expect(smsOut(s.m)).toHaveLength(2);

    // Tuesday: a conversation whose assistant already sent its 20 messages. A reply is capped; the 911 is not, and in
    // Spanish it is the Spanish text.
    clockAt('2026-11-17T10:00:00-07:00');
    const capped = patientWrites(s.db, 'sms', PHONE_2, 'Hola');
    for (let i = 0; i < AI_REPLY_LIMIT; i += 1) recordOutbound(s.db, capped, { body: `Respuesta ${i + 1}.`, author: { kind: 'assistant' }, delivery: 'sent' });
    patientWrites(s.db, 'sms', PHONE_2, 'me sangra mucho y no para');
    expect(outcomeOf(await assistantReply(capped, 'Llame al 911.'))).toBe('blocked:reply_cap');
    const es = await sendEmergencyMessage(s.t.deps, capped, 'es');
    expect(outcomeOf(es)).toBe('sent');
    expect(es.message?.body).toBe(fixedMessage('emergency_911', 'es', { humanName: '' }));
    expect(logOf(es)).toMatchObject({ kind: 'reply', author_kind: 'assistant', outcome: 'sent' });
    // It is the assistant's message: the replies after it are still capped.
    patientWrites(s.db, 'sms', PHONE_2, 'Gracias');
    expect(outcomeOf(await assistantReply(capped, 'De nada.'))).toBe('blocked:reply_cap');
  });

  it("the gate's emergency message still keeps rules 1, 2 and 4, and a stale one is proactive", async () => {
    const s = await setup();
    const logOf = (d: GateDecision): SendLogRow | undefined => sendLog(s.db).find((r) => r.message_id === d.message?.id);

    // 1. An address that is not one: nothing to send to.
    const bad = patientWrites(s.db, 'sms', PHONE, 'my face is swelling and I have a fever');
    s.db.prepare("UPDATE conversations SET address = 'not-a-number' WHERE id = ?").run(bad);
    expect(outcomeOf(await sendEmergencyMessage(s.t.deps, bad, 'en'))).toBe('blocked:invalid_address');
    // 2. Fictional data never reaches a WhatsApp number off the demo allowlist.
    const wa = patientWrites(s.db, 'whatsapp', PHONE_2, 'my face is swelling and I have a fever');
    expect(outcomeOf(await sendEmergencyMessage(s.t.deps, wa, 'en'))).toBe('blocked:not_allowlisted');
    expect(s.whatsapp).toEqual([]);
    // 4. Opted out after the patient's message: nothing goes until they write again.
    const out = patientWrites(s.db, 'sms', PHONE_3, 'my face is swelling and I have a fever');
    s.db.prepare('INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES (?, ?, ?)').run('sms', PHONE_3, new Date(clockMs).toISOString());
    expect(outcomeOf(await sendEmergencyMessage(s.t.deps, out, 'en'))).toBe('blocked:opted_out');
    tick();
    patientWrites(s.db, 'sms', PHONE_3, 'please help');
    expect(outcomeOf(await sendEmergencyMessage(s.t.deps, out, 'en'))).toBe('sent');

    // The patient's message is 25 hours old on a Sunday: no longer a reply, so the window holds it.
    clockAt('2026-11-14T11:00:00-07:00');
    const stale = patientWrites(s.db, 'email', EMAIL, 'my face is swelling and I have a fever', 'Swelling');
    clockAt('2026-11-15T12:00:00-07:00');
    const d = await sendEmergencyMessage(s.t.deps, stale, 'en');
    expect(d).toMatchObject({ outcome: 'blocked', reason: 'outside_window', next_window_at: new Date('2026-11-16T08:00:00-07:00').toISOString() });
    expect(logOf(d)).toMatchObject({ kind: 'proactive', author_kind: 'assistant', outcome: 'blocked' });
    expect(emailOut(s.m)).toEqual([]);
    expect(smsOut(s.m).map((x) => x.to)).toEqual([PHONE_3]);
  });

  it('no request can ask for the emergency exception', async () => {
    const s = await setup();
    const id = patientWrites(s.db, 'sms', PHONE, 'Hello');
    for (let i = 0; i < AI_REPLY_LIMIT; i += 1) recordOutbound(s.db, id, { body: `Earlier answer ${i + 1}.`, author: { kind: 'assistant' }, delivery: 'sent' });
    patientWrites(s.db, 'sms', PHONE, 'my face is swelling and I have a fever');
    // The 911's exact text, as the assistant's reply, with every field a caller might try: still capped.
    const req = { conversationId: id, content: { body: fixedMessage('emergency_911', 'en', { humanName: '' }) }, author: { kind: 'assistant' }, kind: 'reply' } as const;
    const tries: [string, GateRequest][] = [
      ['plain', req],
      ['an emergency field', { ...req, emergency: true } as GateRequest],
      ['an exception field', { ...req, exception: 'emergency' } as GateRequest],
    ];
    for (const [name, r] of tries) expect(outcomeOf(await sendThroughGate(s.t.deps, r)), name).toBe('blocked:reply_cap');
    expect(smsOut(s.m)).toEqual([]);
  });

  it('in fictional mode a WhatsApp send to a number off the allowlist is blocked, replies too', async () => {
    const s = await setup();
    expect(s.t.deps.env.DATA_MODE).toBe('fictional');
    const id = patientWrites(s.db, 'whatsapp', PHONE);
    const reply = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: { kind: 'assistant' }, kind: 'reply' });
    expect(reply).toMatchObject({ outcome: 'blocked', reason: 'not_allowlisted', next_window_at: null, message: { delivery: 'blocked' } });
    const other = linked(s.db, 'whatsapp', PHONE_2, 'pat_wa2');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(other, 'recall', 'recall')))).toBe('blocked:not_allowlisted');
    expect(s.whatsapp).toEqual([]);

    // On the allowlist the same number is answered; SMS never needed it.
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    patientWrites(s.db, 'whatsapp', PHONE);
    expect(outcomeOf(await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: { kind: 'assistant' }, kind: 'reply' }))).toBe('sent');
    expect(s.whatsapp).toEqual([{ to: PHONE, body: 'Friday at 9 is open.' }]);
    const sms = linked(s.db, 'sms', PHONE_2, 'pat_wa2');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(sms, 'recall', 'recall')))).toBe('sent');
  });

  it('a repeated client_ref sends nothing and returns the first decision', async () => {
    const s = await setup();
    const id = patientWrites(s.db, 'sms', PHONE);
    const req: GateRequest = { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply', client_ref: 'inbox:7f3a9c' };
    const first = await sendThroughGate(s.t.deps, req);
    expect(outcomeOf(first)).toBe('sent');
    tick();
    const again = await sendThroughGate(s.t.deps, { ...req, content: { body: 'Something else' } });
    expect(again).toEqual(first);
    expect(smsOut(s.m)).toHaveLength(1);
    expect(sendLog(s.db)).toHaveLength(1);
    expect(outbound(s.db, id)).toHaveLength(1);

    // Two at once with the same key: one send.
    patientWrites(s.db, 'sms', PHONE);
    const twin: GateRequest = { ...req, client_ref: 'inbox:9b21e0' };
    const [x, y] = await Promise.all([sendThroughGate(s.t.deps, twin), sendThroughGate(s.t.deps, twin)]);
    expect(outcomeOf(x)).toBe('sent');
    expect(y).toEqual(x);
    expect(smsOut(s.m)).toHaveLength(2);

    // A block is a decision too: repeated after the pause ends, it is still the block, and the thread shows it once.
    setOutreachPaused(s.db, true);
    const quiet: GateRequest = { conversationId: id, content: { body: 'Hello' }, author: s.staff, kind: 'proactive', client_ref: 'prop:41' };
    const blocked = await sendThroughGate(s.t.deps, quiet);
    expect(outcomeOf(blocked)).toBe('blocked:paused');
    setOutreachPaused(s.db, false);
    expect(await sendThroughGate(s.t.deps, quiet)).toEqual(blocked);
    expect(outbound(s.db, id).filter((x) => x.delivery === 'blocked')).toHaveLength(1);
    expect(smsOut(s.m)).toHaveLength(2);
  });

  it('a provider failure is recorded failed', async () => {
    const s = await setup();
    // The provider refuses the key: every send is unauthorized.
    const smsId = s.db.prepare("SELECT id FROM integrations WHERE role = 'sms'").pluck().get() as number;
    setSecret(s.db, key, smsId, 'api_key', 'not-the-key-0123456789abcdef');
    s.t.deps.channels.reload();
    const id = patientWrites(s.db, 'sms', PHONE);
    const before = getConversation(s.db, id)!.last_outbound_at;
    const d = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' });
    expect(d).toMatchObject({ outcome: 'failed', error: 'unauthorized', message: { delivery: 'failed', provider_message_id: null } });
    expect(outbound(s.db, id)).toEqual([expect.objectContaining({ delivery: 'failed' })]);
    expect(getConversation(s.db, id)!.last_outbound_at).toBe(before);
    expect(sendLog(s.db)).toEqual([expect.objectContaining({ outcome: 'failed', reason: 'unauthorized', kind: 'reply' })]);

    // A failed proactive send still takes the patient's day.
    const other = linked(s.db, 'sms', PHONE_2, 'pat_f1');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(other, 'recall', 'recall')))).toBe('failed:unauthorized');
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(other, 'balance', 'balance')))).toBe('blocked:daily_cap');
  });

  it('a blocked workflow message is in send_log only; a blocked staff message shows in the thread', async () => {
    const s = await setup();
    setOutreachPaused(s.db, true);
    const id = linked(s.db, 'sms', PHONE, 'pat_b1');
    const wf = await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall'));
    expect(wf).toEqual({ outcome: 'blocked', reason: 'paused', message: null, next_window_at: null });
    expect(listMessages(s.db, id)).toEqual([]);

    const staff = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Your crown is ready.' }, author: s.staff, kind: 'proactive' });
    expect(staff).toMatchObject({ outcome: 'blocked', reason: 'paused', message: { author_kind: 'staff', delivery: 'blocked', body: 'Your crown is ready.' } });
    expect(listMessages(s.db, id)).toEqual([staff.outcome === 'blocked' ? staff.message : null]);
    expect(sendLog(s.db)).toEqual([
      expect.objectContaining({ author_kind: 'workflow', outcome: 'blocked', reason: 'paused', message_id: null }),
      expect.objectContaining({ author_kind: 'staff', outcome: 'blocked', reason: 'paused', message_id: staff.outcome === 'blocked' ? staff.message?.id : -1 }),
    ]);
    expect(smsOut(s.m)).toEqual([]);
  });

  it('logs and send_log hold no address, content or name', async () => {
    const captured = captureLogger();
    captured.log.level = 'debug';
    const s = await setup({ log: captured.log });
    const id = patientWrites(s.db, 'sms', PHONE, 'Please call me back');
    await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Quillon will call you at four.' }, author: s.staff, kind: 'reply' });
    const mail = patientWrites(s.db, 'email', EMAIL, 'Is Friday open?', 'Cleaning question');
    await sendThroughGate(s.t.deps, { conversationId: mail, content: { body: 'Friday at nine is open.' }, author: { kind: 'assistant' }, kind: 'reply' });
    await sendThroughGate(s.t.deps, workflowSend(linked(s.db, 'whatsapp', PHONE_2, 'pat_l1'), 'recall', 'recall', 'Wren, time for a cleaning.'));
    setOutreachPaused(s.db, true);
    await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Your crown is ready, Wren.' }, author: s.staff, kind: 'proactive' });
    setOutreachPaused(s.db, false);
    const smsId = s.db.prepare("SELECT id FROM integrations WHERE role = 'sms'").pluck().get() as number;
    setSecret(s.db, key, smsId, 'api_key', 'not-the-key-0123456789abcdef');
    s.t.deps.channels.reload();
    await sendThroughGate(s.t.deps, workflowSend(linked(s.db, 'sms', PHONE_3, 'pat_l2'), 'balance', 'balance', 'A balance of $120 is due.'));

    // The gate said what it decided, by ids and outcomes.
    const lines = captured.lines().filter((l) => typeof l.send_id === 'number');
    expect(lines.length).toBeGreaterThanOrEqual(5);
    const rows = sendLog(s.db);
    expect(rows.map((r) => r.outcome)).toEqual(['sent', 'sent', 'blocked', 'blocked', 'failed']);
    // The address is kept only as its hash.
    expect(rows[0]!.address_key).toBe(createHash('sha256').update(`sms:${PHONE}`).digest('hex'));
    const never = [
      'Please call me back',
      'Quillon will call you',
      'Friday at nine',
      'Cleaning question',
      'Wren',
      'crown',
      '$120',
      STAFF_NAME,
      'Varrow',
      '5550142',
      '5550143',
      '5550144',
      '5550100',
      EMAIL,
      'halloway',
      PRACTICE_EMAIL,
      'not-the-key',
      s.m.ctx.secret('MOCK_SMS_API_KEY'),
    ];
    const logText = captured.text();
    const tableText = JSON.stringify(rows);
    for (const value of never) {
      expect(logText, value).not.toContain(value);
      expect(tableText, value).not.toContain(value);
    }
  });

  it('a request no caller should make is invalid_input and writes nothing', async () => {
    const s = await setup();
    const id = patientWrites(s.db, 'sms', PHONE);
    const before = { log: sendLog(s.db).length, messages: listMessages(s.db, id).length };
    const recall = workflowSend(id, 'recall', 'recall');
    const bad: [string, GateRequest][] = [
      // A workflow's send without its workflow would skip the batch cap.
      ['workflow without its workflow', { conversationId: id, content: { body: 'Time for your cleaning.' }, author: { kind: 'workflow', key: 'recall' }, kind: 'proactive' }],
      // A workflow never replies: its sends are proactive (the patient just wrote, so a reply would skip rules 5–9).
      ['workflow reply', { ...recall, kind: 'reply' }],
      ['patient author', { ...recall, author: { kind: 'patient' } as unknown as ConversationActor, workflow: undefined } as GateRequest],
      ['bad workflow key', { ...recall, workflow: { key: 'Recall!', priority: 'recall' } }],
      ['bad priority', { ...recall, workflow: { key: 'recall', priority: 'urgent' as OutreachPriority } }],
      ['bad kind', { ...recall, kind: 'later' as 'reply' }],
      ['bad client_ref', { ...recall, client_ref: 'has space' }],
      ['no body', { ...recall, content: {} as GateRequest['content'] }],
    ];
    for (const [name, req] of bad) expect(await codeOf(() => sendThroughGate(s.t.deps, req)), name).toBe('invalid_input');
    expect(sendLog(s.db)).toHaveLength(before.log);
    expect(listMessages(s.db, id)).toHaveLength(before.messages);
    expect(smsOut(s.m)).toEqual([]);
    // Staff and the assistant may reply; a workflow's proactive send goes.
    expect(outcomeOf(await sendThroughGate(s.t.deps, recall))).toBe('sent');
  });

  it('a send authored as the owner is refused before anything is written', async () => {
    const s = await setup();
    const id = patientWrites(s.db, 'sms', PHONE);
    const before = { log: sendLog(s.db).length, messages: listMessages(s.db, id).length, conversation: getConversation(s.db, id) };
    const owner: ConversationActor = { kind: 'break_glass' };
    const sends: [string, GateRequest][] = [
      ['reply', { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: owner, kind: 'reply' }],
      ['reply with a key', { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: owner, kind: 'reply', client_ref: 'inbox:owner1' }],
      ['proactive', { conversationId: id, content: { body: 'Time for your cleaning.' }, author: owner, kind: 'proactive' }],
      // refused before the conversation is even read: a missing one answers the same
      ['missing conversation', { conversationId: 99999, content: { body: 'Hello' }, author: owner, kind: 'reply' }],
    ];
    for (const [name, req] of sends) expect(await codeOf(() => sendThroughGate(s.t.deps, req)), name).toBe('invalid_input');
    expect(sendLog(s.db)).toHaveLength(before.log);
    expect(listMessages(s.db, id)).toHaveLength(before.messages);
    expect(getConversation(s.db, id)).toEqual(before.conversation);
    expect(smsOut(s.m)).toEqual([]);
    // the key the owner's send carried was never taken: a staff reply with it goes
    const staff = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply', client_ref: 'inbox:owner1' });
    expect(outcomeOf(staff)).toBe('sent');
    expect(smsOut(s.m)).toHaveLength(1);
  });

  it('conversationFor opens a patient thread once, for the actor, with the patient linked', async () => {
    const s = await setup();
    const a = conversationFor(s.t.deps, { channel: 'sms', address: PHONE, patient_id: 'pat_c1' }, { kind: 'workflow', key: 'recall' });
    expect(a.created).toBe(true);
    expect(a.conversation).toMatchObject({ kind: 'patient', channel: 'sms', address: PHONE, patient_id: 'pat_c1', identity: 'unverified' });
    const b = conversationFor(s.t.deps, { channel: 'sms', address: PHONE, patient_id: 'pat_c1' }, { kind: 'workflow', key: 'recall' });
    expect(b).toEqual({ conversation: a.conversation, created: false });
  });
});

// ───────────── the race ─────────────

// FD-69 (D6): a web request is the person's own ask, on our page a moment ago, to be texted. A send that carries its
// `web:<id>` from the assistant or the system, on its own conversation, within 10 minutes and while it is open, is a reply.
describe('the send gate and a web request', () => {
  /** Tuesday 21:00 in Phoenix: after the send window. */
  const TUESDAY_21 = '2026-11-10T21:00:00-07:00';
  const SYSTEM: ConversationActor = { kind: 'system' };
  const send = (deps: Setup['t']['deps'], conversationId: number, ref: string | undefined, author: ConversationActor = SYSTEM, body = 'Reply YES within 10 minutes to confirm.') =>
    sendThroughGate(deps, { conversationId, content: { body }, author, kind: 'proactive', ...(ref !== undefined ? { client_ref: ref } : {}) });
  const requestRow = (db: Db, id: number) => db.prepare('SELECT state, answered_at FROM web_requests WHERE id = ?').get(id) as { state: string; answered_at: string | null };

  it('a valid web request sends outside the window, while paused and past the daily cap', async () => {
    const s = await setup();
    const id = linked(s.db, 'sms', PHONE, null);
    // The day's one proactive send is taken.
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall')))).toBe('sent');
    tick();
    expect(outcomeOf(await send(s.t.deps, id, undefined))).toBe('blocked:daily_cap');
    const first = openWebRequest(s.db, 'booking', id);
    expect(outcomeOf(await send(s.t.deps, id, `web:${first}`))).toBe('sent');

    // After hours, with every proactive send paused: the system's text and the assistant's both go.
    clockAt(TUESDAY_21);
    setOutreachPaused(s.db, true);
    expect(outcomeOf(await send(s.t.deps, id, undefined))).toBe('blocked:paused');
    const second = openWebRequest(s.db, 'form', id);
    expect(outcomeOf(await send(s.t.deps, id, `web:${second}`))).toBe('sent');
    const third = openWebRequest(s.db, 'ad_lead', id);
    expect(outcomeOf(await send(s.t.deps, id, `web:${third}`, { kind: 'assistant' }, 'Thanks for asking about a visit.'))).toBe('sent');

    expect(smsOut(s.m).map((x) => x.to)).toEqual([PHONE, PHONE, PHONE, PHONE]);
    // Each counts as a reply: none spends the person's proactive allowance.
    expect(sendLog(s.db).filter((r) => r.client_ref?.startsWith('web:')).map((r) => [r.kind, r.author_kind, r.outcome])).toEqual([
      ['reply', 'system', 'sent'],
      ['reply', 'system', 'sent'],
      ['reply', 'assistant', 'sent'],
    ]);
  });

  it('it answers one send only', async () => {
    const s = await setup();
    const id = linked(s.db, 'sms', PHONE, null);
    clockAt(TUESDAY_21);
    const req = openWebRequest(s.db, 'booking', id);
    expect(requestRow(s.db, req)).toEqual({ state: 'open', answered_at: null });
    const first = await send(s.t.deps, id, `web:${req}`);
    expect(outcomeOf(first)).toBe('sent');
    expect(requestRow(s.db, req)).toEqual({ state: 'answered', answered_at: new Date(Date.parse(TUESDAY_21)).toISOString() });
    // The same key is the same send; another key naming the same request is proactive.
    expect(await send(s.t.deps, id, `web:${req}`)).toEqual(first);
    tick();
    expect(outcomeOf(await send(s.t.deps, id, `web:0${req}`))).toBe('blocked:outside_window');
    expect(outcomeOf(await send(s.t.deps, id, `web:00${req}`, { kind: 'assistant' }))).toBe('blocked:outside_window');
    expect(smsOut(s.m)).toHaveLength(1);
  });

  it("an expired, answered or other conversation's request gets proactive rules", async () => {
    const s = await setup();
    const id = linked(s.db, 'sms', PHONE, null);
    const other = linked(s.db, 'sms', PHONE_2, null);
    clockAt(TUESDAY_21);
    const edge = openWebRequest(s.db, 'booking', id);
    const late = openWebRequest(s.db, 'booking', id);
    const theirs = openWebRequest(s.db, 'booking', other);
    // Another conversation's request does nothing here, and stays theirs.
    expect(outcomeOf(await send(s.t.deps, id, `web:${theirs}`))).toBe('blocked:outside_window');
    expect(requestRow(s.db, theirs).state).toBe('open');
    // A request that does not exist does nothing either.
    expect(outcomeOf(await send(s.t.deps, id, 'web:999999'))).toBe('blocked:outside_window');
    // A person's or a workflow's send never uses one: it stays open for the system's.
    expect(outcomeOf(await send(s.t.deps, id, `web:${edge}`, s.staff, 'Your crown is ready.'))).toBe('blocked:outside_window');
    expect(outcomeOf(await sendThroughGate(s.t.deps, { ...workflowSend(id, 'recall', 'recall'), client_ref: `web:0${edge}` }))).toBe('blocked:outside_window');
    expect(requestRow(s.db, edge).state).toBe('open');

    // At exactly 10 minutes it still counts; a millisecond later it does not.
    clockMs = Date.parse(TUESDAY_21) + 10 * MINUTE;
    expect(outcomeOf(await send(s.t.deps, id, `web:00${edge}`))).toBe('sent');
    clockMs += 1;
    expect(outcomeOf(await send(s.t.deps, id, `web:${late}`))).toBe('blocked:outside_window');
    expect(requestRow(s.db, late).state).toBe('open');
    // Answered once, it never answers again.
    expect(outcomeOf(await send(s.t.deps, id, `web:000${edge}`))).toBe('blocked:outside_window');
    expect(smsOut(s.m)).toHaveLength(1);
  });

  it('opt-out still blocks it', async () => {
    const s = await setup();
    const id = linked(s.db, 'sms', PHONE, null);
    s.db.prepare('INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES (?, ?, ?)').run('sms', PHONE, new Date(clockMs).toISOString());
    tick();
    const req = openWebRequest(s.db, 'booking', id);
    expect(outcomeOf(await send(s.t.deps, id, `web:${req}`))).toBe('blocked:opted_out');
    expect(outcomeOf(await send(s.t.deps, id, `web:0${req}`, { kind: 'assistant' }))).toBe('blocked:opted_out');
    // A blocked send does not use the request up.
    expect(requestRow(s.db, req)).toEqual({ state: 'open', answered_at: null });
    expect(smsOut(s.m)).toEqual([]);
  });

  it('two sends on one request at once: one is a reply', async () => {
    const s = await setup();
    const id = linked(s.db, 'sms', PHONE, null);
    clockAt(TUESDAY_21);
    const req = openWebRequest(s.db, 'booking', id);
    const both = await Promise.all([send(s.t.deps, id, `web:${req}`), send(s.t.deps, id, `web:0${req}`, { kind: 'assistant' })]);
    expect(both.map(outcomeOf).sort()).toEqual(['blocked:outside_window', 'sent']);
    expect(sendLog(s.db).map((r) => r.kind).sort()).toEqual(['proactive', 'reply']);
    expect(smsOut(s.m)).toHaveLength(1);
  });

  it("the assistant's reply cap still holds a web request", async () => {
    const s = await setup();
    const id = patientWrites(s.db, 'sms', PHONE);
    for (let i = 0; i < 20; i++) {
      recordOutbound(s.db, id, { body: `Answer ${i + 1}.`, author: { kind: 'assistant' }, delivery: 'sent' });
      tick(1_000);
    }
    const req = openWebRequest(s.db, 'booking', id);
    expect(outcomeOf(await send(s.t.deps, id, `web:${req}`, { kind: 'assistant' }))).toBe('blocked:reply_cap');
    // The system's text is not the assistant's: rule 7 does not count it.
    expect(outcomeOf(await send(s.t.deps, id, `web:0${req}`))).toBe('sent');
  });
});

interface RaceOutcome {
  sent: number;
  blocked: number;
  errors: string[];
  thrown: string[];
  provider: number;
}

/** Starts two workers on their own connections, waits until both are ready, then opens the gate for both at once. */
async function raceWorkers(file: string, conversationIds: number[], clock: number, o: { sameKey?: boolean } = {}): Promise<RaceOutcome[]> {
  const start = new Int32Array(new SharedArrayBuffer(4));
  const barrier = new SharedArrayBuffer(8);
  const workers = ['recall', 'balance'].map(
    (workflow) =>
      new Worker(new URL('./race.worker.mjs', import.meta.url), {
        // The gate's imports use TypeScript parameter properties, which type stripping alone does not take.
        execArgv: ['--experimental-transform-types', '--no-warnings'],
        workerData: { file, conversationIds, clock, workflow, start: start.buffer, barrier, parties: 2, sameKey: o.sameKey === true },
      }),
  );
  const outcomes = workers.map(
    (w) =>
      new Promise<RaceOutcome>((resolve, reject) => {
        w.on('error', reject);
        w.on('message', (m: unknown) => {
          if (m !== 'ready') resolve(m as RaceOutcome);
        });
      }),
  );
  await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
  Atomics.store(start, 0, 1);
  Atomics.notify(start, 0);
  return Promise.all(outcomes);
}

// FD-64: a voice thread. The gate speaks into the thread's live agent call (a call turn carrying the call's id), or with
// no call lets only a workflow dial. A stand-in voice provider records what it was asked; FD-64's adapter is in channels/.
describe('the send gate on a call', () => {
  interface Said {
    to: string;
    body: string;
    call_id: string | undefined;
  }
  function withVoice(inner: ChannelRegistry, said: Said[]): ChannelRegistry {
    const voice: ChannelProvider = {
      channel: 'voice',
      integrationId: 0,
      from: PRACTICE_PHONE,
      async send(to, content, opts) {
        said.push({ to, body: content.body, call_id: opts?.call_id });
        return { provider_message_id: opts?.call_id === undefined ? `call_dial_${said.length}` : `turn_${said.length}` };
      },
    };
    return { ...inner, forChannel: (c) => (c === 'voice' ? voice : inner.forChannel(c)) };
  }
  function liveCall(db: Db, conversationId: number, o: { handled_by?: 'agent' | null; facts?: string; floor?: number } = {}): string {
    const at = new Date(clockMs).toISOString();
    const id = `call_gate_${conversationId}_${clockMs}`;
    db.prepare(
      `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, facts, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
       VALUES (?, ?, 'inbound', 'in_progress', 'agent', ?, ?, ?, 0, 0, ?, ?, ?)`,
    ).run(id, conversationId, o.handled_by === undefined ? 'agent' : o.handled_by, o.facts ?? '{}', o.floor ?? 0, at, at, at);
    return id;
  }
  const say = (id: number, author: ConversationActor, kind: 'reply' | 'proactive' = 'reply', body = 'Sure, one moment.'): GateRequest => ({ conversationId: id, content: { body }, author, kind });

  it('a voice send speaks into the live agent call as a call turn, and with no call only a workflow dials', async () => {
    const s = await setup();
    const said: Said[] = [];
    s.t.deps.channels = withVoice(s.t.deps.channels, said);
    const id = patientWrites(s.db, 'voice', PHONE, 'Hi, I want to book a cleaning.');

    // No call: a dial. The stand-in is not FD-63's mock, so in fictional mode it dials only an allowlisted number.
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall', 'Hi, this is the virtual assistant.')))).toBe('blocked:not_allowlisted');
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    for (const author of [{ kind: 'assistant' }, { kind: 'system' }, s.staff] as ConversationActor[]) {
      expect(outcomeOf(await sendThroughGate(s.t.deps, say(id, author, 'proactive'))), author.kind).toBe('blocked:call_state');
    }
    const dialled = await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall', 'Hi, this is the virtual assistant.'));
    expect(outcomeOf(dialled)).toBe('sent');
    expect(said.at(-1)).toEqual({ to: PHONE, body: 'Hi, this is the virtual assistant.', call_id: undefined });
    expect(dialled.message).toMatchObject({ kind: 'call_turn', author_kind: 'workflow', provider_message_id: 'call_dial_1' });
    expect(findOutboundByProviderId(s.db, 'voice', 'call_dial_1')?.id).toBe(dialled.message?.id);

    // A live agent call: the assistant and the system speak into it, with its id; nobody else, and nobody dials.
    tick();
    const callId = liveCall(s.db, id, { floor: dialled.message?.id ?? 0 });
    for (const author of [{ kind: 'assistant' }, { kind: 'system' }] as ConversationActor[]) {
      const d = await sendThroughGate(s.t.deps, say(id, author));
      expect(outcomeOf(d), author.kind).toBe('sent');
      expect(d.message).toMatchObject({ kind: 'call_turn', author_kind: author.kind });
      expect(said.at(-1)?.call_id).toBe(callId);
    }
    const before = said.length;
    const staffSays = await sendThroughGate(s.t.deps, say(id, s.staff));
    expect(outcomeOf(staffSays)).toBe('blocked:call_state');
    expect(staffSays.message).toMatchObject({ kind: 'message', author_kind: 'staff', delivery: 'blocked' });
    expect(outcomeOf(await sendThroughGate(s.t.deps, workflowSend(id, 'recall', 'recall')))).toBe('blocked:call_state');
    expect(said.length).toBe(before);

    // Put through to the desk: the agent's call takes nothing more.
    s.db.prepare(`UPDATE calls SET facts = '{"forwarded":true}' WHERE provider_call_id = ?`).run(callId);
    expect(outcomeOf(await sendThroughGate(s.t.deps, say(id, { kind: 'assistant' })))).toBe('blocked:call_state');
    expect(said.length).toBe(before);
  }, 60_000);

  it("the assistant's 20 replies are counted per call", async () => {
    const s = await setup();
    const said: Said[] = [];
    s.t.deps.channels = withVoice(s.t.deps.channels, said);
    const id = patientWrites(s.db, 'voice', PHONE, 'Hello?');
    // The stand-in is not FD-63's mock: in fictional mode it speaks only to an allowlisted caller (rule 2).
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    const first = liveCall(s.db, id);
    const speak = async (n: number): Promise<string[]> => {
      const got: string[] = [];
      for (let i = 0; i < n; i++) {
        got.push(outcomeOf(await sendThroughGate(s.t.deps, say(id, { kind: 'assistant' }, 'reply', `answer ${i}`))));
        tick(1_000);
      }
      return got;
    };
    expect(await speak(AI_REPLY_LIMIT)).toEqual(Array(AI_REPLY_LIMIT).fill('sent'));
    expect(await speak(1)).toEqual(['blocked:reply_cap']);
    // The next call on the thread starts its own count, though nobody wrote in between.
    s.db.prepare("UPDATE calls SET state = 'ended' WHERE provider_call_id = ?").run(first);
    const top = s.db.prepare('SELECT max(id) FROM conversation_messages WHERE conversation_id = ?').pluck().get(id) as number;
    tick();
    liveCall(s.db, id, { floor: top });
    expect(await speak(1)).toEqual(['sent']);
  }, 60_000);

  it('gateIdle waits for a send between its reservation and its record', async () => {
    const s = await setup();
    // A WhatsApp stand-in whose provider call stays open until the test lets it go, or fails it.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const wa: ChannelProvider = {
      channel: 'whatsapp',
      integrationId: 0,
      from: PRACTICE_PHONE,
      async send() {
        await held;
        return { provider_message_id: 'wa_held' };
      },
    };
    const inner = s.t.deps.channels;
    s.t.deps.channels = { forChannel: (c) => (c === 'whatsapp' ? wa : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    const id = patientWrites(s.db, 'whatsapp', PHONE);

    // Nothing is between a reservation and its record: idle at once, even with no time to wait.
    expect(await gateIdle(0)).toBe(true);

    const flying = sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' });
    // The reservation is written and the provider holds the send: not idle, and the wait ends false at its timeout.
    expect(s.db.prepare('SELECT outcome FROM send_log WHERE conversation_id = ?').pluck().get(id)).toBe('reserved');
    expect(await gateIdle(30)).toBe(false);

    // A waiter with room is released the moment the record is written, not at its timeout.
    const waiter = gateIdle(60_000);
    release();
    expect(outcomeOf(await flying)).toBe('sent');
    expect(await waiter).toBe(true);
    expect(s.db.prepare('SELECT outcome FROM send_log WHERE conversation_id = ?').pluck().get(id)).toBe('sent');
    expect(await gateIdle(0)).toBe(true);
  });

  it('gateIdle counts a send the provider fails down as well', async () => {
    const s = await setup();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const wa: ChannelProvider = {
      channel: 'whatsapp',
      integrationId: 0,
      from: PRACTICE_PHONE,
      async send() {
        await held;
        throw new Error('provider down');
      },
    };
    const inner = s.t.deps.channels;
    s.t.deps.channels = { forChannel: (c) => (c === 'whatsapp' ? wa : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    const id = patientWrites(s.db, 'whatsapp', PHONE);
    const flying = sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' });
    expect(await gateIdle(30)).toBe(false);
    release();
    expect(outcomeOf(await flying)).toBe('failed:unavailable');
    expect(await gateIdle(0)).toBe(true);
  });
});

describe('the gate on a Twilio SMS channel (FD-154)', () => {
  /**
   * The real registry with Twilio holding SMS in place of the mock, as an admin switches it in the Integrations screen.
   * Twilio's provider is the registry's own, its send replaced by a recorder, so no request leaves the test.
   */
  async function twilioSetup(): Promise<Setup & { texts: string[] }> {
    const s = await setup();
    s.db.prepare("UPDATE integrations SET enabled = 0 WHERE provider = 'mock_sms'").run();
    const view = createIntegration(s.db, {
      kind: 'channel',
      provider: 'twilio_sms',
      role: 'sms',
      name: 'Twilio SMS',
      config: { account_sid: 'AC0123456789abcdef0123456789abcdef', from_number: PRACTICE_PHONE },
    });
    setSecret(s.db, key, view.id, 'auth_token', 'f00dfeedf00dfeedf00dfeedf00dfeed');
    setEnabled(s.db, view.id, true);
    const inner = s.t.deps.channels;
    inner.reload();
    const real = inner.forChannel('sms');
    expect(real?.integrationId).toBe(view.id);
    const texts: string[] = [];
    const twilio: ChannelProvider = {
      ...(real as ChannelProvider),
      async send(to) {
        texts.push(to);
        return { provider_message_id: `SM0123456789abcdef0123456789ab${String(texts.length).padStart(4, '0')}` };
      },
    };
    s.t.deps.channels = { forChannel: (c) => (c === 'sms' ? twilio : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
    return { ...s, texts };
  }

  const reply = (s: Setup, id: number) => sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' });

  it('a Twilio SMS to an allowlisted number goes through', async () => {
    const s = await twilioSetup();
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    const d = await reply(s, patientWrites(s.db, 'sms', PHONE));
    expect(outcomeOf(d)).toBe('sent');
    expect(s.texts).toEqual([PHONE]);
  });

  it('a Twilio SMS to any other number is refused not_allowlisted, and nothing is sent', async () => {
    const s = await twilioSetup();
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    const d = await reply(s, patientWrites(s.db, 'sms', PHONE_2));
    expect(outcomeOf(d)).toBe('blocked:not_allowlisted');
    expect(s.texts).toEqual([]);
  });

  it('with the mock provider nothing changes: a number off the allowlist is texted', async () => {
    const s = await setup();
    const d = await reply(s, patientWrites(s.db, 'sms', PHONE_2));
    expect(outcomeOf(d)).toBe('sent');
    expect(listMockMessages(s.m.ctx, { channel: 'sms' }).map((m) => m.to)).toEqual([PHONE_2]);
  });
});

describe('the gate on an Infobip SMS channel (FD-155)', () => {
  it('holds an Infobip SMS to the demo allowlist in fictional mode, as Twilio: the allowlisted number goes, any other is refused', async () => {
    // The real registry with Infobip holding SMS, its provider's send replaced by a recorder: no request leaves the test.
    const s = await setup();
    s.db.prepare("UPDATE integrations SET enabled = 0 WHERE provider = 'mock_sms'").run();
    const view = createIntegration(s.db, {
      kind: 'channel',
      provider: 'infobip_sms',
      role: 'sms',
      name: 'Infobip SMS',
      config: { base_url: 'https://abc123.api.infobip.com', from_number: PRACTICE_PHONE },
    });
    setSecret(s.db, key, view.id, 'api_key', 'f00dfeedf00dfeedf00dfeedf00dfeed-0000');
    setEnabled(s.db, view.id, true);
    const inner = s.t.deps.channels;
    inner.reload();
    const real = inner.forChannel('sms');
    expect(real?.integrationId).toBe(view.id);
    const texts: string[] = [];
    const infobip: ChannelProvider = {
      ...(real as ChannelProvider),
      async send(to) {
        texts.push(to);
        return { provider_message_id: `2034072219640523${String(texts.length).padStart(3, '0')}` };
      },
    };
    s.t.deps.channels = { forChannel: (c) => (c === 'sms' ? infobip : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    const reply = (id: number) => sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' });

    expect(outcomeOf(await reply(patientWrites(s.db, 'sms', PHONE)))).toBe('sent');
    expect(outcomeOf(await reply(patientWrites(s.db, 'sms', PHONE_2)))).toBe('blocked:not_allowlisted');
    expect(texts).toEqual([PHONE]);
  });

  it("a trial account's refusal of an unverified number is a failed send, Not delivered in the thread", async () => {
    // Infobip's own provider over an answering fetch: 200 with the message REJECTED_DESTINATION_NOT_REGISTERED.
    const s = await setup();
    s.db.prepare("UPDATE integrations SET enabled = 0 WHERE provider = 'mock_sms'").run();
    const view = createIntegration(s.db, { kind: 'channel', provider: 'infobip_sms', role: 'sms', name: 'Infobip SMS', config: { base_url: 'https://api.infobip.com', from_number: PRACTICE_PHONE } });
    setEnabled(s.db, view.id, true);
    const rejected = readFileSync(new URL('../../test/fixtures/infobip/message-rejected.json', import.meta.url), 'utf8');
    const infobip = createInfobipSmsProvider({
      integrationId: view.id,
      baseUrl: 'https://api.infobip.com',
      apiKey: 'f00dfeedf00dfeedf00dfeedf00dfeed-0000',
      from: PRACTICE_PHONE,
      publicUrl: 'https://medrev.example.test',
      fetch: (async () => new Response(rejected, { status: 200, headers: { 'content-type': 'application/json' } })) as FetchLike,
      log: captureLogger().log,
    });
    const inner = s.t.deps.channels;
    s.t.deps.channels = { forChannel: (c) => (c === 'sms' ? infobip : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
    addToDemoAllowlist(s.db, { phone: PHONE, label: 'Demo phone' }, null);
    const id = patientWrites(s.db, 'sms', PHONE);
    const d = await sendThroughGate(s.t.deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: s.staff, kind: 'reply' });
    expect(outcomeOf(d)).toBe('failed:invalid_request');
    expect(listMessages(s.db, id).filter((m) => m.direction === 'out').map((m) => m.delivery)).toEqual(['failed']);
  });
});
