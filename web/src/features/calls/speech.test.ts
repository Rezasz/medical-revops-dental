import type { CallTurnView } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCallPlayer } from './speech';

// A fake speechSynthesis: it records what is spoken and lets a test end or fail an utterance.
interface Said {
  text: string;
  voice: string | null;
  pitch: number;
  end(): void;
  fail(error: string): void;
}
function fakeSynth(voices: { name: string; lang: string }[] = []) {
  const said: Said[] = [];
  const calls: string[] = [];
  let live: (SpeechSynthesisUtterance & { onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null }) | null = null;
  const synth = {
    getVoices: () => voices as SpeechSynthesisVoice[],
    speak(u: SpeechSynthesisUtterance) {
      live = u as typeof live;
      calls.push('speak');
      said.push({
        text: u.text,
        voice: (u.voice as { name: string } | null)?.name ?? null,
        pitch: u.pitch,
        end: () => (u as typeof live)?.onend?.(),
        fail: (error) => (u as typeof live)?.onerror?.({ error }),
      });
    },
    cancel() {
      calls.push('cancel');
      // A real engine ends the utterance it was reading with an error: the player must not read the next turn for it.
      const u = live;
      live = null;
      u?.onerror?.({ error: 'canceled' });
    },
    pause: () => void calls.push('pause'),
    resume: () => void calls.push('resume'),
  };
  return { synth: synth as unknown as SpeechSynthesis, said, calls };
}

const turns: CallTurnView[] = [
  { id: 1, speaker: 'caller', text: 'Hi, I would like a cleaning.', at_ms: 0, voicemail: false },
  { id: 2, speaker: 'agent', text: 'Sure, what day works?', at_ms: 3000, voicemail: false },
  { id: 3, speaker: 'caller', text: 'Tuesday.', at_ms: 5000, voicemail: false },
];

afterEach(() => vi.restoreAllMocks());

describe('the call player', () => {
  it('Play reads each turn in order and reports the turn being read', () => {
    const f = fakeSynth();
    const seen: (number | null)[] = [];
    const player = createCallPlayer(turns, { lang: 'en', onTurn: (i) => seen.push(i), synth: f.synth });
    expect(player).not.toBeNull();
    expect(player!.state).toBe('idle');
    player!.play();
    expect(player!.state).toBe('playing');
    expect(f.said.map((s) => s.text)).toEqual(['Hi, I would like a cleaning.']);
    f.said[0]!.end();
    f.said[1]!.end();
    expect(f.said.map((s) => s.text)).toEqual(turns.map((t) => t.text));
    expect(seen).toEqual([0, 1, 2]);
    f.said[2]!.end();
    // The last turn ends: no turn is being read, and the player is idle again and can play again.
    expect(seen).toEqual([0, 1, 2, null]);
    expect(player!.state).toBe('idle');
    player!.play();
    expect(f.said.at(-1)?.text).toBe(turns[0]!.text);

    // Two voices of the language: the agent the first, the caller the second, both at normal pitch.
    const two = fakeSynth([
      { name: 'Alba', lang: 'en-US' },
      { name: 'Pilar', lang: 'es-ES' },
      { name: 'Brook', lang: 'en-GB' },
    ]);
    const p2 = createCallPlayer(turns, { lang: 'en', onTurn: () => {}, synth: two.synth })!;
    p2.play();
    two.said[0]!.end();
    two.said[1]!.end();
    expect(two.said.map((s) => [s.voice, s.pitch])).toEqual([['Brook', 1], ['Alba', 1], ['Brook', 1]]);

    // One voice of the language: the same voice for both, the caller a little lower.
    const one = fakeSynth([{ name: 'Pilar', lang: 'es-ES' }, { name: 'Alba', lang: 'en-US' }]);
    const p3 = createCallPlayer(turns, { lang: 'es', onTurn: () => {}, synth: one.synth })!;
    p3.play();
    one.said[0]!.end();
    one.said[1]!.end();
    expect(one.said.map((s) => [s.voice, s.pitch])).toEqual([['Pilar', 0.9], ['Pilar', 1], ['Pilar', 0.9]]);
  });

  it('Pause, Stop and another call cancel speech', () => {
    const f = fakeSynth();
    const seen: (number | null)[] = [];
    const player = createCallPlayer(turns, { lang: 'en', onTurn: (i) => seen.push(i), synth: f.synth })!;
    player.play();
    // Pause holds the turn; Play resumes it, not the call from the top.
    player.pause();
    expect(player.state).toBe('paused');
    expect(f.calls).toContain('pause');
    player.play();
    expect(player.state).toBe('playing');
    expect(f.calls.at(-1)).toBe('resume');
    expect(f.said).toHaveLength(1);

    // Stop cancels the speech, clears the turn and speaks nothing more (the cancelled turn's own error is not "next").
    player.stop();
    expect(player.state).toBe('idle');
    expect(f.calls.at(-1)).toBe('cancel');
    expect(seen.at(-1)).toBeNull();
    expect(f.said).toHaveLength(1);

    // Playing another call's turns cancels this one.
    const other = createCallPlayer([{ id: 9, speaker: 'agent', text: 'Hello there.', at_ms: 0, voicemail: false }], { lang: 'en', onTurn: () => {}, synth: f.synth })!;
    player.play();
    expect(player.state).toBe('playing');
    other.play();
    expect(player.state).toBe('idle');
    expect(other.state).toBe('playing');
    expect(f.said.at(-1)?.text).toBe('Hello there.');
    expect(seen.at(-1)).toBeNull();
    // The cancelled turn's error does not move the other call on, and a real fault ends it quietly.
    const spoken = f.said.length;
    f.said.at(-1)!.fail('synthesis-failed');
    expect(other.state).toBe('idle');
    expect(f.said).toHaveLength(spoken);
  });

  it('with no speechSynthesis there is no player', () => {
    expect(createCallPlayer(turns, { lang: 'en', onTurn: () => {}, synth: null })).toBeNull();
    // Nothing passed and none in the browser (this test runs under node): none either.
    expect(createCallPlayer(turns, { lang: null, onTurn: () => {} })).toBeNull();
  });

  it('never writes a turn, a number or a name to the console', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const f = fakeSynth();
    const player = createCallPlayer(turns, { lang: 'en', onTurn: () => {}, synth: f.synth })!;
    player.play();
    f.said[0]!.fail('synthesis-failed');
    player.play();
    player.pause();
    player.stop();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});
