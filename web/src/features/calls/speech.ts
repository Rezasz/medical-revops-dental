import type { CallTurnView } from '@contracts';

// Play (plan FD-65): the browser reads a call's transcript aloud through `speechSynthesis`, one turn at a time, the agent
// and the caller in two voices of the call's language when the browser has two. Nothing is recorded or sent, and nothing
// here writes to the console: a turn's words, like a number or a name, never leave the page.

export interface CallPlayer {
  play(): void;
  pause(): void;
  stop(): void;
  readonly state: 'idle' | 'playing' | 'paused';
}

/** With a single voice, the caller is told apart from the agent by a lower pitch. */
const CALLER_PITCH = 0.9;
/** Spoken for a call whose language is known but whose voice has no `lang` of its own. */
const LANG_TAGS = { en: 'en-US', es: 'es-US' } as const;

/** The player that is playing or paused: playing another call's turns cancels it. */
let current: CallPlayer | null = null;

function browserSynth(): SpeechSynthesis | null {
  return typeof speechSynthesis === 'undefined' ? null : speechSynthesis;
}

/** A SpeechSynthesisUtterance, or a plain object with its fields where the browser has no such class (the tests). */
function utterance(text: string): SpeechSynthesisUtterance {
  return typeof SpeechSynthesisUtterance === 'function' ? new SpeechSynthesisUtterance(text) : ({ text } as SpeechSynthesisUtterance);
}

/**
 * A player for the call's turns, or null when the browser cannot speak (no `speechSynthesis`). `lang` picks the voices
 * (null: the browser's default). `onTurn(i)` says which turn is being read, and `onTurn(null)` that none is. `synth` is
 * for tests.
 */
export function createCallPlayer(
  turns: readonly CallTurnView[],
  o: { lang: 'en' | 'es' | null; onTurn(i: number | null): void; synth?: SpeechSynthesis | null },
): CallPlayer | null {
  const synth = o.synth === undefined ? browserSynth() : o.synth;
  if (synth === null) return null;

  let state: CallPlayer['state'] = 'idle';
  // Each start and stop moves it on, so an utterance that ends after it was cancelled cannot read the next turn.
  let run = 0;

  /** The voices of the call's language: the agent the first, the caller the second when there is one; read when Play starts, as browsers load them late. */
  function voices(): { agent: SpeechSynthesisVoice | null; caller: SpeechSynthesisVoice | null; callerPitch: number } {
    const all = synth!.getVoices();
    const own = o.lang === null ? all : all.filter((v) => v.lang.toLowerCase().startsWith(o.lang as string));
    const agent = own[0] ?? null;
    const second = own[1] ?? null;
    return { agent, caller: second ?? agent, callerPitch: second === null ? CALLER_PITCH : 1 };
  }

  function finish(): void {
    state = 'idle';
    if (current === self) current = null;
    o.onTurn(null);
  }

  function speak(i: number, mine: number, v: ReturnType<typeof voices>): void {
    const turn = turns[i];
    if (turn === undefined) return finish();
    const u = utterance(turn.text);
    const voice = turn.speaker === 'agent' ? v.agent : v.caller;
    if (voice !== null) u.voice = voice;
    const lang = voice?.lang ?? (o.lang === null ? '' : LANG_TAGS[o.lang]);
    if (lang !== '') u.lang = lang;
    u.pitch = turn.speaker === 'agent' ? 1 : v.callerPitch;
    u.onend = () => {
      if (mine !== run) return;
      speak(i + 1, mine, v);
    };
    u.onerror = () => {
      // A cancel (Stop, another call) already moved `run` on; any other fault ends the reading quietly.
      if (mine === run) {
        run += 1;
        finish();
      }
    };
    o.onTurn(i);
    synth!.speak(u);
  }

  const self: CallPlayer = {
    get state() {
      return state;
    },
    play() {
      if (state === 'playing') return;
      if (state === 'paused') {
        state = 'playing';
        synth.resume();
        return;
      }
      if (current !== null && current !== self) current.stop();
      current = self;
      state = 'playing';
      run += 1;
      speak(0, run, voices());
    },
    pause() {
      if (state !== 'playing') return;
      state = 'paused';
      synth.pause();
    },
    stop() {
      if (state === 'idle') return;
      run += 1;
      synth.cancel();
      finish();
    },
  };
  return self;
}
