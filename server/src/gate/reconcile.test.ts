import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, makeDeps, seedAgent, type TmpDb } from '../../test/helpers.js';
import type { ChannelProvider } from '../channels/types.js';
import type { GateDecision, MessageRow } from '../contracts.js';
import { getConversation, getMessage, openPatientConversation, recordInbound } from '../conversations/core.js';
import { setClockForTests } from '../lib/clock.js';
import { createBackgroundJobs } from '../services.js';
import { sendThroughGate, setOutreachPaused } from './gate.js';
import { reconcileReservedSends } from './reconcile.js';

const PHONE = '+16025550142';
const PHONE_2 = '+14805550143';
/** Tuesday 2026-11-10, 10:00 in Phoenix: inside the send window. */
const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00');

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

interface SendLogRow {
  client_ref: string | null;
  message_id: number | null;
  outcome: string;
  reason: string | null;
}

/** A provider that takes every send and never answers it: the process stopped before the provider replied. */
function silentProvider(): { provider: ChannelProvider; calls: string[] } {
  const calls: string[] = [];
  const provider: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    send(to) {
      calls.push(to);
      return new Promise(() => {});
    },
  };
  return { provider, calls };
}

function setup() {
  setClockForTests(() => TUESDAY_10);
  const log = captureLogger();
  const made = makeDeps({ log: log.log });
  tmp = made.tmp;
  const { provider, calls } = silentProvider();
  made.deps.channels = { forChannel: (c) => (c === 'sms' ? provider : null), reload: () => {}, webhookSecret: () => null };
  const staff = { kind: 'staff', id: seedAgent(made.tmp.db, { first_name: 'Quill', last_name: 'Tester' }).id } as const;
  return { deps: made.deps, db: made.tmp.db, calls, log, staff };
}

const sendLog = (db: TmpDb['db']): SendLogRow[] =>
  db.prepare('SELECT client_ref, message_id, outcome, reason FROM send_log ORDER BY id').all() as SendLogRow[];

describe('reconcileReservedSends', () => {
  it('a send reserved before a restart reads failed after it, and its key still sends nothing', async () => {
    const { deps, db, calls, log, staff } = setup();
    const reply = recordInbound(db, { channel: 'sms', address: PHONE, body: 'Can I move my cleaning?', provider_message_id: 'sms_in1' }).conversation;
    setClockForTests(() => TUESDAY_10 + 60_000);
    // The reply is reserved and handed to the provider, which never answers: the "process" stops here.
    void sendThroughGate(deps, { conversationId: reply.id, content: { body: 'Friday at 9 is open.' }, author: staff, kind: 'reply', client_ref: 'ref-reply-1' });
    // A proactive send on another patient's thread, also reserved when the process stopped.
    const other = openPatientConversation(db, { channel: 'sms', address: PHONE_2, patient_id: 'pat_r1' }, { kind: 'system' }).conversation;
    void sendThroughGate(deps, {
      conversationId: other.id,
      content: { body: 'Time for your cleaning.' },
      author: { kind: 'workflow', key: 'recall' },
      kind: 'proactive',
      workflow: { key: 'recall', priority: 'recall' },
      client_ref: 'ref-recall-1',
    });
    expect(calls).toEqual([PHONE, PHONE_2]);
    expect(sendLog(db).map((r) => r.outcome)).toEqual(['reserved', 'reserved']);
    const messageId = sendLog(db)[0]!.message_id!;
    expect(getMessage(db, messageId)?.delivery).toBe('pending');
    expect(getConversation(db, reply.id)?.last_outbound_at).toBeNull(); // nothing reached the patient

    // After the restart: both reservations turn failed, with the reason the gate gives a send nobody can vouch for.
    expect(reconcileReservedSends(db)).toBe(2);
    expect(sendLog(db)).toEqual([
      expect.objectContaining({ client_ref: 'ref-reply-1', outcome: 'failed', reason: 'unavailable' }),
      expect.objectContaining({ client_ref: 'ref-recall-1', outcome: 'failed', reason: 'unavailable' }),
    ]);
    expect(getMessage(db, messageId)).toMatchObject({ delivery: 'failed' });
    expect(reconcileReservedSends(db)).toBe(0); // nothing is left to turn

    // The key still sends nothing, and answers what the inbox now shows.
    const again: GateDecision = await sendThroughGate(deps, { conversationId: reply.id, content: { body: 'Friday at 9 is open.' }, author: staff, kind: 'reply', client_ref: 'ref-reply-1' });
    expect(again).toMatchObject({ outcome: 'failed', error: 'unavailable', message: { id: messageId, delivery: 'failed' } satisfies Partial<MessageRow> });
    expect(calls).toEqual([PHONE, PHONE_2]);

    // The day's cap stays taken: the patient's one proactive message of the day was spent on the lost send.
    const next = await sendThroughGate(deps, {
      conversationId: other.id,
      content: { body: 'Time for your cleaning.' },
      author: { kind: 'workflow', key: 'recall' },
      kind: 'proactive',
      workflow: { key: 'recall', priority: 'recall' },
    });
    expect(next).toMatchObject({ outcome: 'blocked', reason: 'daily_cap' });
    expect(calls).toEqual([PHONE, PHONE_2]);

    // The log carries the count only.
    expect(log.text()).not.toContain(PHONE);
    expect(log.text()).not.toContain('Friday');
  });

  it('leaves sends that finished, and blocked ones, as they are', async () => {
    const { deps, db, staff } = setup();
    const c = recordInbound(db, { channel: 'sms', address: PHONE, body: 'hello', provider_message_id: 'sms_in2' }).conversation;
    setClockForTests(() => TUESDAY_10 + 60_000);
    deps.channels = {
      forChannel: () => ({ channel: 'sms', integrationId: 0, from: '+16025550100', send: async () => ({ provider_message_id: 'prov_1' }) }),
      reload: () => {},
      webhookSecret: () => null,
    };
    const sent = await sendThroughGate(deps, { conversationId: c.id, content: { body: 'Hi' }, author: staff, kind: 'reply', client_ref: 'ref-ok' });
    expect(sent.outcome).toBe('sent');
    setOutreachPaused(db, true);
    const blocked = await sendThroughGate(deps, { conversationId: c.id, content: { body: 'Hi again' }, author: staff, kind: 'proactive', client_ref: 'ref-blocked' });
    expect(blocked).toMatchObject({ outcome: 'blocked', reason: 'paused' });
    const before = sendLog(db);
    expect(before.map((r) => r.outcome)).toEqual(['sent', 'blocked']);
    expect(reconcileReservedSends(db)).toBe(0);
    expect(sendLog(db)).toEqual(before);
    expect(getMessage(db, (sent as Extract<GateDecision, { outcome: 'sent' }>).message.id)?.delivery).toBe('sent');
  });

  it('startup fails the sends a stopped process left reserved, before any job runs', async () => {
    const { deps, db, staff } = setup();
    const c = recordInbound(db, { channel: 'sms', address: PHONE, body: 'Can I move my cleaning?', provider_message_id: 'sms_in3' }).conversation;
    setClockForTests(() => TUESDAY_10 + 60_000);
    void sendThroughGate(deps, { conversationId: c.id, content: { body: 'Friday at 9 is open.' }, author: staff, kind: 'reply', client_ref: 'ref-boot-1' });
    const messageId = sendLog(db)[0]!.message_id!;
    expect(sendLog(db).map((r) => r.outcome)).toEqual(['reserved']);
    expect(getMessage(db, messageId)?.delivery).toBe('pending');

    // Tests never start APP_JOBS: none here.
    const jobs = createBackgroundJobs(deps, { appJobs: [] });
    jobs.start();
    try {
      expect(sendLog(db)).toEqual([expect.objectContaining({ client_ref: 'ref-boot-1', outcome: 'failed', reason: 'unavailable' })]);
      expect(getMessage(db, messageId)).toMatchObject({ delivery: 'failed' });
    } finally {
      await jobs.stop();
    }
  });
});
