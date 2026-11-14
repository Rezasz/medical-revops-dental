import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, captureLogger, makeDeps, testEnv, type CapturedLog, type TestDeps } from '../../test/helpers.js';
import type { ChannelRegistry } from '../channels/registry.js';
import { ChannelError, type ChannelProvider } from '../channels/types.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import { PRACTICE_TIME_ZONE, type Channel } from '../contracts.js';
import { addEvent, getConversation, openPatientConversation, recordInbound, recordOutbound, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { sendThroughGate, setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { getPracticeProfile } from '../practice/profile.js';
import { liveTiles } from '../reports/live.js';
import { runSurveyTick, startSurveyJob } from './job.js';
import { readCursor, writeSurveySettings } from './settings.js';

// The clock is Tuesday 2026-11-10 10:00 in Phoenix (UTC-7, no daylight time). The send window is Mon-Fri 08:00-19:00.
// Patients are invented; the numbers are +1 602 555 01xx. Every time and text below is written out, never imported.
const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const TUE = '2026-11-10';
const WED = '2026-11-11';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let clockMs = phx(TUE, '10:00');
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

const EN = 'Thanks for contacting us. How did we do? Reply 1 (poor) to 5 (great). Reply STOP to opt out.';
const ES = 'Gracias por escribirnos. ¿Cómo lo hicimos? Responda del 1 (mal) al 5 (excelente). Responda STOP para no recibir más.';

interface Rig {
  deps: TestDeps;
  db: Db;
  mocks: RunningMocks;
  log: CapturedLog;
}

async function rig(o: { on?: boolean; delay?: number } = {}): Promise<Rig> {
  clockMs = phx(TUE, '10:00');
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [messagingModule] });
  cleanups.push(() => mocks.close());
  const secret = (n: string): string => mocks.ctx.secret(n);
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_SMS_API_KEY: secret('MOCK_SMS_API_KEY'),
    MOCK_SMS_WEBHOOK_SECRET: secret('MOCK_SMS_WEBHOOK_SECRET'),
    MOCK_EMAIL_API_KEY: secret('MOCK_EMAIL_API_KEY'),
    MOCK_EMAIL_WEBHOOK_SECRET: secret('MOCK_EMAIL_WEBHOOK_SECRET'),
  });
  const log = captureLogger();
  const { deps, tmp } = makeDeps({ env, log: log.log });
  cleanups.push(async () => {
    await deps.connectors.close();
    tmp.cleanup();
  });
  seedChannelsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
  deps.channels.reload();
  setOutreachPaused(tmp.db, false);
  createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
  if (o.on !== false) writeSurveySettings(tmp.db, { enabled: true, delay_minutes: o.delay ?? 60 });
  return { deps, db: tmp.db, mocks, log };
}

const at = (time: string, date = TUE): void => {
  clockMs = phx(date, time);
};
const tick = (r: Rig) => runSurveyTick(r.deps, new Date(clockMs));

let seq = 40;
const nextPhone = (): string => `+160255501${(seq += 1)}`;

/** The patient writes at `from`, the assistant answers a minute later (and hands off, with `handoff` as its reason), and the thread is resolved at `to`. */
function resolved(r: Rig, o: { from?: string; to?: string; phone?: string; channel?: Channel; address?: string; date?: string; handoff?: string } = {}): { id: number; phone: string } {
  const date = o.date ?? TUE;
  const phone = o.phone ?? nextPhone();
  at(o.from ?? '10:00', date);
  const channel = o.channel ?? 'sms';
  const id = recordInbound(r.db, { channel, address: o.address ?? phone, body: 'hello there' }).conversation.id;
  at(o.from ?? '10:00', date);
  clockMs += MINUTE;
  recordOutbound(r.db, id, { body: 'hi', author: { kind: 'assistant' }, delivery: 'sent' });
  if (o.handoff) addEvent(r.db, id, 'handoff', { team: 'front_office', via: o.handoff }, { kind: 'assistant' });
  if (o.to) at(o.to, date);
  else clockMs += MINUTE;
  updateConversation(r.db, id, { status: 'resolved' }, { kind: 'system' });
  return { id, phone };
}

const sms = (r: Rig) => listMockMessages(r.mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound');
const emails = (r: Rig) => listMockMessages(r.mocks.ctx, { channel: 'email' }).filter((m) => m.direction === 'outbound');
const rows = (r: Rig) =>
  r.db
    .prepare('SELECT id, conversation_id, resolved_at, handled_by, channel, state, reason, send_at, sent_at, message_id, score, demo FROM survey_requests ORDER BY id')
    .all() as { id: number; conversation_id: number; resolved_at: string; handled_by: string; channel: string; state: string; reason: string | null; send_at: string; sent_at: string | null; message_id: number | null; score: number | null; demo: number }[];
const states = (r: Rig) => rows(r).map((x) => [x.state, x.reason]);
const sendLog = (r: Rig) => r.db.prepare('SELECT client_ref, author_kind, workflow_key, priority, kind, outcome, reason FROM send_log ORDER BY id').all();
const newestEvent = (r: Rig): number => r.db.prepare('SELECT MAX(id) FROM conversation_events').pluck().get() as number;

/** The real registry with SMS swapped for a provider a test controls (the gate stays the one that asks). */
function swapSms(r: Rig, send: ChannelProvider['send']): void {
  const inner: ChannelRegistry = r.deps.channels;
  const fake: ChannelProvider = { channel: 'sms', integrationId: 0, from: '+16025550100', send };
  r.deps.channels = { forChannel: (c) => (c === 'sms' ? fake : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

describe('the survey job', () => {
  it('with the survey on, a resolve queues one request, sent through the gate after the delay', async () => {
    const r = await rig();
    // the first tick sets the cursor, before anything is resolved
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });

    const { id, phone } = resolved(r, { from: '10:00', to: '10:05' });
    at('10:06');
    expect(await tick(r)).toEqual({ queued: 1, sent: 0, skipped: 0, expired: 0 });
    // queued at the resolve's time plus the delay of 60 minutes; handled by the assistant alone
    expect(rows(r)).toEqual([
      {
        id: 1,
        conversation_id: id,
        resolved_at: '2026-11-10T17:05:00.000Z',
        handled_by: 'assistant',
        channel: 'sms',
        state: 'due',
        reason: null,
        send_at: '2026-11-10T18:05:00.000Z',
        sent_at: null,
        message_id: null,
        score: null,
        demo: 0,
      },
    ]);

    // not yet: the same resolve is never queued twice, and nothing goes before its time
    at('10:30');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    expect(sms(r)).toEqual([]);

    at('11:05');
    expect(await tick(r)).toEqual({ queued: 0, sent: 1, skipped: 0, expired: 0 });
    expect(sms(r).map((m) => [m.to, m.body])).toEqual([[phone, EN]]);
    const [row] = rows(r);
    expect(row).toMatchObject({ state: 'sent', reason: null, sent_at: '2026-11-10T18:05:00.000Z' });
    // the message is the thread's own, written by the workflow author, and the gate saw a proactive 'review' send
    const message = r.db.prepare('SELECT conversation_id, direction, author_kind, body, delivery FROM conversation_messages WHERE id = ?').get(row!.message_id) as Record<string, unknown>;
    expect(message).toEqual({ conversation_id: id, direction: 'out', author_kind: 'workflow', body: EN, delivery: 'sent' });
    expect(sendLog(r)).toEqual([{ client_ref: 'survey:1', author_kind: 'workflow', workflow_key: 'survey', priority: 'review', kind: 'proactive', outcome: 'sent', reason: null }]);
    // no second thread was opened for it
    expect(r.db.prepare('SELECT COUNT(*) FROM conversations').pluck().get()).toBe(1);

    // the next tick finds nothing more to do
    at('11:06');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    expect(sms(r)).toHaveLength(1);
    // logs carry ids, states and counts: never the number or the text
    expect(r.log.text()).not.toContain(phone);
    expect(r.log.text()).not.toContain('How did we do');
  });

  it('outside the window it waits for next_window_at; capped, paused or opted out it is skipped with the reason', async () => {
    const r = await rig();
    await tick(r);

    // 1. resolved at 18:30 with a delay of 60 minutes: due at 19:30, after the window closes at 19:00
    const late = resolved(r, { from: '18:20', to: '18:30' });
    at('18:31');
    await tick(r);
    expect(rows(r)[0]).toMatchObject({ state: 'due', resolved_at: '2026-11-11T01:30:00.000Z', send_at: '2026-11-11T02:30:00.000Z' });
    at('19:30');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    // back to due at the gate's next window: Wednesday 08:00 in Phoenix, 15:00Z
    expect(rows(r)[0]).toMatchObject({ state: 'due', reason: null, send_at: '2026-11-11T15:00:00.000Z', sent_at: null });
    expect(sms(r)).toEqual([]);
    at('07:59', WED);
    expect(await tick(r)).toMatchObject({ sent: 0 });
    expect(rows(r)[0]).toMatchObject({ state: 'due', send_at: '2026-11-11T15:00:00.000Z' });
    at('08:00', WED);
    expect(await tick(r)).toEqual({ queued: 0, sent: 1, skipped: 0, expired: 0 });
    expect(rows(r)[0]).toMatchObject({ state: 'sent', sent_at: '2026-11-11T15:00:00.000Z' });
    expect(sms(r).map((m) => [m.to, m.body])).toEqual([[late.phone, EN]]);
    // the first attempt was refused, the second went: two gate decisions for one survey, under keys of their own
    expect(sendLog(r)).toEqual([
      { client_ref: 'survey:1', author_kind: 'workflow', workflow_key: 'survey', priority: 'review', kind: 'proactive', outcome: 'blocked', reason: 'outside_window' },
      { client_ref: 'survey:1:2', author_kind: 'workflow', workflow_key: 'survey', priority: 'review', kind: 'proactive', outcome: 'sent', reason: null },
    ]);

    // 2. the patient had another proactive message today: the daily cap holds, and the survey is not moved to tomorrow
    at('10:00', WED);
    const capped = resolved(r, { from: '10:00', date: WED, to: '10:05' });
    at('10:10', WED);
    await sendThroughGate(r.deps, {
      conversationId: capped.id,
      content: { body: 'Your cleaning is due.' },
      author: { kind: 'workflow', key: 'recall' },
      kind: 'proactive',
      workflow: { key: 'recall', priority: 'recall' },
      client_ref: 'recall:capped',
    });
    at('11:10', WED);
    const before = sms(r).length;
    expect(await tick(r)).toMatchObject({ queued: 1, sent: 0, skipped: 1 });
    expect(rows(r)[1]).toMatchObject({ conversation_id: capped.id, state: 'skipped', reason: 'daily_cap', sent_at: null });
    expect(sms(r)).toHaveLength(before);
    at('08:00', '2026-11-12');
    await tick(r);
    expect(rows(r)[1]).toMatchObject({ state: 'skipped', reason: 'daily_cap' });
    expect(sms(r)).toHaveLength(before);

    // 3. the workflow's own daily cap is 0: batch_cap
    r.db.prepare("INSERT INTO settings (key, value) VALUES ('outreach_batch_caps', '{\"survey\":0}') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run();
    const batch = resolved(r, { from: '09:00', date: '2026-11-12', to: '09:05' });
    at('10:10', '2026-11-12');
    await tick(r);
    expect(rows(r)[2]).toMatchObject({ conversation_id: batch.id, state: 'skipped', reason: 'batch_cap' });
    r.db.prepare("DELETE FROM settings WHERE key = 'outreach_batch_caps'").run();

    // 4. outreach is paused
    const paused = resolved(r, { from: '13:00', date: '2026-11-12', to: '13:05' });
    at('13:06', '2026-11-12');
    await tick(r);
    setOutreachPaused(r.db, true);
    at('14:06', '2026-11-12');
    await tick(r);
    expect(rows(r)[3]).toMatchObject({ conversation_id: paused.id, state: 'skipped', reason: 'paused' });
    setOutreachPaused(r.db, false);

    // 5. the patient opted out after the resolve and before the send
    const out = resolved(r, { from: '14:10', date: '2026-11-12', to: '14:15' });
    at('14:16', '2026-11-12');
    await tick(r);
    r.db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('sms', ?, '2026-11-12T21:30:00.000Z')").run(out.phone);
    at('15:20', '2026-11-12');
    await tick(r);
    expect(rows(r)[4]).toMatchObject({ conversation_id: out.id, state: 'skipped', reason: 'opted_out' });

    expect(states(r)).toEqual([
      ['sent', null],
      ['skipped', 'daily_cap'],
      ['skipped', 'batch_cap'],
      ['skipped', 'paused'],
      ['skipped', 'opted_out'],
    ]);
    // nothing but the one survey reached a patient
    expect(sms(r).map((m) => m.body).sort()).toEqual([EN, 'Your cleaning is due.']);
  });

  it('two ticks at once send one survey', async () => {
    const r = await rig({ delay: 15 });
    await tick(r);
    const patients = [1, 2, 3].map(() => resolved(r, { from: '10:00', to: '10:05' }));
    at('10:06');
    expect(await tick(r)).toMatchObject({ queued: 3 });
    expect(rows(r).map((x) => x.state)).toEqual(['due', 'due', 'due']);

    at('10:30');
    const [a, b] = await Promise.all([tick(r), tick(r)]);
    // each survey is sent by exactly one of the two ticks
    expect(a.sent + b.sent).toBe(3);
    expect(a.skipped + b.skipped).toBe(0);
    expect(rows(r).map((x) => x.state)).toEqual(['sent', 'sent', 'sent']);
    expect(sms(r).map((m) => m.to).sort()).toEqual(patients.map((p) => p.phone).sort());
    expect(sendLog(r).map((l) => (l as { outcome: string }).outcome)).toEqual(['sent', 'sent', 'sent']);
    expect(r.db.prepare("SELECT COUNT(*) FROM conversation_messages WHERE direction = 'out' AND author_kind = 'workflow'").pluck().get()).toBe(3);
  });

  it('the thread stays resolved', async () => {
    const r = await rig({ delay: 15 });
    await tick(r);
    // another thread that is open, so the Open tile has something to count
    at('09:00');
    recordInbound(r.db, { channel: 'sms', address: nextPhone(), body: 'are you open?' });
    const { id } = resolved(r, { from: '10:00', to: '10:05' });
    const resolvedEvent = r.db.prepare("SELECT MAX(id) FROM conversation_events WHERE conversation_id = ? AND type = 'status'").pluck().get(id) as number;
    const profile = getPracticeProfile(r.db);
    at('10:06');
    await tick(r);
    at('10:30');
    const open = liveTiles(r.db, new Date(clockMs), profile).open;
    expect(open).toBe(1);

    expect(await tick(r)).toMatchObject({ sent: 1 });
    expect(rows(r)[0]!.state).toBe('sent');
    // the status is still resolved, no event of any kind followed the resolve, and the Open tile did not move
    expect(getConversation(r.db, id)?.status).toBe('resolved');
    const after = r.db.prepare("SELECT type FROM conversation_events WHERE conversation_id = ? AND id > ? AND type IN ('reopened', 'status')").all(id, resolvedEvent);
    expect(after).toEqual([]);
    expect(liveTiles(r.db, new Date(clockMs), profile).open).toBe(open);
  });

  it('a thread reopened before its send is skipped as reopened, and its next resolve is surveyed', async () => {
    const r = await rig();
    await tick(r);
    const { id, phone } = resolved(r, { from: '10:00', to: '10:05' });
    at('10:06');
    expect(await tick(r)).toMatchObject({ queued: 1 });
    expect(rows(r).map((x) => x.state)).toEqual(['due']);

    // the patient writes again before the survey's time (60 minutes after the resolve): an inbound reopens the thread
    at('10:20');
    recordInbound(r.db, { channel: 'sms', address: phone, body: 'one more question' });
    expect(getConversation(r.db, id)?.status).not.toBe('resolved');

    at('11:06');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 1, expired: 0 });
    expect(rows(r).map((x) => [x.state, x.reason])).toEqual([['skipped', 'reopened']]);
    expect(r.db.prepare("SELECT COUNT(*) FROM send_log WHERE client_ref LIKE 'survey:%'").pluck().get()).toBe(0);
    expect(sms(r)).toEqual([]);
    expect(r.db.prepare("SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ? AND direction = 'out' AND author_kind = 'workflow'").pluck().get(id)).toBe(0);

    // resolved again, as the app resolves a thread: a skipped row counts for no recent survey, so this resolve is queued
    at('11:10');
    updateConversation(r.db, id, { status: 'resolved' }, { kind: 'system' });
    at('11:11');
    expect(await tick(r)).toEqual({ queued: 1, sent: 0, skipped: 0, expired: 0 });
    expect(rows(r).map((x) => [x.state, x.reason])).toEqual([['skipped', 'reopened'], ['due', null]]);
    at('12:11');
    expect(await tick(r)).toEqual({ queued: 0, sent: 1, skipped: 0, expired: 0 });
    expect(rows(r).map((x) => [x.state, x.reason])).toEqual([['skipped', 'reopened'], ['sent', null]]);
    expect(sms(r).map((m) => [m.to, m.body])).toEqual([[phone, EN]]);
  });

  it('unanswered after 72 h it expires', async () => {
    const r = await rig({ delay: 15 });
    await tick(r);
    resolved(r, { from: '10:00', to: '10:05' });
    at('10:06');
    await tick(r);
    at('10:20');
    expect(await tick(r)).toMatchObject({ sent: 1, expired: 0 });
    expect(rows(r)[0]).toMatchObject({ state: 'sent', sent_at: '2026-11-10T17:20:00.000Z' });

    // 71 h 59 min after it went, it is still open to an answer; at 72 h it is closed
    clockMs = Date.parse('2026-11-10T17:20:00.000Z') + 72 * HOUR - MINUTE;
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    expect(rows(r)[0]!.state).toBe('sent');
    clockMs = Date.parse('2026-11-10T17:20:00.000Z') + 72 * HOUR;
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 1 });
    expect(rows(r)[0]).toMatchObject({ state: 'expired', score: null });
    expect(await tick(r)).toMatchObject({ expired: 0 });
  });

  it('a resolve while off is never queued', async () => {
    const r = await rig({ on: false });
    // off by default: nothing is stored
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    const first = resolved(r, { from: '10:00', to: '10:05' });
    at('10:06');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    expect(rows(r)).toEqual([]);
    // the cursor moved past the resolve, so turning the survey on later does not queue it
    expect(readCursor(r.db)).toBe(newestEvent(r));
    writeSurveySettings(r.db, { enabled: true, delay_minutes: 60 });
    at('10:10');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    expect(rows(r)).toEqual([]);
    expect(getConversation(r.db, first.id)?.status).toBe('resolved');

    // a value that cannot be read never turns the survey on
    for (const bad of ['not json', '{"enabled":"yes","delay_minutes":60}', '{"enabled":true,"delay_minutes":5}', '{"enabled":true,"delay_minutes":1441}', '{"enabled":true}', '[true]', 'null', '"on"']) {
      r.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(bad, 'survey_settings');
      resolved(r, { from: '10:20', to: '10:25' });
      at('10:26');
      expect(await tick(r), bad).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
      expect(rows(r), bad).toEqual([]);
    }
  });

  it('the first tick starts at the newest event: a thread resolved before it is never surveyed', async () => {
    const r = await rig();
    resolved(r, { from: '08:00', to: '08:05' });
    at('10:00');
    expect(readCursor(r.db)).toBeNull();
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    expect(readCursor(r.db)).toBe(newestEvent(r));
    at('10:01');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    expect(rows(r)).toEqual([]);
  });

  it('a resolve is passed over, with no row, when it is not for a survey, and counted as skipped', async () => {
    const r = await rig();
    await tick(r);
    // a conversation of the demo history is never surveyed live
    const demo = resolved(r, { from: '09:00', to: '09:05' });
    r.db.prepare('UPDATE conversations SET demo = 1 WHERE id = ?').run(demo.id);
    // a webchat visitor, an emergency and a complaint inside the episode
    resolved(r, { from: '09:10', to: '09:15', channel: 'webchat', address: 'visitor_one' });
    resolved(r, { from: '09:20', to: '09:25', handoff: 'card:emergency' });
    resolved(r, { from: '09:30', to: '09:35', handoff: 'card:complaint' });
    // an opted-out address
    const optedOut = resolved(r, { from: '09:40', to: '09:45' });
    r.db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('sms', ?, '2026-11-01T00:00:00.000Z')").run(optedOut.phone);
    // a money hand-off, and a hand-off for no card at all, do not stop a survey
    const money = resolved(r, { from: '09:50', to: '09:55', handoff: 'card:money' });
    at('09:56');
    expect(await tick(r)).toEqual({ queued: 1, sent: 0, skipped: 5, expired: 0 });
    expect(rows(r).map((x) => x.conversation_id)).toEqual([money.id]);
    // and the reasons are in the log's counts, never an address
    expect(JSON.stringify(r.log.lines().filter((l) => l.msg === 'survey tick'))).toContain('"emergency_or_complaint":2');
    expect(r.log.text()).not.toContain(optedOut.phone);
  });

  it('an emergency in an earlier episode of a thread does not stop the survey of a later one', async () => {
    const r = await rig();
    await tick(r);
    const phone = nextPhone();
    const first = resolved(r, { phone, from: '08:00', to: '08:05', handoff: 'card:emergency' });
    at('08:10');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 1, expired: 0 });
    // the patient comes back in the afternoon, and that visit's conversation goes well
    at('14:00');
    recordInbound(r.db, { channel: 'sms', address: phone, body: 'thank you, one more question' });
    clockMs += MINUTE;
    recordOutbound(r.db, first.id, { body: 'sure', author: { kind: 'assistant' }, delivery: 'sent' });
    clockMs += MINUTE;
    updateConversation(r.db, first.id, { status: 'resolved' }, { kind: 'system' });
    at('14:10');
    expect(await tick(r)).toMatchObject({ queued: 1, skipped: 0 });
    expect(rows(r)[0]).toMatchObject({ conversation_id: first.id, resolved_at: '2026-11-10T21:02:00.000Z' });
  });

  it('two resolves of one address inside the delay send one survey', async () => {
    const r = await rig();
    await tick(r);
    const phone = nextPhone();
    const first = resolved(r, { phone, from: '09:00', to: '09:05' });
    at('09:10');
    expect(await tick(r)).toMatchObject({ queued: 1, skipped: 0 });
    // the patient writes again and the thread is resolved a second time before the first survey went
    at('09:20');
    recordInbound(r.db, { channel: 'sms', address: phone, body: 'one more thing' });
    clockMs += 5 * MINUTE;
    updateConversation(r.db, first.id, { status: 'resolved' }, { kind: 'system' });
    at('09:30');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 1, expired: 0 });
    expect(rows(r)).toHaveLength(1);
    at('10:10');
    expect(await tick(r)).toMatchObject({ sent: 1 });
    expect(sms(r)).toHaveLength(1);

    // a survey that was skipped does not count as one sent: the next resolve of that address may be asked
    r.db.prepare("UPDATE survey_requests SET state = 'skipped', reason = 'failed', sent_at = NULL").run();
    at('11:00');
    recordInbound(r.db, { channel: 'sms', address: phone, body: 'hello again' });
    clockMs += 5 * MINUTE;
    updateConversation(r.db, first.id, { status: 'resolved' }, { kind: 'system' });
    at('11:10');
    expect(await tick(r)).toMatchObject({ queued: 1, skipped: 0 });
  });

  it('a Spanish-speaking patient is asked in Spanish, and an email goes with its subject', async () => {
    const r = await rig({ delay: 15 });
    await tick(r);
    const phone = nextPhone();
    addCrmPatient(r.db, { id: 'p_es', phone, preferred_language: 'es' });
    const es = resolved(r, { phone, from: '09:00', to: '09:05' });
    r.db.prepare('UPDATE conversations SET patient_id = ? WHERE id = ?').run('p_es', es.id);
    resolved(r, { from: '09:10', to: '09:15', channel: 'email', address: 'wren.invented@example.com' });
    // the Spanish thread's survey is due at 09:20, the email's at 09:30
    at('09:20');
    expect(await tick(r)).toMatchObject({ queued: 2, sent: 1 });
    at('09:40');
    expect(await tick(r)).toMatchObject({ queued: 0, sent: 1 });
    expect(sms(r).map((m) => [m.to, m.body])).toEqual([[phone, ES]]);
    expect(emails(r).map((m) => [m.to, m.subject, m.body])).toEqual([['wren.invented@example.com', 'How did we do?', EN]]);
  });

  it('a failed send, and a send that throws, are skipped as failed and never retried', async () => {
    const r = await rig({ delay: 15 });
    await tick(r);
    const calls: string[] = [];
    swapSms(r, async (to) => {
      calls.push(to);
      throw new ChannelError('unavailable');
    });
    resolved(r, { from: '09:00', to: '09:05' });
    at('09:10');
    await tick(r);
    at('09:40');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 1, expired: 0 });
    expect(states(r)).toEqual([['skipped', 'failed']]);

    // the gate itself throws for the second one (its registry is down)
    resolved(r, { from: '09:50', to: '09:55' });
    at('10:00');
    await tick(r);
    r.deps.channels = {
      forChannel: () => {
        throw new Error('registry down: +16025550199');
      },
      reload: () => {},
      webhookSecret: () => null,
    };
    at('10:20');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 1, expired: 0 });
    expect(states(r)).toEqual([
      ['skipped', 'failed'],
      ['skipped', 'failed'],
    ]);
    at('12:40');
    await tick(r);
    expect(calls).toHaveLength(1);
    // only the error's class is logged, never its message
    expect(r.log.text()).not.toContain('registry down');
    expect(r.log.text()).toContain('"err_class":"Error"');
  });

  it('a claimed row whose conversation is gone is skipped, and the next row still sends', async () => {
    const r = await rig();
    await tick(r);
    const gone = resolved(r, { from: '09:00', to: '09:05' });
    const kept = resolved(r, { from: '09:10', to: '09:15' });
    at('09:20');
    expect(await tick(r)).toMatchObject({ queued: 2 });
    expect(states(r)).toEqual([['due', null], ['due', null]]);

    // Nothing deletes a conversation in the app: the row is made to point at none, as a removal after the claim would leave it
    r.db.pragma('foreign_keys = OFF');
    r.db.prepare('DELETE FROM conversations WHERE id = ?').run(gone.id);
    r.db.pragma('foreign_keys = ON');

    at('10:20');
    // a throw would fail the whole tick: it is caught here so the assertion below names what the tick did
    const result = await tick(r).catch((e: unknown) => `threw ${e instanceof Error ? e.constructor.name : 'a non-error'}`);
    expect(result).toEqual({ queued: 0, sent: 1, skipped: 1, expired: 0 });
    expect(states(r)).toEqual([['skipped', 'failed'], ['sent', null]]);
    expect(sms(r).map((m) => [m.to, m.body])).toEqual([[kept.phone, EN]]);
    // the warn line holds the row's id and a class, never the address
    const warn = r.log.lines().find((l) => l.survey_id === 1);
    expect(warn).toMatchObject({ level: 40, survey_id: 1, err_class: 'ConversationMissing' });
    expect(r.log.text()).not.toContain(gone.phone);
  });

  it('a survey still due when the survey is switched off is skipped, never sent later', async () => {
    const r = await rig();
    await tick(r);
    resolved(r, { from: '09:00', to: '09:05' });
    at('09:10');
    await tick(r);
    writeSurveySettings(r.db, { enabled: false, delay_minutes: 60 });
    at('10:10');
    expect(await tick(r)).toEqual({ queued: 0, sent: 0, skipped: 1, expired: 0 });
    expect(states(r)).toEqual([['skipped', 'off']]);
    writeSurveySettings(r.db, { enabled: true, delay_minutes: 60 });
    at('11:10');
    await tick(r);
    expect(sms(r)).toEqual([]);
  });

  it('a restart gives back the rows left sending, and the job stops after its round', async () => {
    const r = await rig();
    await tick(r);
    resolved(r, { from: '09:00', to: '09:05' });
    at('09:10');
    await tick(r);
    // a process died between the claim and the answer
    r.db.prepare("UPDATE survey_requests SET state = 'sending' WHERE id = 1").run();
    at('09:20');
    const job = startSurveyJob(r.deps, { intervalMs: 3_600_000 });
    await job.stop();
    expect(states(r)).toEqual([['due', null]]);
    expect(sms(r)).toEqual([]);
  });
});

it('no survey follows a hand-off placed on an emergency scenario or the complaint scenario, as none follows their cards', async () => {
  const r = await rig();
  await tick(r);
  // The vias the engine writes for an emergency or a complaint: the two cards', and the placed scenarios' own keys
  // (emergency_broken_tooth is also the screening's, assistant/screening.ts)
  resolved(r, { from: '09:00', to: '09:05', handoff: 'card:emergency' });
  resolved(r, { from: '09:10', to: '09:15', handoff: 'card:complaint' });
  resolved(r, { from: '09:20', to: '09:25', handoff: 'emergency_broken_tooth' });
  resolved(r, { from: '09:30', to: '09:35', handoff: 'complaint' });
  // A hand-off placed on any other scenario, or on another card, is surveyed
  const reschedule = resolved(r, { from: '09:40', to: '09:45', handoff: 'reschedule' });
  const money = resolved(r, { from: '09:50', to: '09:55', handoff: 'card:money' });
  at('09:56');
  expect(await tick(r)).toEqual({ queued: 2, sent: 0, skipped: 4, expired: 0 });
  expect(rows(r).map((x) => x.conversation_id).sort((a, b) => a - b)).toEqual([reschedule.id, money.id].sort((a, b) => a - b));
});
