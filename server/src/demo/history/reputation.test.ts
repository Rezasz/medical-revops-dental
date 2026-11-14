import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FOLLOW_UP_NOTE } from '../../reputation/suggest.js';
import { weekdayOf, type LocalDate } from '../../lib/time.js';
import type { TmpDb } from '../../../test/helpers.js';
import { callsPart } from './calls.js';
import { episodesPart } from './episodes.js';
import { executeDay } from './execute.js';
import { fakeContext, planDay, windowDays } from './fake-context.js';
import { growthContext, growthDb } from './fake-growth.js';
import { fillsPart } from './fills.js';
import { instantAt, minuteOfDay, practiceDay, routesOf, textAddress, threadKey } from './plan.js';
import { reputationPart } from './reputation.js';
import type { HistoryAction, HistoryContext, HistoryReview } from './types.js';
import { workflowsPart } from './workflows.js';

// The reputation part (FD-102 Part 3): the one private follow-up on a low review, over a context of invented data and through the real
// writer. Every bound is a literal of this test. The expected side is written by FD-78's own `routesOf` and planners (which threads are
// busy on a day) and by the context's own reviews, never by the part.

const FOUR = [episodesPart, callsPart, workflowsPart, fillsPart];
const isWeekday = (d: LocalDate): boolean => weekdayOf(d) !== 'sat' && weekdayOf(d) !== 'sun';
const between = (value: number, low: number, high: number, what: string): void => {
  expect(value, `${what} = ${value}`).toBeGreaterThanOrEqual(low);
  expect(value, `${what} = ${value}`).toBeLessThanOrEqual(high);
};

const base = fakeContext({ free: 40 });
const weekdays = windowDays(base).filter(isWeekday);

/** The patients whose thread a day's FD-78 parts or booking routes use, on the day and the one either side of it. */
function busy(c: HistoryContext, day: LocalDate): Set<string> {
  const out = new Set<string>();
  for (const d of windowDays(c).filter((x) => Math.abs(Date.parse(x) - Date.parse(day)) <= 86_400_000)) {
    for (const part of FOUR) for (const a of planDay(c, d, part)) if ((a.kind === 'open' || a.kind === 'inbound') && a.patient_id !== null) out.add(a.patient_id);
  }
  for (const r of routesOf(c).all) if (Math.abs(Date.parse(r.day) - Date.parse(day)) <= 86_400_000) out.add(r.patient.id);
  return out;
}
/** A patient with a text address whose thread nothing else uses around the day. */
const freePatient = (c: HistoryContext, day: LocalDate, skip: string[] = []): string => {
  const used = busy(c, day);
  const p = c.patients.find((x) => textAddress(x, 'sms') !== null && !used.has(x.id) && !skip.includes(x.id));
  if (!p) throw new Error('no free patient');
  return p.id;
};
const review = (id: number, day: LocalDate, minute: number, patient: string | null, rating = 2): HistoryReview => ({
  id,
  platform: 'google',
  rating,
  posted_at: instantAt(day, minute).toISOString(),
  patient_id: patient,
});

// Six low reviews, newest first. Only the fifth can be written: the first names nobody, the second is posted too late in the day for the
// team's text and the patient's answer to fit before close, the third's patient has a thread that exists (history never takes a live
// one), the fourth's thread is a booking's that day. The sixth would also fit, but is older.
const [d1, d2, d3, d4, d5, d6] = weekdays.slice(-12).filter((_, i) => i % 2 === 1).reverse() as [LocalDate, LocalDate, LocalDate, LocalDate, LocalDate, LocalDate];
const plain = growthContext({ free: 40 });
const booked = routesOf(plain).all.find((r) => r.thread.channel === 'sms' && r.day === d4);
const late = freePatient(plain, d2);
const fixed = freePatient(plain, d3);
const fit = freePatient(plain, d5, [late, fixed]);
const older = freePatient(plain, d6, [late, fixed, fit]);
const reviews: HistoryReview[] = [
  review(101, d1, 600, null),
  review(102, d2, 15 * 60 + 40, late),
  review(103, d3, 600, fixed),
  review(104, d4, 600, booked?.patient.id ?? null),
  review(105, d5, 600, fit),
  review(106, d6, 600, older),
];
const taken = new Set([threadKey('sms', textAddress(plain.patients.find((p) => p.id === fixed)!, 'sms') as string)]);
const ctx: HistoryContext = { ...growthContext({ free: 40, reviews }), takenAddresses: taken };
const all = windowDays(ctx).flatMap((day) => planDay(ctx, day, reputationPart).map((a) => ({ day, a })));

let db: { tmp: TmpDb; ctx: HistoryContext } | null = null;
const before = { reviews: 0, review_posts: 0, review_links: 0, audit: 0 };
let counts: ReturnType<typeof executeDay> | null = null;
beforeAll(() => {
  db = growthDb(ctx);
  const real = db.tmp.db;
  const n = (t: string): number => real.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get() as number;
  Object.assign(before, { reviews: n('reviews'), review_posts: n('review_posts'), review_links: n('review_links'), audit: n('audit_log') });
  counts = real.transaction(() => executeDay(real, db!.ctx, d5, planDay(db!.ctx, d5, reputationPart))).immediate();
}, 60_000);
afterAll(() => db?.tmp.cleanup());

describe('the reputation planner', () => {
  it('deterministic and flagged', () => {
    const again: HistoryContext = { ...growthContext({ free: 40, reviews }), takenAddresses: taken };
    for (const day of [d5, d1, d6]) expect(planDay(again, day, reputationPart), day).toEqual(planDay(ctx, day, reputationPart));
    expect(all.length, 'the plan is not empty').toBeGreaterThan(0);
    // Written by the real writer: the item and the thread are flagged, and so is everything that hangs on them
    const real = (db as NonNullable<typeof db>).tmp.db;
    const n = (sql: string): number => real.prepare(sql).pluck().get() as number;
    expect(counts?.operations, 'items opened').toBe(1);
    expect(n("SELECT COUNT(*) FROM conversations WHERE kind = 'operations'"), 'items').toBe(1);
    expect(n('SELECT COUNT(*) FROM conversations WHERE demo = 0'), 'unflagged conversations').toBe(0);
    expect(n('SELECT COUNT(*) FROM conversations WHERE demo = 1'), 'flagged conversations').toBe(2);
    for (const t of ['conversation_messages', 'conversation_events']) {
      expect(n(`SELECT COUNT(*) FROM ${t} t JOIN conversations c ON c.id = t.conversation_id WHERE c.demo = 1`), `${t} on flagged rows`).toBe(n(`SELECT COUNT(*) FROM ${t}`));
    }
    // Part 3 plans no row of its own for a growth table
    expect(all.filter(({ a }) => a.kind === 'row')).toEqual([]);
  });

  it('no review row written', () => {
    const real = (db as NonNullable<typeof db>).tmp.db;
    const n = (t: string): number => real.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get() as number;
    // not vacuous: the follow-up was written beside them
    expect(counts?.operations, 'items opened').toBe(1);
    expect([n('reviews'), n('review_posts'), n('review_links'), n('audit_log')]).toEqual([before.reviews, before.review_posts, before.review_links, before.audit]);
    // and the plan holds nothing that could write them: no reply, no link, no audit
    expect(all.filter(({ a }) => a.kind === 'row' || a.kind === 'draft')).toEqual([]);
  });

  it('the private follow-up is on the newest low review with a named patient and room on its day, and ends resolved', () => {
    // Only on the fifth review's day, and nowhere else in the window
    expect([...new Set(all.map(({ day }) => day))]).toEqual([d5]);
    const list = all.map(({ a }) => a);
    const ops = list.filter((a): a is Extract<HistoryAction, { kind: 'operations' }> => a.kind === 'operations');
    expect(ops).toHaveLength(1);
    const item = ops[0] as Extract<HistoryAction, { kind: 'operations' }>;
    expect(item).toMatchObject({
      ops_type: 'review_followup',
      ops_ref: 'review_followup:105',
      title: 'Private follow-up · 2★ Google review',
      payload: { review_id: 105 },
      priority: 'high',
      team_key: 'front_office',
      note: FOLLOW_UP_NOTE,
      patient_id: fit,
    });
    expect(item.actor.kind).toBe('staff');

    // The thread is the patient's own text thread: open, the team's text, the patient's answer, the team's close, then resolved by the same staff member
    const thread = list.filter((a) => a.kind === 'open' || a.kind === 'inbound');
    const address = textAddress(ctx.patients.find((p) => p.id === fit)!, 'sms');
    expect(thread.map((a) => [a.kind, (a as { channel: string }).channel, (a as { address: string }).address])).toEqual([
      ['open', 'sms', address],
      ['inbound', 'sms', address],
    ]);
    expect(list[0]?.kind, 'the episode begins with the thread').toBe('open');
    const out = list.filter((a): a is Extract<HistoryAction, { kind: 'outbound' }> => a.kind === 'outbound');
    expect(out.map((a) => a.author)).toEqual([item.actor, item.actor]);
    const resolves = list.filter((a): a is Extract<HistoryAction, { kind: 'resolve' }> => a.kind === 'resolve');
    expect(resolves.map((a) => [a.item === true, a.actor])).toEqual([
      [false, item.actor],
      [true, item.actor],
    ]);

    // The times: the team's text 20 to 90 minutes after the review, the patient 5 to 40 after it, the close 1 to 5 after that, all before close
    const posted = Date.parse(reviews[4]?.posted_at as string);
    const [text, answer, close] = [out[0] as HistoryAction, thread[1] as HistoryAction, out[1] as HistoryAction].map((a) => a.at.getTime());
    between(((text as number) - posted) / 60_000, 20, 90, 'minutes from the review to the text');
    between(((answer as number) - (text as number)) / 60_000, 5, 40, 'minutes to the answer');
    between(((close as number) - (answer as number)) / 60_000, 1, 5, 'minutes to the close');
    expect(practiceDay(new Date(close as number)), 'the close falls on the review day').toBe(d5);
    expect(minuteOfDay(new Date(close as number)), 'the close is before 16:30').toBeLessThan(16 * 60 + 30);
    expect(minuteOfDay(new Date(text as number)), 'the text is in open hours').toBeGreaterThanOrEqual(7 * 60 + 30);

    // Written by the real writer: both end resolved, the thread holds the three messages and the item its note
    const real = (db as NonNullable<typeof db>).tmp.db;
    const rows = real.prepare('SELECT id, kind, status, priority, patient_id, ops_type, ops_ref, title, demo FROM conversations ORDER BY id').all() as Record<string, unknown>[];
    expect(rows.map((r) => [r.kind, r.status, r.demo])).toEqual([
      ['patient', 'resolved', 1],
      ['operations', 'resolved', 1],
    ]);
    const opsRow = rows.find((r) => r.kind === 'operations') as Record<string, unknown>;
    expect(opsRow).toMatchObject({ priority: 'high', patient_id: fit, ops_type: 'review_followup', ops_ref: 'review_followup:105', title: 'Private follow-up · 2★ Google review' });
    const threadRow = rows.find((r) => r.kind === 'patient') as Record<string, unknown>;
    // (the test database holds no mirror patient, so the thread's own identity link cannot be read here: the address is the thread's)
    expect(real.prepare('SELECT channel, address FROM conversations WHERE id = ?').get(threadRow.id)).toEqual({ channel: 'sms', address });
    const msgs = real.prepare('SELECT direction, author_kind, author_id FROM conversation_messages WHERE conversation_id = ? ORDER BY id').all(threadRow.id) as { direction: string; author_kind: string; author_id: number | null }[];
    expect(msgs.map((m) => [m.direction, m.author_kind])).toEqual([['out', 'staff'], ['in', 'patient'], ['out', 'staff']]);
    const notes = real.prepare("SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ? AND kind = 'note'").pluck().get(opsRow.id) as number;
    expect(notes, 'the item carries FOLLOW_UP_NOTE as its one note').toBe(1);
    const resolvedBy = real.prepare("SELECT actor_kind, actor_id FROM conversation_events WHERE conversation_id = ? AND type = 'status' AND json_extract(detail, '$.to') = 'resolved'").all(opsRow.id);
    expect(resolvedBy).toEqual([{ actor_kind: 'staff', actor_id: (item.actor as { id: number }).id }]);
  });

  it('no follow-up when no review fits, and the count says so', () => {
    const real = (db as NonNullable<typeof db>).tmp;
    const cases: [string, HistoryContext][] = [
      ['no review at all', growthContext({ free: 40 })],
      ['no review names a patient', growthContext({ free: 40, reviews: [review(201, d5, 600, null), review(202, d6, 600, null)] })],
      ['no room on the day', growthContext({ free: 40, reviews: [review(203, d5, 15 * 60 + 40, fit), review(204, d6, 5 * 60, older)] })],
      ['no growth reads at all', fakeContext({ free: 40 })],
    ];
    // A review rated 4 or more is no candidate however it is named
    cases.push(['no low review (a 4-star is not low)', growthContext({ free: 40, reviews: [review(205, d5, 600, fit, 4)] })]);
    // The control: the same review with room (10:00) and a free patient is written, so the empties below are the part's answers
    const control = growthContext({ free: 40, reviews: [review(206, d5, 600, fit)] });
    expect(planDay(control, d5, reputationPart).filter((a) => a.kind === 'operations'), 'the control review is written').toHaveLength(1);
    for (const [what, c] of cases) {
      const planned = windowDays(c).flatMap((day) => planDay(c, day, reputationPart));
      expect(planned, what).toEqual([]);
    }
    // The writer's own count for the days of those reviews stays 0
    const days = [d5, d6];
    for (const day of days) {
      const c = cases[2]?.[1] as HistoryContext;
      const done = real.db.transaction(() => executeDay(real.db, { ...c, growth: (db as NonNullable<typeof db>).ctx.growth }, day, planDay(c, day, reputationPart))).immediate();
      expect(done.operations, `${day} items opened`).toBe(0);
    }
  });
});
