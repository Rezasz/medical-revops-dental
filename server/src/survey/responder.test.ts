import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, buildTestApp, captureLogger, fakeChatModel, makeDeps, type CapturedLog, type TestDeps } from '../../test/helpers.js';
import { createAssistantEngine } from '../assistant/engine.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { PRACTICE_TIME_ZONE, type ConversationRow } from '../contracts.js';
import { getConversation, recordInbound, recordOutbound, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { addressKey, setOutreachPaused } from '../gate/gate.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { runSurveyTick } from './job.js';
import { createSurveyResponder } from './responder.js';
import { wireServices } from '../services.js';
import { writeSurveySettings } from './settings.js';

// The clock is Tuesday 2026-11-10 10:00 in Phoenix. Patients are invented; the numbers are +1 602 555 01xx.
const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SENT_AT = phx('2026-11-10', '10:00');
let clockMs = SENT_AT;
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  deps: TestDeps;
  db: Db;
  log: CapturedLog;
  sent: { to: string; body: string }[];
}

function rig(): Rig {
  clockMs = SENT_AT;
  setClockForTests(() => clockMs);
  const log = captureLogger();
  const { deps, tmp } = makeDeps({ log: log.log });
  cleanups.push(async () => {
    await deps.connectors.close();
    tmp.cleanup();
  });
  createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
  const sent: Rig['sent'] = [];
  const inner: ChannelRegistry = deps.channels;
  const sms: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ to, body: content.body });
      return { provider_message_id: `sms_${sent.length}` };
    },
  };
  deps.channels = { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
  return { deps, db: tmp.db, log, sent };
}

let seq = 40;
interface Thread {
  id: number;
  phone: string;
  survey: number;
}

/**
 * A thread that was resolved, surveyed (the survey `sent` at 10:00 today) and written to by the patient since, which
 * reopened it. The survey row is written the way the job leaves it, so this file tests the responder alone.
 */
function surveyed(r: Rig, o: { patient?: 'es' } = {}): Thread {
  seq += 1;
  const phone = `+160255501${seq}`;
  clockMs = SENT_AT - 2 * HOUR;
  const id = recordInbound(r.db, { channel: 'sms', address: phone, body: 'hello there' }).conversation.id;
  recordOutbound(r.db, id, { body: 'hi', author: { kind: 'assistant' }, delivery: 'sent' });
  updateConversation(r.db, id, { status: 'resolved' }, { kind: 'system' });
  if (o.patient === 'es') {
    addCrmPatient(r.db, { id: `p_${seq}`, phone, preferred_language: 'es' });
    r.db.prepare('UPDATE conversations SET patient_id = ? WHERE id = ?').run(`p_${seq}`, id);
  }
  clockMs = SENT_AT;
  const survey = Number(
    r.db
      .prepare(
        `INSERT INTO survey_requests (conversation_id, resolved_at, handled_by, channel, address_key, state, send_at, sent_at, created_at)
         VALUES (?, ?, 'assistant', 'sms', ?, 'sent', ?, ?, ?)`,
      )
      .run(id, new Date(SENT_AT - 2 * HOUR).toISOString(), addressKey('sms', phone), new Date(SENT_AT).toISOString(), new Date(SENT_AT).toISOString(), new Date(SENT_AT - 2 * HOUR).toISOString()).lastInsertRowid,
  );
  return { id, phone, survey };
}

/** The patient writes `after` ms after the survey went, and the responder reads it. */
async function answers(r: Rig, t: Thread, after: number, texts: string[], dryRun = false) {
  clockMs = SENT_AT + after;
  for (const body of texts) recordInbound(r.db, { channel: 'sms', address: t.phone, body });
  const c = getConversation(r.db, t.id) as ConversationRow;
  return createSurveyResponder(r.deps).respond(c, texts, { dryRun, signal: new AbortController().signal });
}

const row = (r: Rig, id: number) => r.db.prepare('SELECT state, score, answered_at FROM survey_requests WHERE id = ?').get(id) as { state: string; score: number | null; answered_at: string | null };
const events = (r: Rig, id: number, type: string): Record<string, unknown>[] =>
  (r.db.prepare('SELECT actor_kind, detail FROM conversation_events WHERE conversation_id = ? AND type = ? ORDER BY id').all(id, type) as { actor_kind: string; detail: string }[]).map((e) => ({ actor_kind: e.actor_kind, ...(JSON.parse(e.detail) as Record<string, unknown>) }));

describe('the survey responder', () => {
  it('a 1–5 reply within 72 h is the answer, with a thank-you', async () => {
    const r = rig();
    const t = surveyed(r);
    // 71 h 59 min after the survey went: still an answer
    const res = await answers(r, t, 71 * HOUR + 59 * MINUTE, ['4 stars']);
    expect(res).toMatchObject({ handled: true, reply: 'Thank you for letting us know.' });
    expect(row(r, t.survey)).toEqual({ state: 'answered', score: 4, answered_at: new Date(SENT_AT + 71 * HOUR + 59 * MINUTE).toISOString() });
    // a satisfied answer leaves nothing for the inbox: the thread the reply reopened is resolved again
    expect(getConversation(r.db, t.id)?.status).toBe('resolved');
    // (the setup resolved it once, the patient's message reopened it, and the responder resolved it again)
    expect(events(r, t.id, 'status').map((e) => [e.from, e.to])).toEqual([
      ['open', 'resolved'],
      ['open', 'resolved'],
    ]);
    expect(r.log.text()).not.toContain(t.phone);

    // 72 h 1 min after it went, with the row still sent (no tick has expired it yet): not an answer
    const late = surveyed(r);
    expect(await answers(r, late, 72 * HOUR + MINUTE, ['5'])).toEqual({ handled: false });
    expect(row(r, late.survey)).toEqual({ state: 'sent', score: null, answered_at: null });
    // and exactly 72 h is closed too
    const edge = surveyed(r);
    expect(await answers(r, edge, 72 * HOUR, ['5'])).toEqual({ handled: false });
    expect(row(r, edge.survey).state).toBe('sent');
  });

  it('1 or 2 hands the thread to the front office', async () => {
    const r = rig();
    for (const score of [1, 2] as const) {
      const t = surveyed(r);
      const res = await answers(r, t, HOUR, [String(score)]);
      expect(res).toMatchObject({ handled: true, reply: 'Thank you for letting us know.' });
      expect(row(r, t.survey)).toMatchObject({ state: 'answered', score });
      // the thread stays open on the front office's team, with the note and the event of FD-29's hand-off
      const conversation = getConversation(r.db, t.id) as ConversationRow;
      expect(conversation.status).toBe('open');
      expect(r.db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(conversation.team_id)).toBe('front_office');
      expect(events(r, t.id, 'handoff')).toEqual([{ actor_kind: 'system', team: 'front_office', via: 'survey' }]);
      const notes = r.db.prepare("SELECT body FROM conversation_messages WHERE conversation_id = ? AND kind = 'note'").pluck().all(t.id);
      expect(notes).toEqual([`Survey answer: ${score} of 5`]);
    }
    // a 3 hands nothing off
    const three = surveyed(r);
    await answers(r, three, HOUR, ['3']);
    expect(events(r, three.id, 'handoff')).toEqual([]);
    expect(getConversation(r.db, three.id)?.status).toBe('resolved');
  });

  it('other text and a second answer are not handled', async () => {
    const r = rig();
    const t = surveyed(r);
    for (const text of ['thanks!', '5 but the wait was long', '10', '5/5', 'five', 'when are you open?', '', '0', '6']) {
      expect(await answers(r, t, HOUR, [text]), JSON.stringify(text)).toEqual({ handled: false });
    }
    // a turn of several messages that do not all read as one score
    expect(await answers(r, t, HOUR, ['5', '4'])).toEqual({ handled: false });
    expect(await answers(r, t, HOUR, ['5', 'thanks'])).toEqual({ handled: false });
    expect(row(r, t.survey)).toEqual({ state: 'sent', score: null, answered_at: null });
    expect(getConversation(r.db, t.id)?.status).toBe('open');

    // the same score in every message is one answer
    expect(await answers(r, t, HOUR, ['4', '4 stars'])).toMatchObject({ handled: true });
    expect(row(r, t.survey)).toMatchObject({ state: 'answered', score: 4 });
    // a second answer is a message like any other
    expect(await answers(r, t, 2 * HOUR, ['1'])).toEqual({ handled: false });
    expect(row(r, t.survey)).toMatchObject({ state: 'answered', score: 4 });
    expect(events(r, t.id, 'handoff')).toEqual([]);

    // a number on a thread no survey went to, and on an expired or skipped survey, is not an answer
    const expired = surveyed(r);
    r.db.prepare("UPDATE survey_requests SET state = 'expired' WHERE id = ?").run(expired.survey);
    expect(await answers(r, expired, HOUR, ['5'])).toEqual({ handled: false });
    const skipped = surveyed(r);
    r.db.prepare("UPDATE survey_requests SET state = 'skipped', reason = 'failed', sent_at = NULL WHERE id = ?").run(skipped.survey);
    expect(await answers(r, skipped, HOUR, ['5'])).toEqual({ handled: false });
    seq += 1;
    const stranger = recordInbound(r.db, { channel: 'sms', address: `+160255501${seq}`, body: '5' }).conversation;
    expect(await createSurveyResponder(r.deps).respond(stranger, ['5'], { dryRun: false, signal: new AbortController().signal })).toEqual({ handled: false });
  });

  it('a Spanish-speaking patient is thanked in Spanish', async () => {
    const r = rig();
    const t = surveyed(r, { patient: 'es' });
    expect(await answers(r, t, HOUR, ['5 estrellas'])).toMatchObject({ handled: true, reply: 'Gracias por decírnoslo.' });
  });

  it('a dry turn answers with the thanks and writes nothing', async () => {
    const r = rig();
    const low = surveyed(r);
    const res = await answers(r, low, HOUR, ['2'], true);
    expect(res).toMatchObject({ handled: true, reply: 'Thank you for letting us know.' });
    expect(row(r, low.survey)).toEqual({ state: 'sent', score: null, answered_at: null });
    expect(events(r, low.id, 'handoff')).toEqual([]);
    expect(getConversation(r.db, low.id)?.status).toBe('open');
    // a dry turn on a thread with no survey is not handled, as a real one is not
    seq += 1;
    const stranger = recordInbound(r.db, { channel: 'sms', address: `+160255501${seq}`, body: '5' }).conversation;
    expect(await createSurveyResponder(r.deps).respond(stranger, ['5'], { dryRun: true, signal: new AbortController().signal })).toEqual({ handled: false });
  });

  it('two answers at once are one answer', async () => {
    const r = rig();
    const t = surveyed(r);
    clockMs = SENT_AT + HOUR;
    recordInbound(r.db, { channel: 'sms', address: t.phone, body: '2' });
    const c = getConversation(r.db, t.id) as ConversationRow;
    const responder = createSurveyResponder(r.deps);
    const o = { dryRun: false, signal: new AbortController().signal };
    const results = await Promise.all([responder.respond(c, ['2'], o), responder.respond(c, ['2'], o)]);
    expect(results.filter((x) => x.handled)).toHaveLength(1);
    expect(events(r, t.id, 'handoff')).toHaveLength(1);
    expect(row(r, t.survey)).toMatchObject({ state: 'answered', score: 2 });
  });

  it('through the assistant, paused: the thanks reaches the patient on the resolved thread, once, and no new survey follows', async () => {
    const r = rig();
    setOutreachPaused(r.db, false);
    r.deps.chatModel = fakeChatModel(async () => {
      throw new Error('the model is never asked');
    });
    const engine = createAssistantEngine(r.deps);
    r.deps.assistant = engine;
    r.deps.replyResponders = [createSurveyResponder(r.deps)];
    const t = surveyed(r);
    // the job has read everything up to here, so the resolve the answer makes is the next thing it reads
    writeSurveySettings(r.db, { enabled: true, delay_minutes: 15 });
    expect(await runSurveyTick(r.deps, new Date(clockMs))).toEqual({ queued: 0, sent: 0, skipped: 0, expired: 0 });
    // the assistant is paused on this thread: the responders still run (FD-30)
    updateConversation(r.db, t.id, { assistant: 'paused', assistant_paused_until: new Date(SENT_AT + 6 * HOUR).toISOString() }, { kind: 'system' });
    clockMs = SENT_AT + HOUR;
    const id = recordInbound(r.db, { channel: 'sms', address: t.phone, body: '5' }).conversation.id;
    expect(id).toBe(t.id);
    clockMs += 1_000;
    const turn = await engine.runTurn(id, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('replied');
    expect(r.sent.map((m) => m.body).join('|')).toContain('Thank you for letting us know.');
    expect(r.sent).toHaveLength(1);
    expect(row(r, t.survey)).toMatchObject({ state: 'answered', score: 5 });
    expect(getConversation(r.db, id)?.status).toBe('resolved');

    // the job does not ask this patient again for the resolve the answer made: it is inside the 30 days
    clockMs += HOUR;
    expect(await runSurveyTick(r.deps, new Date(clockMs))).toEqual({ queued: 0, sent: 0, skipped: 1, expired: 0 });
    expect(r.db.prepare('SELECT COUNT(*) FROM survey_requests').pluck().get()).toBe(1);
  });

  it("the wired responders end with the survey's", async () => {
    // FD-30's seam answers in order, first match: the survey's bare 1-5 reading goes last, after the other responders.
    const t = await buildTestApp();
    cleanups.push(() => t.cleanup());
    wireServices(t.deps, { keep: ['chatModel', 'connectors'] });
    const keys = (t.deps.replyResponders ?? []).map((x) => x.key);
    expect(keys.length).toBeGreaterThan(1);
    expect(keys.at(-1)).toBe('survey');
    expect(keys.filter((k) => k === 'survey')).toHaveLength(1);
  });
});
