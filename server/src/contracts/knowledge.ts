// Practice knowledge (spec §6.6 "Knowledge", FD-39): documents an admin adds from pasted text, a text or Markdown file,
// or text pasted from a PDF — never a fetched URL. The server chunks and indexes them; the assistant's knowledge_lookup
// reads the best passages, and anyone signed in can try a question. Website pages arrive with FD-67's site sync.

import type { IsoTime } from './common.js';

export type KnowledgeSource = 'text' | 'file' | 'pdf' | 'website'; // 'website': written only by FD-67's site sync
/** out_of_date: reviewed_at + review_every_days is past. Read, never stored. */
export type KnowledgeStatus = 'synced' | 'processing' | 'out_of_date';
export type ReviewEveryDays = 90 | 180 | 365;

export interface KnowledgeDoc {
  id: number;
  title: string;
  source: KnowledgeSource;
  source_name: string | null;
  enabled: boolean;
  status: KnowledgeStatus;
  review_every_days: ReviewEveryDays;
  reviewed_at: IsoTime;
  read_at: IsoTime | null;
  chunks: number;
  chars: number;
}

export interface KnowledgeInput {
  title: string;
  source: Exclude<KnowledgeSource, 'website'>;
  source_name: string | null;
  body: string;
  enabled: boolean;
  review_every_days: ReviewEveryDays;
}

/** A search hit: the document, the chunk's heading, and its body as parts, the hit words marked. Never HTML. */
export interface Passage {
  doc_id: number;
  title: string;
  heading: string | null;
  parts: { text: string; hit: boolean }[];
}

export const KNOWLEDGE_TITLE_MAX = 120;
export const KNOWLEDGE_SOURCE_NAME_MAX = 200;
export const KNOWLEDGE_BODY_MAX = 100_000;
export const KNOWLEDGE_DOCS_MAX = 200;
export const KNOWLEDGE_CHARS_MAX = 2_000_000;
/** An uploaded .txt or .md file, read in the browser and posted as text. */
export const KNOWLEDGE_FILE_MAX_BYTES = 200 * 1024;
export const KNOWLEDGE_QUERY_MAX = 200;

/**
 * FD-171: a question and answer learned from a past chat. `suggested` waits for a staff member; `approved` is in the
 * "Answers from past chats" document the assistant searches. conversation_id: the chat it came from.
 */
export interface PastChatAnswer {
  id: number;
  conversation_id: number;
  state: 'suggested' | 'approved';
  question: string;
  answer: string;
  decided_at: IsoTime | null;
}
export const PAST_CHAT_QUESTION_MAX = 300;
export const PAST_CHAT_ANSWER_MAX = 1000;

export interface KnowledgeApi {
  'GET /api/knowledge': { res: { docs: KnowledgeDoc[] } };
  'GET /api/knowledge/:id': {
    params: { id: string };
    res: { doc: KnowledgeDoc; body: string; chunks: { seq: number; heading: string | null; chars: number }[] };
  };
  'POST /api/knowledge': { body: KnowledgeInput; res: { doc: KnowledgeDoc } };
  'PUT /api/knowledge/:id': { params: { id: string }; body: KnowledgeInput; res: { doc: KnowledgeDoc } };
  'POST /api/knowledge/:id/reviewed': { params: { id: string }; res: { doc: KnowledgeDoc } };
  'DELETE /api/knowledge/:id': { params: { id: string }; res: { ok: true } };
  'POST /api/knowledge/search': { body: { q: string }; res: { passages: Passage[] } };
  /** ready: a model is set up for the scan; doc_id: the approved answers' document, null before the first */
  'GET /api/knowledge/past-chats': { res: { suggested: PastChatAnswer[]; approved: PastChatAnswer[]; ready: boolean; doc_id: number | null } };
  /** 409 `no_model` or `scan_running`; 502 `model_error` when the model fails or the scan's 2 minutes run out, the replies read before it kept */
  'POST /api/knowledge/past-chats/scan': { res: { read: number; suggested: number; skipped: number; more: boolean } };
  /** approve a suggestion, or edit an approved answer; 400 `personal_details`, `link` or `guardrail`; 409 `knowledge_full` */
  'PUT /api/knowledge/past-chats/:id': { params: { id: string }; body: { question: string; answer: string }; res: { answer: PastChatAnswer } };
  /** dismiss a suggestion, or take an approved answer out */
  'DELETE /api/knowledge/past-chats/:id': { params: { id: string }; res: { ok: true } };
}

export const KNOWLEDGE_ROUTES = [
  'GET /api/knowledge',
  'GET /api/knowledge/:id',
  'POST /api/knowledge',
  'PUT /api/knowledge/:id',
  'POST /api/knowledge/:id/reviewed',
  'DELETE /api/knowledge/:id',
  'POST /api/knowledge/search',
  'GET /api/knowledge/past-chats',
  'POST /api/knowledge/past-chats/scan',
  'PUT /api/knowledge/past-chats/:id',
  'DELETE /api/knowledge/past-chats/:id',
] as const satisfies readonly (keyof KnowledgeApi)[];
