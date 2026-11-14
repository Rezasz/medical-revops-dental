import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, tmpDb, type TestApp, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type LiveReport } from '../contracts.js';
import { addEvent, recordInbound, recordOutbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { satisfactionBy } from './stats.js';

// The clock is Tuesday 2026-11-10 10:00 in Phoenix. Patients are invented; the numbers are +1 602 555 01xx.
const TUE = '2026-11-10';
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
function at(date: string, time: string): void {
  const ms = phx(date, time).getTime();
  setClockForTests(() => ms);
}

let tmp: TmpDb | undefined;
let t: TestApp | undefined;
afterEach(async () => {
  tmp?.cleanup();
  tmp = undefined;
  await t?.cleanup();
  t = undefined;
  setClockForTests(null);
});

let seq = 0;
/** One answered (or other) survey row on a thread of its own: the table is written the way the store holds it. */
function survey(db: Db, o: { handled_by: string; resolved_at: string; score?: number | null; state?: string; demo?: boolean; conversation?: number }): void {
  seq += 1;
  const conversation = o.conversation ?? recordInbound(db, { channel: 'sms', address: `+160255501${String(seq).padStart(2, '0')}`, body: 'hello' }).conversation.id;
  const answered = (o.state ?? 'answered') === 'answered';
  db.prepare(
    `INSERT INTO survey_requests (conversation_id, resolved_at, handled_by, channel, address_key, state, send_at, sent_at, score, answered_at, demo, created_at)
     VALUES (?, ?, ?, 'sms', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    conversation,
    o.resolved_at,
    o.handled_by,
    `key_${seq}`,
    o.state ?? 'answered',
    o.resolved_at,
    o.resolved_at,
    answered ? (o.score ?? 5) : null,
    answered ? o.resolved_at : null,
    o.demo ? 1 : 0,
    o.resolved_at,
  );
}

describe('satisfactionBy', () => {
  it('averages per handler in range; null without answers', () => {
    at(TUE, '10:00');
    tmp = tmpDb();
    const db = tmp.db;
    const from = phx('2026-11-04', '00:00');
    const to = phx('2026-11-11', '00:00');
    survey(db, { handled_by: 'assistant', resolved_at: '2026-11-05T17:00:00.000Z', score: 5 });
    survey(db, { handled_by: 'assistant', resolved_at: '2026-11-06T17:00:00.000Z', score: 4 });
    survey(db, { handled_by: 'assistant', resolved_at: '2026-11-07T17:00:00.000Z', score: 4 });
    survey(db, { handled_by: 'front_office', resolved_at: '2026-11-08T17:00:00.000Z', score: 3 });
    // the range is [from, to): the first instant counts, the last does not
    survey(db, { handled_by: 'billing', resolved_at: from.toISOString(), score: 2 });
    survey(db, { handled_by: 'billing', resolved_at: to.toISOString(), score: 5 });
    // outside the range, unanswered, and expired rows are not answers
    survey(db, { handled_by: 'assistant', resolved_at: '2026-10-20T17:00:00.000Z', score: 1 });
    survey(db, { handled_by: 'front_office', resolved_at: '2026-11-08T18:00:00.000Z', state: 'sent' });
    survey(db, { handled_by: 'front_office', resolved_at: '2026-11-08T19:00:00.000Z', state: 'expired' });
    survey(db, { handled_by: 'front_office', resolved_at: '2026-11-08T20:00:00.000Z', state: 'skipped' });
    // the demo history's answers count: the demo shows them
    survey(db, { handled_by: 'front_office', resolved_at: '2026-11-09T17:00:00.000Z', score: 5, demo: true });

    const by = satisfactionBy(db, from, to);
    expect(by.get('assistant')).toEqual({ average: (5 + 4 + 4) / 3, answers: 3 });
    expect(by.get('front_office')).toEqual({ average: 4, answers: 2 });
    expect(by.get('billing')).toEqual({ average: 2, answers: 1 });
    expect([...by.keys()].sort()).toEqual(['assistant', 'billing', 'front_office']);

    // a handler with no answers has no entry: the report shows null
    expect(by.get('clinical')).toBeUndefined();
    expect(satisfactionBy(db, phx('2026-12-01', '00:00'), phx('2026-12-08', '00:00')).size).toBe(0);
  });
});

describe('the live report', () => {
  it("the live report shows each handler's average and answers", async () => {
    at(TUE, '10:00');
    t = await buildTestApp();
    const { app, db } = t;
    const quill = seedAgent(db, { first_name: 'Quill', last_name: 'Invented' });
    createTeam(db, { key: 'front_office', name: 'Front office' });
    createTeam(db, { key: 'billing', name: 'Billing' });
    const cookie = authCookie(app, db, { kind: 'staff', staff_id: quill.id, role: 'staff' });

    // two handled threads in the week: the assistant answered one, billing took the other
    at(TUE, '09:00');
    const a = recordInbound(db, { channel: 'sms', address: '+16025550141', body: 'hello' }).conversation.id;
    recordOutbound(db, a, { body: 'hi', author: { kind: 'assistant' }, delivery: 'sent' });
    at(TUE, '09:30');
    const b = recordInbound(db, { channel: 'sms', address: '+16025550142', body: 'hello' }).conversation.id;
    addEvent(db, b, 'handoff', { team: 'billing', via: 'hours' }, { kind: 'assistant' });
    at(TUE, '10:00');

    // answers in the week on two handlers (the assistant's average is 4.5), and one outside it
    // (on the two threads above: another thread would be one more episode in the report)
    survey(db, { conversation: a, handled_by: 'assistant', resolved_at: '2026-11-09T17:00:00.000Z', score: 5 });
    survey(db, { conversation: a, handled_by: 'assistant', resolved_at: '2026-11-09T18:00:00.000Z', score: 4 });
    survey(db, { conversation: b, handled_by: 'billing', resolved_at: '2026-11-10T16:00:00.000Z', score: 3 });
    survey(db, { conversation: a, handled_by: 'assistant', resolved_at: '2026-11-03T16:00:00.000Z', score: 1 });

    const res = await app.inject({ method: 'GET', url: '/api/reports/live?range=7d', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as LiveReport;
    expect(body.handled.map((h) => [h.key, h.satisfaction])).toEqual([
      ['assistant', { average: 4.5, answers: 2 }],
      ['front_office', null],
      ['billing', { average: 3, answers: 1 }],
    ]);

    // a month holds the older answer too
    const month = (await app.inject({ method: 'GET', url: '/api/reports/live?range=30d', headers: { cookie } })).json() as LiveReport;
    expect(month.handled.find((h) => h.key === 'assistant')?.satisfaction).toEqual({ average: (5 + 4 + 1) / 3, answers: 3 });
  });
});
