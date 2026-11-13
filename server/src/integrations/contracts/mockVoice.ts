import { z } from 'zod';
import { E164, IsoTime } from './mockProvider.js';

/**
 * The wire contract of the mock voice provider, shared by the mocks process (which plays the provider) and the app's
 * voice adapter (FD-64). A call is a session of text turns: no audio is made or stored. It imports nothing from the
 * mocks, because the app imports it.
 */

/** The longest turn, as for an SMS body, so the app never stores a longer one (FD-15 review m7). */
export const VOICE_TEXT_MAX = 1600;
export const VoiceText = z.string().trim().min(1).max(VOICE_TEXT_MAX);

export const VoiceDialRequest = z.object({ from: E164, to: E164, say: VoiceText, client_ref: z.string().max(64).optional() }).strict();
export type VoiceDialRequest = z.infer<typeof VoiceDialRequest>;
export const VoiceSayRequest = z.object({ text: VoiceText, client_ref: z.string().max(64).optional() }).strict();
export type VoiceSayRequest = z.infer<typeof VoiceSayRequest>;
/** dial → 202 `VoiceDialResponse`; say → 200 `VoiceSayResponse` (the turn's id). */
export const VoiceDialResponse = z.object({ id: z.string(), status: z.literal('queued') });
export type VoiceDialResponse = z.infer<typeof VoiceDialResponse>;
export const VoiceSayResponse = z.object({ id: z.string() });
export type VoiceSayResponse = z.infer<typeof VoiceSayResponse>;

export const CALL_STATES = ['ringing', 'in_progress', 'ended'] as const;
export type CallState = (typeof CALL_STATES)[number];
/** Inbound: the practice's agent, the front desk or the voicemail box. Outbound: who picked up. */
export type AnsweredBy = 'agent' | 'desk' | 'voicemail' | 'person' | 'machine';
export type EndReason = 'completed' | 'no_answer' | 'busy' | 'failed' | 'voicemail';
export type HungUpBy = 'caller' | 'practice' | 'provider';

const AnsweredByEnum = z.enum(['agent', 'desk', 'voicemail', 'person', 'machine']);
const EndReasonEnum = z.enum(['completed', 'no_answer', 'busy', 'failed', 'voicemail']);
const HungUpByEnum = z.enum(['caller', 'practice', 'provider']);

export const MockVoiceEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('voice.call.incoming'),
    event_id: z.string(),
    call_id: z.string(),
    from: E164,
    to: E164,
    desk: z.enum(['free', 'busy']),
    at: IsoTime,
  }),
  // Only the caller's turns are sent: the app's own turns are not echoed back.
  z.object({
    type: z.literal('voice.call.turn'),
    event_id: z.string(),
    call_id: z.string(),
    turn_id: z.string(),
    text: VoiceText,
    voicemail: z.boolean(),
    at: IsoTime,
  }),
  z.object({
    type: z.literal('voice.call.status'),
    event_id: z.string(),
    call_id: z.string(),
    state: z.enum(CALL_STATES),
    answered_by: AnsweredByEnum.nullable(),
    end_reason: EndReasonEnum.nullable(),
    hung_up_by: HungUpByEnum.nullable(),
    duration_s: z.number().int().nonnegative().nullable(),
    at: IsoTime,
  }),
]);
export type MockVoiceEvent = z.infer<typeof MockVoiceEvent>;

/** The pause between two turns, in milliseconds. */
export const TURN_GAP_MS = 700;

/** Speaking time of a turn: 400 ms a word (about 150 words a minute), and never under a second. */
export function speechMs(text: string): number {
  const words = text.split(/\s+/).filter((w) => w !== '').length;
  return Math.max(1000, words * 400);
}

/**
 * A call's length in whole seconds, from its words: each turn's speech, one gap between each pair of turns, and the
 * real milliseconds the front desk was connected. Never from typing time or model time.
 */
export function callDurationS(turns: readonly { text: string }[], deskMs: number): number {
  const speech = turns.reduce((sum, t) => sum + speechMs(t.text), 0);
  const gaps = Math.max(0, turns.length - 1) * TURN_GAP_MS;
  return Math.round((speech + gaps + deskMs) / 1000);
}
