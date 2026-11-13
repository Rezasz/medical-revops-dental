import { describe, expect, it } from 'vitest';
import {
  CALL_STATES,
  MockVoiceEvent,
  TURN_GAP_MS,
  VOICE_TEXT_MAX,
  VoiceDialRequest,
  VoiceSayRequest,
  VoiceText,
  callDurationS,
  speechMs,
} from './mockVoice.js';

const words = (n: number): string => Array.from({ length: n }, () => 'word').join(' ');

describe('the mock voice contract', () => {
  it('speech is 400 ms a word with a 1-second floor', () => {
    expect(speechMs('Hi')).toBe(1000);
    expect(speechMs(words(2))).toBe(1000);
    expect(speechMs(words(3))).toBe(1200);
    expect(speechMs(words(150))).toBe(60_000);
    // Runs of spaces, line breaks and the edges are not words.
    expect(speechMs(`  ${words(5)} \n\n ${words(5)}  `)).toBe(4000);
  });

  it('a duration is the spoken turns, the gaps and the desk time, rounded', () => {
    expect(TURN_GAP_MS).toBe(700);
    // No turns, no desk: nothing was said, so no time.
    expect(callDurationS([], 0)).toBe(0);
    // One 10-word turn: 4 s, and no gap before or after a lone turn.
    expect(callDurationS([{ text: words(10) }], 0)).toBe(4);
    // Three turns of 1 s, 2 s, 3 s: 6 s of speech and two gaps of 0.7 s = 7.4 s.
    expect(callDurationS([{ text: words(1) }, { text: words(5) }, { text: words(8) }], 0)).toBe(Math.round((1000 + 2000 + 3200 + 2 * TURN_GAP_MS) / 1000));
    // The desk's connected time is added, in real milliseconds, then the sum is rounded.
    expect(callDurationS([], 5000)).toBe(5);
    expect(callDurationS([{ text: words(10) }], 1600)).toBe(6);
    expect(callDurationS([{ text: words(10) }], 1400)).toBe(5);
  });

  it('voice text over 1,600 characters fails the schema', () => {
    expect(VOICE_TEXT_MAX).toBe(1600);
    expect(VoiceText.safeParse('x'.repeat(1600)).success).toBe(true);
    expect(VoiceText.safeParse('x'.repeat(1601)).success).toBe(false);
    // The cap applies after trimming, and blank text is not a turn.
    expect(VoiceText.safeParse(`  ${'x'.repeat(1600)}  `).success).toBe(true);
    expect(VoiceText.safeParse('   ').success).toBe(false);
    expect(VoiceText.safeParse('').success).toBe(false);
    // Both requests carry it, and neither takes an unknown field.
    expect(VoiceSayRequest.safeParse({ text: 'x'.repeat(1601) }).success).toBe(false);
    expect(VoiceSayRequest.safeParse({ text: 'Hello.', extra: 1 }).success).toBe(false);
    const dial = { from: '+16025550100', to: '+14805550142', say: 'Hello.' };
    expect(VoiceDialRequest.safeParse(dial).success).toBe(true);
    expect(VoiceDialRequest.safeParse({ ...dial, say: 'x'.repeat(1601) }).success).toBe(false);
    expect(VoiceDialRequest.safeParse({ ...dial, to: 'not-a-number' }).success).toBe(false);
    expect(VoiceDialRequest.safeParse({ ...dial, client_ref: 'r'.repeat(65) }).success).toBe(false);
    expect(VoiceDialRequest.safeParse({ ...dial, surprise: true }).success).toBe(false);
  });

  it('the webhook events parse by type, and a turn over the cap does not', () => {
    expect(CALL_STATES).toEqual(['ringing', 'in_progress', 'ended']);
    const at = '2026-11-10T17:00:00.000Z';
    const incoming = { type: 'voice.call.incoming', event_id: 'evt_1', call_id: 'call_1', from: '+14805550142', to: '+16025550100', desk: 'free', at };
    const turn = { type: 'voice.call.turn', event_id: 'evt_2', call_id: 'call_1', turn_id: 'turn_1', text: 'Hello.', voicemail: false, at };
    const status = {
      type: 'voice.call.status',
      event_id: 'evt_3',
      call_id: 'call_1',
      state: 'ended',
      answered_by: 'agent',
      end_reason: 'completed',
      hung_up_by: 'caller',
      duration_s: 12,
      at,
    };
    for (const event of [incoming, turn, status]) expect(MockVoiceEvent.parse(event)).toEqual(event);
    expect(MockVoiceEvent.safeParse({ ...turn, text: 'x'.repeat(1601) }).success).toBe(false);
    expect(MockVoiceEvent.safeParse({ ...status, state: 'queued' }).success).toBe(false);
    expect(MockVoiceEvent.safeParse({ ...status, hung_up_by: 'nobody' }).success).toBe(false);
    expect(MockVoiceEvent.safeParse({ ...incoming, desk: 'away' }).success).toBe(false);
    expect(MockVoiceEvent.safeParse({ type: 'sms.inbound', event_id: 'evt_4' }).success).toBe(false);
  });
});
