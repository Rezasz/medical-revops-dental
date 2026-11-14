import { addressKey } from '../../gate/gate.js';
import { createRandom, deriveSeed } from '../../lib/random.js';
import { addDays, type LocalDate } from '../../lib/time.js';
import { neverSurveyAfter } from '../../survey/eligible.js';
import { episodesPart } from './episodes.js';
import { replay } from './growth.js';
import { MINUTE_MS, practiceDay } from './plan.js';
import type { HistoryAction, HistoryContext, HistoryPart } from './types.js';

// The survey part (FD-84): the answers the satisfaction survey would hold after FD-78's episodes. It replays `episodesPart` (growth.ts'
// `replay`, never a seed expression of its own) and plans one `survey_requests` row for each answered survey, on the resolve's own
// practice day. Only answered rows are written: a survey nobody answered leaves nothing the app reads.
//
// What is decided across the window (who was surveyed in the 30 days before, which surveys were answered, the scores) is worked out
// once per context, as `numbersOf` is, so planning day 40 alone gives what planning days 1 to 40 would.

/** The share of surveyed episodes that were answered, and the mean score of the answers by who handled the episode. */
const ANSWERED_SHARE = 0.3;
const MEAN_SCORE = { assistant: 4.6, team: 4.4 } as const;
/** The survey goes out this long after the resolve (survey_settings' default delay), and one survey per address in this many days. */
const SEND_DELAY_MS = 60 * MINUTE_MS;
const RECENT_MS = 30 * 24 * 60 * MINUTE_MS;
/** An answer comes within this long of the send. */
const ANSWER_WINDOW_MS = 72 * 60 * MINUTE_MS;
const CHANNELS: readonly string[] = ['sms', 'email', 'whatsapp'];

type Row = Extract<HistoryAction, { kind: 'row' }>;
type Group = 'assistant' | 'team';

interface Surveyed {
  episode: string;
  day: LocalDate;
  resolve: Date;
  handled_by: string;
  channel: string;
  address: string;
}

/**
 * FD-79's rule (`reports/episodes.ts`, `toEpisode`) over an episode's planned actions: the assistant when one of its messages reached
 * the patient, nobody was handed the thread and no person wrote; otherwise the team of the last routing, else the team the thread holds, else `unrouted`.
 */
function handledBy(list: readonly HistoryAction[], threadTeam: string | null): string {
  const handoffs = list.filter((a): a is Extract<HistoryAction, { kind: 'event' }> => a.kind === 'event' && a.type === 'handoff');
  const assistantReply = list.some((a) => a.kind === 'outbound' && a.author.kind === 'assistant');
  const person = list.some((a) => a.kind === 'outbound' && a.author.kind === 'staff');
  if (assistantReply && handoffs.length === 0 && !person) return 'assistant';
  const last = handoffs.at(-1);
  return (typeof last?.detail.team === 'string' ? last.detail.team : null) ?? threadTeam ?? 'unrouted';
}

/** The surveys of the window, in the order the episodes resolve: the episodes the survey would ask, before any is left out as unanswered. */
function surveyed(ctx: HistoryContext): Surveyed[] {
  interface Planned {
    id: string;
    day: LocalDate;
    list: HistoryAction[];
    resolve: HistoryAction | undefined;
    key: string;
  }
  const all: Planned[] = [];
  for (let day = ctx.from; day <= ctx.to; day = addDays(day, 1)) {
    const byEpisode = new Map<string, HistoryAction[]>();
    for (const a of replay(ctx, day, episodesPart)) byEpisode.set(a.episode, [...(byEpisode.get(a.episode) ?? []), a]);
    const today: Planned[] = [];
    for (const [id, list] of byEpisode) {
      const first = list.find((a) => a.kind === 'open' || a.kind === 'inbound');
      if (first && (first.kind === 'open' || first.kind === 'inbound')) today.push({ id, day, list, resolve: list.find((a) => a.kind === 'resolve'), key: `${first.channel}:${first.address}` });
    }
    today.sort((a, b) => (a.resolve?.at.getTime() ?? 0) - (b.resolve?.at.getTime() ?? 0) || (a.id < b.id ? -1 : 1));
    all.push(...today);
  }

  // A thread keeps the team of its last hand-off, and FD-79 reads that team (`conversations.team_id`) for an episode that was
  // never handed off itself, whenever it is read: so it is the team the thread ends the window with, not the one it held then
  const finalTeam = new Map<string, string>();
  for (const e of all) {
    const handoff = e.list.filter((a): a is Extract<HistoryAction, { kind: 'event' }> => a.kind === 'event' && a.type === 'handoff').at(-1);
    if (typeof handoff?.detail.team === 'string') finalTeam.set(e.key, handoff.detail.team);
  }

  const out: Surveyed[] = [];
  /** when each address was last surveyed */
  const last = new Map<string, number>();
  for (const { id, day, list, resolve, key } of all) {
    const channel = key.slice(0, key.indexOf(':'));
    if (!resolve || !CHANNELS.includes(channel)) continue;
    if (list.some((a) => a.kind === 'event' && a.type === 'handoff' && typeof a.detail.via === 'string' && neverSurveyAfter(a.detail.via))) continue;
    const at = resolve.at.getTime();
    // Its survey would go out after the history is made: the live job sends it then, so the history holds no row, and the address is not yet surveyed
    if (at + SEND_DELAY_MS > ctx.anchor.getTime()) continue;
    const before = last.get(key);
    if (before !== undefined && at - before < RECENT_MS) continue;
    last.set(key, at);
    out.push({ episode: id, day, resolve: resolve.at, handled_by: handledBy(list, finalTeam.get(key) ?? null), channel, address: key.slice(channel.length + 1) });
  }
  return out;
}

/** Whole-window plan: each answered survey's row, by the practice day of its resolve. */
function windowPlan(ctx: HistoryContext): Map<LocalDate, Row[]> {
  const asked = surveyed(ctx);
  // Exactly 30 % are answered: the episodes with the lowest draws, each draw its own episode's, so it does not move with another day
  const draw = (s: Surveyed): number => createRandom(deriveSeed(ctx.seed, 'survey', 'answer', s.episode)).next();
  const answered = [...asked]
    .sort((a, b) => draw(a) - draw(b) || (a.episode < b.episode ? -1 : 1))
    .slice(0, Math.round(asked.length * ANSWERED_SHARE))
    .sort((a, b) => a.resolve.getTime() - b.resolve.getTime() || (a.episode < b.episode ? -1 : 1));

  // Scores: each group starts at 5 and the deficit its mean needs is dealt out one point at a time, so the mean is the target to within half an answer
  const scores = new Map<string, number>();
  for (const group of ['assistant', 'team'] as const) {
    const mine = answered.filter((s) => (s.handled_by === 'assistant' ? 'assistant' : 'team') === group);
    const rng = createRandom(deriveSeed(ctx.seed, 'survey', 'scores', group));
    const cut = new Map(mine.map((s) => [s.episode, 0]));
    let deficit = mine.length * 5 - Math.round(mine.length * MEAN_SCORE[group]);
    while (deficit > 0 && mine.length > 0) {
      const s = rng.pick(mine);
      const taken = cut.get(s.episode) as number;
      if (taken >= 4) continue;
      cut.set(s.episode, taken + 1);
      deficit -= 1;
    }
    for (const s of mine) scores.set(s.episode, 5 - (cut.get(s.episode) as number));
  }

  const out = new Map<LocalDate, Row[]>();
  for (const s of answered) {
    const rng = createRandom(deriveSeed(ctx.seed, 'survey', 'when', s.episode));
    const sent = s.resolve.getTime() + SEND_DELAY_MS;
    // Most answers come within hours; the rest trickle in up to 72 h, and none is later than the clock's now
    const delay = rng.chance(0.7) ? rng.int(2, 180) * MINUTE_MS : rng.int(180, 72 * 60) * MINUTE_MS;
    const answeredAt = Math.min(sent + Math.min(delay, ANSWER_WINDOW_MS), Math.max(sent, ctx.anchor.getTime()));
    const row: Row = {
      at: s.resolve,
      episode: s.episode,
      kind: 'row',
      table: 'survey_requests',
      values: {
        resolved_at: s.resolve.toISOString(),
        handled_by: s.handled_by,
        channel: s.channel,
        address_key: addressKey(s.channel, s.address),
        state: 'answered',
        send_at: new Date(sent).toISOString(),
        sent_at: new Date(sent).toISOString(),
        message_id: null,
        score: scores.get(s.episode) as number,
        answered_at: new Date(answeredAt).toISOString(),
      },
    };
    const day = practiceDay(s.resolve);
    out.set(day, [...(out.get(day) ?? []), row]);
  }
  return out;
}

const plans = new WeakMap<HistoryContext, Map<LocalDate, Row[]>>();

function plan(ctx: HistoryContext, day: LocalDate): HistoryAction[] {
  let hit = plans.get(ctx);
  if (!hit) plans.set(ctx, (hit = windowPlan(ctx)));
  return [...(hit.get(day) ?? [])];
}

export const surveyPart: HistoryPart = { key: 'survey', plan };
