// The Playground (spec §6.6, FD-34): staff play a patient, and each turn runs through FD-30's dry run. A session belongs
// to the person who made it. The server builds who the assistant thinks it is talking to from the stored session; no
// request supplies a conversation, an address, an identity or an assistant state.

import type { TurnOutcome, TurnStep } from './assistant.js';
import type { IsoTime } from './common.js';

export const PLAYGROUND_CHANNELS = ['sms', 'whatsapp', 'email', 'webchat', 'voice'] as const;
export type PlaygroundChannel = (typeof PLAYGROUND_CHANNELS)[number];

export interface PlaygroundSession {
  id: number;
  channel: PlaygroundChannel;
  /** the chosen patient; null when the player is a new number */
  patient: { id: string; name: string } | null;
  identity: 'verified' | 'unknown';
  assistant: 'on' | 'paused';
  scenario_key: string | null;
  created_at: IsoTime;
}

export interface PlaygroundMessage {
  id: number;
  direction: 'in' | 'out';
  body: string;
  turn_id: number | null;
  at: IsoTime;
}

export interface PlaygroundTurn {
  id: number;
  outcome: TurnOutcome;
  scenario_key: string | null;
  steps: TurnStep[];
  tokens_in: number | null;
  tokens_out: number | null;
  latency_ms: number;
}

export interface PlaygroundOpener {
  text: string;
  lang: 'en' | 'es';
}

export interface PlaygroundApi {
  'GET /api/playground/openers': { query: { scenario?: string }; res: { openers: PlaygroundOpener[] } };
  /** the caller's, newest first, at most 20 */
  'GET /api/playground/sessions': { res: { sessions: PlaygroundSession[] } };
  'POST /api/playground/sessions': {
    body: { channel: PlaygroundChannel; patient_id: string | null; scenario_key?: string | null };
    res: { session: PlaygroundSession };
  };
  'GET /api/playground/sessions/:id': {
    params: { id: string };
    res: { session: PlaygroundSession; messages: PlaygroundMessage[]; turns: PlaygroundTurn[] };
  };
  /** the inbound and, when there is one, the would-be reply */
  'POST /api/playground/sessions/:id/messages': {
    params: { id: string };
    body: { body: string };
    res: { messages: PlaygroundMessage[]; turn: PlaygroundTurn };
  };
  'DELETE /api/playground/sessions/:id': { params: { id: string }; res: void };
}

export const PLAYGROUND_ROUTES = [
  'GET /api/playground/openers',
  'GET /api/playground/sessions',
  'POST /api/playground/sessions',
  'GET /api/playground/sessions/:id',
  'POST /api/playground/sessions/:id/messages',
  'DELETE /api/playground/sessions/:id',
] as const satisfies readonly (keyof PlaygroundApi)[];
