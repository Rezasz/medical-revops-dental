// The staff assistant behind ⌘K (spec §6.6, plan FD-59): search as you type, with no model, and answers built from our
// data. Code fetches the facts and the model only phrases them, so a number on screen is never the model's. Nothing here
// changes anything: FD-60 adds the proposals that act, each after an explicit OK.

import type { DailyReport, HuddleBody } from './dailyReports.js';

export type SearchKind = 'patient' | 'conversation' | 'item' | 'workflow' | 'scenario';

export interface SearchHit {
  kind: SearchKind;
  id: string;
  title: string;
  sub: string | null;
  href: string;
}
export interface SearchGroup {
  kind: SearchKind;
  label: string;
  /** at most 5 */
  hits: SearchHit[];
}

/** A link to a record, built from our data: the model names an id, never a label or a link. */
export type Cite = { kind: 'patient' | 'conversation' | 'workflow' | 'scenario'; id: string; label: string; href: string };
export type AnswerSegment = { text: string } | { cite: Cite };

export type FactCard =
  | { type: 'today'; figures: { label: string; value: string }[] }
  | { type: 'list'; title: string; rows: { label: string; detail: string | null; cite: Cite | null }[] }
  | { type: 'huddle'; report: DailyReport<HuddleBody> }
  | { type: 'workflow'; key: string; name: string; status: 'on' | 'off'; figures: { label: string; value: string }[] };

export interface AskTurn {
  role: 'user' | 'assistant';
  /** at most 2000 characters */
  text: string;
}

export interface AskAnswer {
  segments: AnswerSegment[];
  cards: FactCard[];
  /** the tools' labels, in the order they ran, for "Read today · Read the huddle" */
  tools: string[];
  /** `used`: the model phrased it; `no_key`: no LLM key; `failed`: the model call failed or timed out; `not_needed`: the cards say it all */
  model: 'used' | 'no_key' | 'failed' | 'not_needed';
  /** the number guard dropped the prose: a count it stated is not in the data */
  guarded: boolean;
}

export const ASK_QUESTION_MAX = 500;
export const ASK_HISTORY_MAX = 6;
export const ASK_TURN_MAX = 2000;
export const SEARCH_QUERY_MAX = 100;
/** Asks per person in the window (POST only; search is not limited). */
export const ASK_LIMIT = { asks: 30, window_ms: 600_000 } as const;

export interface AskApi {
  'GET /api/ask/search': { query: { q: string }; res: { groups: SearchGroup[] } };
  'POST /api/ask': { body: { question: string; history?: AskTurn[] }; res: { answer: AskAnswer } };
}

export const ASK_ROUTES = ['GET /api/ask/search', 'POST /api/ask'] as const satisfies readonly (keyof AskApi)[];

/** The chips under the input, in order. FD-60 adds "Text the waitlist". */
export const ASK_SUGGESTIONS: readonly { label: string; question: string }[] = [
  { label: 'Summarize today', question: 'Summarize today' },
  { label: 'Who is waiting?', question: 'Who is waiting?' },
  { label: "What's in the huddle?", question: "What's in the huddle?" },
  { label: 'Find a patient', question: 'Find a patient' },
];
