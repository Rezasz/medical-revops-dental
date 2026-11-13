// The staff assistant behind ⌘K (spec §6.6, plan FD-59): search as you type, with no model, and answers built from our
// data. Code fetches the facts and the model only phrases them, so a number on screen is never the model's. Nothing here
// changes anything: FD-60 adds the proposals that act, each after an explicit OK.

import type { IsoTime } from './common.js';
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

// ───────────── proposals (FD-60): the assistant proposes, and only its maker's OK runs it ─────────────

export type ProposalKind = 'text_waitlist' | 'message' | 'action' | 'workflow_on' | 'pause_outreach';
export type ProposalState = 'pending' | 'running' | 'done' | 'failed' | 'declined' | 'expired';

/** What the card shows, worded on the server. */
export interface ProposalPreview {
  /** "NEEDS YOUR OK · SMS" */
  eyebrow: string;
  title: string;
  rows: { label: string; value: string }[];
  /** the exact text a patient will get, or null */
  message: string | null;
  /** "Send texts" */
  confirm_label: string;
  recipients: number;
}

export interface ProposalView {
  id: number;
  kind: ProposalKind;
  state: ProposalState;
  preview: ProposalPreview;
  /** only to its maker, in the ask's answer, while pending; null everywhere else */
  token: string | null;
  /** real time, never demo time: the browser counts down against its own clock */
  expires_at: IsoTime;
  /** what it did ("4 offers sent"), once done */
  outcome: string | null;
  /** the code it failed on, once failed */
  error: string | null;
  created_at: IsoTime;
  /** the maker's name, for a list of other people's proposals */
  by: string | null;
}

/** A proposal runs only within 10 minutes of real time. */
export const PROPOSAL_TTL_MS = 600_000;
export const PROPOSALS_PER_ASK = 3;
export const PROPOSALS_PENDING_MAX = 20;
export const PROPOSALS_PAGE = 50;

export interface AskAnswer {
  segments: AnswerSegment[];
  cards: FactCard[];
  /** the tools' labels, in the order they ran, for "Read today · Read the huddle" */
  tools: string[];
  /** `used`: the model phrased it; `no_key`: no LLM key; `failed`: the model call failed or timed out; `not_needed`: the cards say it all */
  model: 'used' | 'no_key' | 'failed' | 'not_needed';
  /** the number guard dropped the prose: a count it stated is not in the data */
  guarded: boolean;
  /** the changes this ask proposed, each waiting for its maker's OK; the server always sends it (absent reads as none) */
  proposals?: ProposalView[];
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
  /** the maker's OK: the body is the token and nothing else, so nothing a request sends changes what runs */
  'POST /api/ask/proposals/:id/approve': { params: { id: string }; body: { token: string }; res: { proposal: ProposalView } };
  'POST /api/ask/proposals/:id/decline': { params: { id: string }; res: { proposal: ProposalView } };
  /** the asker's own, or everyone's for an admin; newest first, 50 a page; never a token */
  'GET /api/ask/proposals': { query: { before?: string }; res: { proposals: ProposalView[]; next: string | null } };
}

export const ASK_ROUTES = [
  'GET /api/ask/search',
  'POST /api/ask',
  'POST /api/ask/proposals/:id/approve',
  'POST /api/ask/proposals/:id/decline',
  'GET /api/ask/proposals',
] as const satisfies readonly (keyof AskApi)[];

/** The chips under the input, in order. FD-60 adds "Text the waitlist". */
export const ASK_SUGGESTIONS: readonly { label: string; question: string }[] = [
  { label: 'Summarize today', question: 'Summarize today' },
  { label: 'Who is waiting?', question: 'Who is waiting?' },
  { label: "What's in the huddle?", question: "What's in the huddle?" },
  { label: 'Find a patient', question: 'Find a patient' },
  { label: 'Text the waitlist', question: 'Text the waitlist' },
];
