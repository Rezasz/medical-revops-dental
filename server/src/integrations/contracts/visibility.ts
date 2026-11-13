import { z } from 'zod';
import type { PmsTool } from './pms.js';
import { LocalDate } from './pms.js';

/**
 * The search-visibility role's contract (FD-74, spec §6.2 role `visibility`), shared by the mock provider and the app's
 * connector. Every tool has FD-9's `PmsTool` shape. A tracked question is a public search phrase, never a patient's detail.
 */

function tool<K extends PmsTool<z.ZodObject, z.ZodType>['kind'], I extends z.ZodObject, O extends z.ZodType>(
  kind: K,
  description: string,
  input: I,
  output: O,
): PmsTool<I, O> & { kind: K } {
  return { kind, input, output, description };
}

export const VISIBILITY_METRICS = ['google_position', 'ai_share', 'answers_owned', 'aio_citations'] as const;
export const VisibilityMetric = z.enum(VISIBILITY_METRICS);
export type VisibilityMetric = z.infer<typeof VisibilityMetric>;

export const MAX_TRACKED_QUESTIONS = 50;

const Id = z.string().min(1).max(64);

export const TrackedQueryInfo = z.object({
  id: Id,
  query: z.string().min(3).max(160),
  /** 1 to 40; null when the practice is not ranked */
  google_rank: z.number().int().min(1).max(100).nullable(),
  ai_overview: z.boolean(),
  chatgpt: z.boolean(),
  perplexity: z.boolean(),
  checked_on: LocalDate,
});
export type TrackedQueryInfo = z.infer<typeof TrackedQueryInfo>;

export const VISIBILITY_TOOLS = {
  get_scores: tool(
    'read',
    'The four visibility scores as of today, each with a weekly trend ending today, for the last `days` days.',
    z.strictObject({ days: z.number().int().min(7).max(180) }),
    z.object({
      as_of: LocalDate,
      scores: z.array(
        z.object({
          key: VisibilityMetric,
          // null: the score has no value yet (no question is ranked, so there is no average position)
          value: z.number().nullable(),
          trend: z.array(z.object({ date: LocalDate, value: z.number() })),
        }),
      ),
    }),
  ),
  list_tracked_queries: tool('read', 'The tracked patient questions with their Google rank and whether each AI engine cites the practice.', z.strictObject({}), z.object({ queries: z.array(TrackedQueryInfo) })),
  add_tracked_query: tool(
    'write',
    'Track a patient question. A duplicate, or a 51st question, is a conflict.',
    z.strictObject({ query: z.string().min(3).max(160) }),
    z.object({ query: TrackedQueryInfo }),
  ),
  remove_tracked_query: tool('write', 'Stop tracking a question.', z.strictObject({ id: Id }), z.object({})),
};
