import type { z } from 'zod';
import { MAX_TRACKED_QUESTIONS, VISIBILITY_METRICS, VISIBILITY_TOOLS, type TrackedQueryInfo } from '../../integrations/contracts/visibility.js';
import type { LocalDate } from '../../lib/time.js';
import type { MockContext, MockModule } from '../app.js';
import { MockToolError, mountMcpServer, type MockTool } from '../mcp.js';
import { readingsOn, scoresFrom, SEED_QUESTIONS, trendDates, type Reading } from './data.js';

// The mock search-visibility provider (FD-74, spec §6.2 role `visibility`): an MCP server at /mcp/visibility behind
// MOCK_VISIBILITY_TOKEN that reports the practice's tracked patient questions and four scores. Only the questions are
// stored (their id and folded text); every reading is the daily model's, read on the mock's date, so a demo-time jump
// moves them. Reset reseeds the twelve questions and forgets the added ones.

export const VISIBILITY_QUESTION_KIND = 'visibility.question';
const META_KIND = 'visibility.meta';
const COUNTER = 'counter';

interface StoredQuestion {
  id: string;
  query: string;
}

function seedVisibility(ctx: MockContext): void {
  ctx.store.transaction(() => {
    for (const q of SEED_QUESTIONS) ctx.store.put<StoredQuestion>(VISIBILITY_QUESTION_KIND, q.id, { id: q.id, query: q.query });
    ctx.store.put(META_KIND, COUNTER, { n: SEED_QUESTIONS.length });
  });
}

/** Trimmed, whitespace collapsed, lower case: the same words in another case are the same question. */
const fold = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();

const questionsOf = (ctx: MockContext): StoredQuestion[] => ctx.store.list<StoredQuestion>(VISIBILITY_QUESTION_KIND);

function infoOf(q: StoredQuestion, r: Reading, date: LocalDate): TrackedQueryInfo {
  return { id: q.id, query: q.query, google_rank: r.google_rank, ai_overview: r.ai_overview, chatgpt: r.chatgpt, perplexity: r.perplexity, checked_on: date };
}

type Args<N extends keyof typeof VISIBILITY_TOOLS> = z.output<(typeof VISIBILITY_TOOLS)[N]['input']>;

const handlers = {
  get_scores(args: Args<'get_scores'>, ctx: MockContext) {
    const as_of = ctx.today();
    const dates = trendDates(as_of, args.days);
    const readings = questionsOf(ctx).map((q) => readingsOn(ctx.env.MOCKS_SEED, q.id, dates));
    const points = dates.map((_, i) => scoresFrom(readings.map((r) => r[i] as Reading)));
    return {
      as_of,
      scores: VISIBILITY_METRICS.map((key) => ({
        key,
        value: (points.at(-1) ?? scoresFrom([]))[key],
        trend: dates.flatMap((date, i) => {
          const value = (points[i] as (typeof points)[number])[key];
          // A week with nothing ranked has no average position to draw.
          return value === null ? [] : [{ date, value }];
        }),
      })),
    };
  },

  list_tracked_queries(_args: Args<'list_tracked_queries'>, ctx: MockContext) {
    const date = ctx.today();
    return { queries: questionsOf(ctx).map((q) => infoOf(q, readingsOn(ctx.env.MOCKS_SEED, q.id, [date])[0] as Reading, date)) };
  },

  add_tracked_query(args: Args<'add_tracked_query'>, ctx: MockContext) {
    const query = fold(args.query);
    if (query.length < 3) throw new MockToolError('invalid_args', 'query is too short');
    return ctx.store.transaction(() => {
      const all = questionsOf(ctx);
      if (all.some((q) => q.query === query)) throw new MockToolError('conflict', 'the question is already tracked');
      if (all.length >= MAX_TRACKED_QUESTIONS) throw new MockToolError('conflict', 'the provider tracks at most 50 questions');
      const n = (ctx.store.get<{ n: number }>(META_KIND, COUNTER)?.n ?? all.length) + 1;
      const stored: StoredQuestion = { id: `q_${String(n).padStart(4, '0')}`, query };
      ctx.store.put<StoredQuestion>(VISIBILITY_QUESTION_KIND, stored.id, stored);
      ctx.store.put(META_KIND, COUNTER, { n });
      const date = ctx.today();
      return { query: infoOf(stored, readingsOn(ctx.env.MOCKS_SEED, stored.id, [date])[0] as Reading, date) };
    });
  },

  remove_tracked_query(args: Args<'remove_tracked_query'>, ctx: MockContext) {
    if (ctx.store.get(VISIBILITY_QUESTION_KIND, args.id) === null) throw new MockToolError('not_found', 'question not found');
    ctx.store.remove(VISIBILITY_QUESTION_KIND, args.id);
    return {};
  },
};

function toMockTool<N extends keyof typeof handlers & keyof typeof VISIBILITY_TOOLS>(name: N): MockTool {
  const def = VISIBILITY_TOOLS[name];
  const run = handlers[name] as (args: Args<N>, ctx: MockContext) => unknown;
  return {
    name,
    description: def.description,
    input: def.input,
    // Held to the contract's own output schema, so the mock cannot drift from what the app parses.
    handler: (args, ctx) => def.output.parse(run(def.input.parse(args) as Args<N>, ctx)),
  };
}

const TOOLS: readonly MockTool[] = (Object.keys(handlers) as (keyof typeof handlers)[]).map((name) => toMockTool(name));

export const visibilityModule: MockModule = {
  name: 'visibility',
  seed: seedVisibility,
  register(app, ctx) {
    // A store that already holds the questions keeps what it has; reset reseeds it.
    if (ctx.store.get(META_KIND, COUNTER) === null) seedVisibility(ctx);
    mountMcpServer(app, ctx, { path: '/mcp/visibility', name: 'visibility', token: ctx.token('visibility'), tools: TOOLS });
  },
};
