import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addDays, weekdayOf, type LocalDate } from '../../lib/time.js';
import { byEpisode, fakeContext, planAll, planDay, threadOf, windowDays } from './fake-context.js';
import { HISTORY_PARTS } from './parts.js';
import { minuteOfDay, practiceDay } from './plan.js';
import type { HistoryAction } from './types.js';

// The four planners over a context of invented data (FD-78 Part 2). Every bound here is a literal of this test, never
// read from mix.ts: changing a number there must fail these.

const part = (key: string) => HISTORY_PARTS.find((p) => p.key === key) as (typeof HISTORY_PARTS)[number];
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const between = (value: number, low: number, high: number, what: string): void => {
  expect(value, `${what} = ${value}`).toBeGreaterThanOrEqual(low);
  expect(value, `${what} = ${value}`).toBeLessThanOrEqual(high);
};
const isOpen = (at: Date): boolean => {
  const day = practiceDay(at);
  const w = weekdayOf(day);
  const m = minuteOfDay(at);
  return w !== 'sat' && w !== 'sun' && m >= 7 * 60 + 30 && m < 16 * 60 + 30;
};
const isWeekday = (day: LocalDate): boolean => weekdayOf(day) !== 'sat' && weekdayOf(day) !== 'sun';

/** One context, planned once by every part. */
const ctx = fakeContext();
const planned = Object.fromEntries(HISTORY_PARTS.map((p) => [p.key, planAll(ctx, p)])) as Record<string, { day: LocalDate; actions: HistoryAction[] }[]>;
const every = Object.values(planned).flatMap((days) => days.flatMap((d) => d.actions));
const episodes = (key: string): Map<string, HistoryAction[]> => byEpisode((planned[key] ?? []).flatMap((d) => d.actions));

describe('the history planners', () => {
  it("the planners are FD-78's four parts in the plan order, then FD-102's five, then FD-84's survey", () => {
    expect(HISTORY_PARTS.map((p) => p.key)).toEqual(['episodes', 'calls', 'workflows', 'fills', 'website', 'ads', 'reputation', 'content', 'social', 'survey']);
  });

  it('volumes and shares inside their bounds', () => {
    const days = windowDays(ctx);
    expect(days.length).toBe(91);

    // Conversations: about 22 on a weekday, 8 on a Saturday and 4 on a Sunday
    const perDay = (key: string, want: (d: LocalDate) => boolean): number[] =>
      (planned[key] ?? []).filter((d) => want(d.day)).map((d) => new Set(d.actions.map((a) => a.episode)).size);
    between(mean(perDay('episodes', isWeekday)), 21, 23, 'episodes per weekday');
    between(mean(perDay('episodes', (d) => weekdayOf(d) === 'sat')), 7, 9, 'episodes per Saturday');
    between(mean(perDay('episodes', (d) => weekdayOf(d) === 'sun')), 3, 5, 'episodes per Sunday');

    const eps = [...episodes('episodes').values()];
    const resolution = (list: HistoryAction[]): 'handoff' | 'draft' | 'assistant' =>
      list.some((a) => a.kind === 'event' && a.type === 'handoff') ? 'handoff' : list.some((a) => a.kind === 'draft') ? 'draft' : 'assistant';
    const share = (what: string): number => eps.filter((l) => resolution(l) === what).length / eps.length;
    between(share('assistant'), 0.55, 0.72, 'resolved by the assistant alone');
    between(share('handoff'), 0.2, 0.34, 'handed off');
    between(share('draft'), 0.06, 0.14, 'drafts staff approve');
    const first = (list: HistoryAction[]): Date => (list.find((a) => a.kind === 'inbound' || a.kind === 'outbound') as HistoryAction).at;
    between(eps.filter((l) => !isOpen(first(l))).length / eps.length, 0.28, 0.45, 'arriving after hours');
    // Staff answer 85 % inside the promise: of the hand-offs, those with no sweep
    const handoffs = eps.filter((l) => resolution(l) === 'handoff');
    between(handoffs.filter((l) => !l.some((a) => a.kind === 'sweep')).length / handoffs.length, 0.78, 0.92, 'answered inside the promise');
    // Money goes to Billing and an emergency to Clinical at high
    const teams = handoffs.map((l) => (l.find((a) => a.kind === 'event' && a.type === 'handoff') as Extract<HistoryAction, { kind: 'event' }>).detail.team);
    expect(new Set(teams).has('billing')).toBe(true);
    expect(eps.some((l) => l.some((a) => a.kind === 'event' && a.type === 'handoff' && a.detail.via === 'card:emergency' && a.priority === 'urgent'))).toBe(true);

    // Calls: about 14 on a weekday and 3 on a weekend day, about 35 % answered by the agent
    between(mean(perDay('calls', isWeekday)), 12.5, 15.5, 'calls per weekday');
    between(mean(perDay('calls', (d) => !isWeekday(d))), 2.5, 3.5, 'calls per weekend day');
    const rows = every.filter((a) => a.kind === 'row' && a.table === 'calls') as Extract<HistoryAction, { kind: 'row' }>[];
    between(rows.length, 900, 1100, 'calls in 91 days');
    between(rows.filter((r) => r.values.handled_by === 'agent').length / rows.length, 0.28, 0.45, 'calls the agent answers');

    // Workflows per weekday, by kind; a quarter get replies. Recall's sends follow the fake context's 62 recall-routed bookings (62 / 0.18 = 344 over 65 weekdays), not the cap of 12
    const runs = every.filter((a) => a.kind === 'row' && a.table === 'workflow_runs') as Extract<HistoryAction, { kind: 'row' }>[];
    const weekdays = days.filter(isWeekday).length;
    const expected: Record<number, [number, number, number]> = { 11: [4.5, 6, 5.3], 12: [3.5, 4.5, 4], 13: [4.5, 5.5, 5], 14: [2.5, 3.5, 3], 15: [0.5, 1.5, 1], 16: [5.5, 6.5, 6] };
    for (const [id, [low, high]] of Object.entries(expected)) between(runs.filter((r) => r.values.workflow_id === Number(id)).length / weekdays, low, high, `sends per weekday of workflow ${id}`);
    const replied = [...episodes('workflows').values()].filter((l) => l.some((a) => a.kind === 'inbound')).length;
    between(replied / runs.length, 0.18, 0.33, 'sends answered');
    const recall = runs.filter((r) => r.values.workflow_id === 11);
    // 18 % in the plan: the recall sends follow the supply of recall-routed bookings, so the share holds on any context
    between(recall.filter((r) => r.values.exit_reason === 'booked').length / recall.length, 0.15, 0.21, 'recall sends that book');

    // Fills: about two a week, 60 % filled
    const fills = every.filter((a) => a.kind === 'row' && a.table === 'waitlist_fills') as Extract<HistoryAction, { kind: 'row' }>[];
    between(fills.length / (days.length / 7), 1.2, 3.2, 'fills a week');
    between(fills.filter((f) => f.values.state === 'filled').length / fills.length, 0.45, 0.85, 'fills filled');

    // The whole history stays inside its row bound: one action is at most one row (60 000 rows at 91 days)
    expect(every.length).toBeLessThanOrEqual(60_000);
    const conversations = new Set(every.filter((a) => a.kind === 'open' || a.kind === 'inbound').map((a) => `${(a as { channel: string }).channel}:${(a as { address: string }).address}`));
    // about 1 900 in the plan if every episode opened its own; threads are reused two days apart, so fewer
    between(conversations.size, 1200, 2600, 'conversations in 91 days');
  });

  it('everything resolved except up to 12 recent assistant threads with no promise', () => {
    const all = new Map<string, HistoryAction[]>();
    for (const key of Object.keys(planned)) for (const [id, list] of episodes(key)) all.set(id, list);
    const open: string[] = [];
    for (const [id, list] of all) {
      if (threadOf(list) === null) continue; // a send nobody answered, or a fill nobody took: no thread
      if (list.some((a) => a.kind === 'resolve')) continue;
      open.push(id);
    }
    expect(open.length).toBeGreaterThan(0);
    expect(open.length).toBeLessThanOrEqual(12);
    const recentDays = [ctx.to, addDays(ctx.to, -1)];
    for (const id of open) {
      const list = all.get(id) as HistoryAction[];
      expect(recentDays, id).toContain(practiceDay(list[0]?.at as Date));
      // an assistant thread: it never hands off, drafts or books a callback, and its last word is the assistant's
      expect(list.some((a) => a.kind === 'draft' || a.kind === 'sweep' || (a.kind === 'event' && a.type === 'handoff') || (a.kind === 'row' && a.table === 'callbacks')), id).toBe(false);
      const last = list.filter((a) => a.kind === 'outbound').at(-1) as Extract<HistoryAction, { kind: 'outbound' }>;
      expect(last.author.kind, id).toBe('assistant');
    }
    // Where a person was owed an answer, a person gave it: no draft is left pending, no callback left open
    for (const list of all.values()) {
      const draft = list.findIndex((a) => a.kind === 'draft');
      if (draft >= 0) expect(list.slice(draft).some((a) => a.kind === 'outbound' && a.author.kind === 'staff'), 'a draft is approved').toBe(true);
      if (list.some((a) => a.kind === 'event' && a.type === 'handoff')) expect(list.some((a) => (a.kind === 'resolve' && a.actor.kind === 'staff') || (a.kind === 'outbound' && a.author.kind === 'staff')), 'a hand-off is answered').toBe(true);
    }
    const callbacks = every.filter((a) => a.kind === 'row' && a.table === 'callbacks') as Extract<HistoryAction, { kind: 'row' }>[];
    expect(callbacks.length).toBeGreaterThan(0);
    for (const c of callbacks) expect(c.values.state).toBe('done');
    // Nothing is left offering, and nothing is planned inside the anchor's own day
    for (const f of every.filter((a) => a.kind === 'row' && a.table === 'waitlist_fills') as Extract<HistoryAction, { kind: 'row' }>[]) expect(['filled', 'unfilled']).toContain(f.values.state);
    for (const a of every) expect(practiceDay(a.at) <= ctx.to, `${a.episode} ${a.at.toISOString()}`).toBe(true);
  });

  it('one episode per thread, two days apart', () => {
    const taken = ['sms:+16025550101', 'voice:+16025550102'];
    const c = fakeContext({ taken });
    const all: HistoryAction[] = HISTORY_PARTS.flatMap((p) => planAll(c, p).flatMap((d) => d.actions));
    const eps = byEpisode(all);
    const byThread = new Map<string, { episode: string; day: number }[]>();
    for (const [id, list] of eps) {
      // an episode never leaves its own practice day, so a day's transaction is complete
      const days = new Set(list.map((a) => practiceDay(a.at)));
      expect(days.size, id).toBe(1);
      const th = threadOf(list);
      if (th === null) continue;
      const key = `${th.channel}:${th.address}`;
      byThread.set(key, [...(byThread.get(key) ?? []), { episode: id, day: Date.parse(`${[...days][0]}T00:00:00Z`) / 86_400_000 }]);
    }
    expect(byThread.size).toBeGreaterThan(1000);
    let shared = 0;
    for (const [key, list] of byThread) {
      expect(taken, key).not.toContain(key);
      list.sort((a, b) => a.day - b.day);
      for (let i = 1; i < list.length; i++) {
        shared += 1;
        expect((list[i] as { day: number }).day - (list[i - 1] as { day: number }).day, `${key}: ${(list[i - 1] as { episode: string }).episode} then ${(list[i] as { episode: string }).episode}`).toBeGreaterThanOrEqual(2);
      }
      // and an address is one patient's: an episode on it never names another
    }
    expect(shared, 'some threads hold several episodes, so the spacing was tested').toBeGreaterThan(100);
    expect(new Set(eps.keys()).size).toBe(eps.size);
  });

  it('no planned message goes out on a channel that is off for its patient', () => {
    // A third of the patients are off each channel (a contact flag off, or an address that opted out)
    const c = fakeContext({ offShare: 0.35, seed: 777 });
    const patients = new Map(c.patients.map((p) => [p.id, p]));
    const all = HISTORY_PARTS.flatMap((p) => planAll(c, p).flatMap((d) => d.actions));
    let texts = 0;
    let emails = 0;
    let calls = 0;
    for (const [id, list] of byEpisode(all)) {
      const th = threadOf(list);
      if (th === null) continue;
      const patient = th.patient_id === null ? null : patients.get(th.patient_id);
      if (th.channel === 'sms') {
        texts += 1;
        // both sides of the episode: the inbound and the reply go on a thread the patient allows
        expect(patient, id).toBeTruthy();
        expect(patient?.contact.sms, `${id} writes to a patient whose texts are off`).toBe(true);
        expect(th.address, id).toBe(patient?.phone);
      } else if (th.channel === 'email') {
        emails += 1;
        expect(patient, id).toBeTruthy();
        expect(patient?.contact.email, `${id} writes to a patient whose email is off`).toBe(true);
        expect(th.address, id).toBe(patient?.email);
      } else if (th.channel === 'voice' && patient) {
        // a call still uses the phone, whatever the text flag says
        calls += 1;
        expect(th.address, id).toBe(patient.phone);
      }
    }
    expect(texts).toBeGreaterThan(300);
    expect(emails).toBeGreaterThan(20);
    expect(calls).toBeGreaterThan(100);
    // a call to a patient who is off texts exists: the planner does not drop them altogether
    const offCallers = [...byEpisode(all).values()].filter((l) => {
      const th = threadOf(l);
      return th?.channel === 'voice' && th.patient_id !== null && patients.get(th.patient_id)?.contact.sms === false;
    });
    expect(offCallers.length).toBeGreaterThan(0);
    // workflow sends and fill offers: the step's channel and the offered patient are allowed too
    for (const a of all) {
      if (a.kind !== 'row') continue;
      if (a.table === 'workflow_run_steps') {
        const run = all.find((r) => r.episode === a.episode && r.kind === 'row' && r.table === 'workflow_runs') as Extract<HistoryAction, { kind: 'row' }>;
        const p = patients.get(run.values.patient_id as string);
        expect(p?.contact[a.values.channel as 'sms' | 'email'], `${a.episode} sends on a channel that is off`).toBe(true);
      }
      if (a.table === 'waitlist_offers') expect(patients.get(a.values.patient_id as string)?.contact.sms, `${a.episode} offers a time to a patient whose texts are off`).toBe(true);
    }
  });

  it('plans are pure: the same day twice, or in any order, is the same plan', () => {
    const forward = HISTORY_PARTS.map((p) => JSON.stringify(planDay(ctx, '2026-10-20', p)));
    // a fresh context of the same facts, and the day planned after others
    const fresh = fakeContext();
    for (const d of ['2026-09-01', '2026-11-09']) for (const p of HISTORY_PARTS) planDay(fresh, d, p);
    const again = HISTORY_PARTS.map((p) => JSON.stringify(planDay(fresh, '2026-10-20', p)));
    expect(again).toEqual(forward);
    expect(forward.slice(0, 3).every((s) => s.length > 1000)).toBe(true);
    // a different seed gives different words and times
    expect(JSON.stringify(planDay(fakeContext({ seed: 5 }), '2026-10-20', part('episodes')))).not.toEqual(forward[0]);
    // the planner sources read no clock, no database and no Math.random
    for (const f of ['plan', 'episodes', 'calls', 'workflows', 'fills', 'texts']) {
      const src = readFileSync(new URL(`./${f}.ts`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/Math\.random|Date\.now|new Date\(\)|nowMs|nowIso|realNowMs|clock\.js|\.prepare\(|crypto/);
    }
  });
});
