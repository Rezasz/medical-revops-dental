import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { episodeEnding } from '../../reports/episodes.js';
import { addressKey } from '../../gate/gate.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { generateHistory } from './run.js';
import { openHistoryRig, SEED, type HistoryRig } from '../../../test/history-rig.js';
import { callsPart } from './calls.js';
import { episodesPart } from './episodes.js';
import { byEpisode, fakeContext, planAll, planDay, threadOf, windowDays } from './fake-context.js';
import { practiceDay } from './plan.js';
import { surveyPart } from './survey.js';
import type { HistoryAction } from './types.js';

// The survey part (FD-84) over a context of invented data. Every bound is a literal of this test, never read from the part. The
// expected side of the counts is written by this test's own reading of FD-78's `episodes` part, in the order the episodes resolve.

type Row = Extract<HistoryAction, { kind: 'row' }>;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

const ctx = fakeContext();
const surveyRows = planAll(ctx, surveyPart).flatMap((d) => d.actions) as Row[];
/** FD-78's episodes, each with its actions, in the order they resolve. */
const episodes = windowDays(ctx)
  .flatMap((day) => [...byEpisode(planDay(ctx, day, episodesPart)).entries()])
  .map(([id, list]) => ({ id, list, resolve: list.find((a) => a.kind === 'resolve') }))
  .sort((a, b) => (a.resolve?.at.getTime() ?? 0) - (b.resolve?.at.getTime() ?? 0) || (a.id < b.id ? -1 : 1));
const handoffVia = (list: HistoryAction[]): string[] => list.flatMap((a) => (a.kind === 'event' && a.type === 'handoff' && typeof a.detail.via === 'string' ? [a.detail.via] : []));
/** What the survey would ask: a resolve, a text channel, no emergency or complaint, and with `recent` on, an address not asked in the 30 days before. */
function asked(recent: boolean): Set<string> {
  const out = new Set<string>();
  const lastAt = new Map<string, number>();
  for (const e of episodes) {
    const th = threadOf(e.list);
    if (!e.resolve || !th || !['sms', 'email', 'whatsapp'].includes(th.channel)) continue;
    if (handoffVia(e.list).some((v) => /emergency|complaint/.test(v))) continue;
    const key = `${th.channel}:${th.address}`;
    const at = e.resolve.at.getTime();
    if (recent && at - (lastAt.get(key) ?? -Infinity) < 30 * DAY) continue;
    lastAt.set(key, at);
    out.add(e.id);
  }
  return out;
}
describe('the survey planner', () => {
  it('answered rows for 30 % of the qualifying episodes, at means of 4.6 for the assistant and 4.4 for teams', () => {
    const qualifying = asked(true);
    expect(qualifying.size, 'qualifying episodes').toBeGreaterThan(500);
    const rate = surveyRows.length / qualifying.size;
    expect(rate, `answered rate = ${rate}`).toBeGreaterThanOrEqual(0.25);
    expect(rate, `answered rate = ${rate}`).toBeLessThanOrEqual(0.35);

    // Only answered rows are written, one per episode, each on its episode's resolve
    expect(new Set(surveyRows.map((r) => r.episode)).size).toBe(surveyRows.length);
    const resolveOf = new Map(episodes.map((e) => [e.id, e.resolve as HistoryAction]));
    for (const r of surveyRows) {
      const v = r.values;
      const resolve = resolveOf.get(r.episode) as HistoryAction;
      expect(r.at).toEqual(resolve.at);
      expect(practiceDay(r.at)).toBe(practiceDay(resolve.at));
      expect(v.state).toBe('answered');
      expect(v.resolved_at).toBe(resolve.at.toISOString());
      expect(Date.parse(v.send_at as string) - resolve.at.getTime()).toBe(60 * MINUTE);
      expect(v.sent_at).toBe(v.send_at);
      const wait = Date.parse(v.answered_at as string) - Date.parse(v.sent_at as string);
      expect(wait, 'answered after the send, within 72 h').toBeGreaterThanOrEqual(0);
      expect(wait).toBeLessThanOrEqual(72 * 60 * MINUTE);
      expect(Date.parse(v.answered_at as string)).toBeLessThanOrEqual(ctx.anchor.getTime());
      expect(v.message_id).toBeNull();
      expect(Number.isInteger(v.score) && (v.score as number) >= 1 && (v.score as number) <= 5).toBe(true);
      expect(v.address_key).toMatch(/^[0-9a-f]{64}$/);
    }

    const scores = (who: 'assistant' | 'team'): number[] => surveyRows.filter((r) => (r.values.handled_by === 'assistant' ? 'assistant' : 'team') === who).map((r) => r.values.score as number);
    expect(scores('assistant').length).toBeGreaterThan(100);
    expect(scores('team').length).toBeGreaterThan(30);
    expect(Math.abs(mean(scores('assistant')) - 4.6), `assistant mean = ${mean(scores('assistant'))}`).toBeLessThanOrEqual(0.1);
    expect(Math.abs(mean(scores('team')) - 4.4), `teams mean = ${mean(scores('team'))}`).toBeLessThanOrEqual(0.1);
    // The score is not a constant: the answers spread over more than two values
    expect(new Set(surveyRows.map((r) => r.values.score)).size).toBeGreaterThan(2);

    // Planning one day alone, on a context that never planned the others, gives what the whole window gave
    const alone = fakeContext();
    const day = windowDays(ctx)[40] as string;
    expect(planDay(alone, day, surveyPart)).toEqual(planDay(ctx, day, surveyPart));
    expect(planDay(ctx, day, surveyPart).length).toBeGreaterThan(0);
  });

  it('never after an emergency or a complaint card, never on a call, and once per address in 30 days', () => {
    // The part's handoffs: the emergency card and the complaint scenario both occur in the window, so the rule has something to refuse
    expect(episodes.some((e) => handoffVia(e.list).includes('card:emergency')), 'an emergency card in the window').toBe(true);
    expect(episodes.some((e) => handoffVia(e.list).some((v) => /complaint/.test(v))), 'a complaint in the window').toBe(true);

    const surveyed = asked(true);
    const rows = new Map(surveyRows.map((r) => [r.episode, r]));
    // Every row is an episode of the conversations part (a call's thread is another part's) that the survey asks
    for (const [id, r] of rows) {
      const e = episodes.find((x) => x.id === id);
      expect(e, id).toBeDefined();
      expect(surveyed.has(id), `${id} is asked`).toBe(true);
      expect(handoffVia(e?.list ?? []).filter((v) => /emergency|complaint/.test(v)), id).toEqual([]);
      expect(['sms', 'email', 'whatsapp']).toContain(r.values.channel);
      expect(threadOf(e?.list ?? [])?.channel).toBe(r.values.channel);
    }
    // No row follows a call: the calls part's episodes are never planned by this part
    const callIds = new Set(planAll(ctx, callsPart).flatMap((d) => d.actions.map((a) => a.episode)));
    expect(callIds.size).toBeGreaterThan(0);
    for (const r of surveyRows) expect(callIds.has(r.episode)).toBe(false);

    // The rules bite: leaving the 30-day rule out would have asked more, and no two asked episodes of one address are under 30 days apart
    expect(asked(false).size).toBeGreaterThan(surveyed.size);
    const byAddress = new Map<string, number[]>();
    for (const e of episodes) {
      const th = threadOf(e.list);
      if (!e.resolve || !th || !surveyed.has(e.id)) continue;
      byAddress.set(`${th.channel}:${th.address}`, [...(byAddress.get(`${th.channel}:${th.address}`) ?? []), e.resolve.at.getTime()]);
    }
    for (const [key, times] of byAddress) for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!, key).toBeGreaterThanOrEqual(30 * DAY);
    // ...and the rows' own address keys never repeat inside 30 days either
    const keyed = new Map<string, number[]>();
    for (const r of surveyRows) keyed.set(r.values.address_key as string, [...(keyed.get(r.values.address_key as string) ?? []), r.at.getTime()]);
    for (const times of keyed.values()) for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(30 * DAY);
    // The key is the gate's: a row's key is one of the asked threads' own
    const threadKeys = new Set(episodes.filter((e) => surveyed.has(e.id)).map((e) => addressKey(threadOf(e.list)?.channel ?? '', threadOf(e.list)?.address ?? '')));
    for (const r of surveyRows) expect(threadKeys.has(r.values.address_key as string)).toBe(true);
  });
});

describe('the survey planner at the anchor', () => {
  it('no survey row is dated after the anchor: an episode resolved 30 minutes before it gets none', () => {
    // The latest-resolving episode that the full window answers, with the anchor moved to 30 minutes after its resolve: its survey
    // (sent 60 minutes after the resolve) would go out after the history is made
    const late = [...surveyRows].sort((a, b) => b.at.getTime() - a.at.getTime())[0] as Row;
    const anchor = new Date(late.at.getTime() + 30 * MINUTE);
    const moved = { ...ctx, anchor };
    const rows = planAll(moved, surveyPart).flatMap((d) => d.actions) as Row[];
    expect(rows.length, 'rows planned before the anchor').toBeGreaterThan(100);
    expect(rows.find((r) => r.episode === late.episode), 'the episode resolved 30 minutes before the anchor').toBeUndefined();
    for (const r of rows) {
      expect(Date.parse(r.values.sent_at as string), `${r.episode} sent_at`).toBeLessThanOrEqual(anchor.getTime());
      expect(Date.parse(r.values.answered_at as string), `${r.episode} answered_at`).toBeLessThanOrEqual(anchor.getTime());
    }
    // An episode that resolved 60 minutes before the anchor still gets its row: the bound is the send, not the resolve
    const edge = new Date(late.at.getTime() + 60 * MINUTE);
    const atEdge = planAll({ ...ctx, anchor: edge }, surveyPart).flatMap((d) => d.actions) as Row[];
    expect(atEdge.find((r) => r.episode === late.episode)).toBeDefined();
  });
});

describe('the survey rows on the history rig', () => {
  let rig: HistoryRig;
  let rows: { conversation_id: number; resolved_at: string; handled_by: string; demo: number; state: string }[] = [];
  let ending: (string | null)[] = [];
  let cleanup: (() => Promise<void>) | null = null;
  beforeAll(async () => {
    rig = await openHistoryRig();
    const f = rig.fresh();
    cleanup = f.cleanup;
    await generateHistory(f.deps, { seed: SEED, days: 28, actor: { kind: 'staff', id: 3 } });
    rows = f.deps.db.prepare('SELECT conversation_id, resolved_at, handled_by, demo, state FROM survey_requests ORDER BY id').all() as typeof rows;
    const profile = getPracticeProfile(f.deps.db, f.deps.log);
    // FD-79's reading of the written rows: the episode that the resolve at `resolved_at` closed
    ending = rows.map((r) => episodeEnding(f.deps.db, r.conversation_id, r.resolved_at, new Date(), profile)?.handled_by ?? null);
  }, 120_000);
  afterAll(async () => {
    await cleanup?.();
    await rig?.close();
  });

  it("each history survey's handled_by is the handler FD-79 reads for its episode", () => {
    expect(rows.length, 'survey rows written in 28 days').toBeGreaterThan(20);
    expect(rows.every((r) => r.demo === 1 && r.state === 'answered')).toBe(true);
    // The two sides come from two stages: the planner wrote each row's handled_by, and `episodeEnding` reads the thread the writer made
    expect(ending.filter((e) => e === null), 'rows whose resolve closes no episode').toEqual([]);
    expect(rows.map((r) => r.handled_by)).toEqual(ending);
    // Both kinds are present, so the equality is not over one value
    expect(new Set(rows.map((r) => r.handled_by)).has('assistant')).toBe(true);
    expect(rows.some((r) => r.handled_by !== 'assistant')).toBe(true);
  });
});
