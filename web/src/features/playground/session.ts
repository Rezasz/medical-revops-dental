// The Playground page's state (FD-34), pure: the open session, its messages and turns, a turn in flight, and which
// turn the trace shows. The server is the record: a turn's arrival replaces the pending message with the stored ones.

import type { PlaygroundChannel, PlaygroundMessage, PlaygroundSession, PlaygroundTurn } from '@contracts';

export const PAUSED_NOTICE = 'The assistant is paused — staff would answer now.';

/** The pending message's id until the server stores it. */
const PENDING_ID = -1;

export interface PageState {
  session: PlaygroundSession | null;
  messages: PlaygroundMessage[];
  turns: PlaygroundTurn[];
  running: boolean;
  /** the turn the trace shows; null: the newest */
  selected: number | null;
  error: string | null;
}

export type PageEvent =
  | { type: 'loaded'; session: PlaygroundSession; messages: PlaygroundMessage[]; turns: PlaygroundTurn[] }
  | { type: 'sending'; body: string; at: string }
  | { type: 'turn'; messages: PlaygroundMessage[]; turn: PlaygroundTurn }
  | { type: 'failed'; error: string }
  | { type: 'select'; turnId: number }
  | { type: 'start_over' };

export const initialPage: PageState = { session: null, messages: [], turns: [], running: false, selected: null, error: null };

/** Whether a turn's hand-off paused the assistant (its handoff step says `paused`). */
export function pausedBy(turn: PlaygroundTurn): boolean {
  return turn.steps.some((s) => s.kind === 'handoff' && typeof s.detail === 'object' && s.detail !== null && (s.detail as { paused?: unknown }).paused === true);
}

export function reduce(s: PageState, e: PageEvent): PageState {
  switch (e.type) {
    case 'loaded':
      return { ...initialPage, session: e.session, messages: e.messages, turns: e.turns };
    case 'sending':
      return { ...s, running: true, error: null, messages: [...s.messages, { id: PENDING_ID, direction: 'in', body: e.body, turn_id: null, at: e.at }] };
    case 'turn': {
      const session = s.session && pausedBy(e.turn) ? { ...s.session, assistant: 'paused' as const } : s.session;
      return { ...s, session, running: false, selected: null, messages: [...s.messages.filter((m) => m.id !== PENDING_ID), ...e.messages], turns: [...s.turns, e.turn] };
    }
    case 'failed':
      return { ...s, running: false, error: e.error, messages: s.messages.filter((m) => m.id !== PENDING_ID) };
    case 'select':
      return { ...s, selected: e.turnId };
    case 'start_over':
      return { ...initialPage };
  }
}

/** The turn the trace shows: the one clicked, else the newest. */
export function shownTurn(s: PageState): PlaygroundTurn | null {
  if (s.selected !== null) return s.turns.find((t) => t.id === s.selected) ?? null;
  return s.turns.at(-1) ?? null;
}

/** A paused session keeps its composer: FD-30 still answers through reply responders, as a real paused thread would. */
export function composerOf(s: PageState): { canSend: boolean; typing: boolean; notice: string | null } {
  return { canSend: !s.running, typing: s.running, notice: s.session?.assistant === 'paused' ? PAUSED_NOTICE : null };
}

/** Start over: a fresh session with the same channel and player. */
export function startOverOf(s: PlaygroundSession): { channel: PlaygroundChannel; patient_id: string | null; scenario_key: string | null } {
  return { channel: s.channel, patient_id: s.patient?.id ?? null, scenario_key: s.scenario_key };
}

export interface Setup {
  channel: PlaygroundChannel;
  /** null: a new number */
  patient: { id: string; name: string } | null;
}

/** The setup bar no longer matches the open session (or there is none): the next message starts a new one. */
export function needsNewSession(s: PlaygroundSession | null, setup: Setup): boolean {
  return s === null || s.channel !== setup.channel || (s.patient?.id ?? null) !== (setup.patient?.id ?? null);
}

/** The scenario whose openers the page shows: the open session's own, else the address's `?scenario`. */
export function openersScenario(session: PlaygroundSession | null, urlKey: string | null): string | null {
  return session ? session.scenario_key : urlKey;
}
