import type { CallDetail } from '@contracts';
import { Pause, Play } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { playPlan, playPosition, playTime } from './model';
import { createCallPlayer, type CallPlayer } from './speech';

// Play (plan FD-65): the browser reads the transcript aloud and the bar follows it. The speech itself is speech.ts; this
// is the control, the track of one segment per turn and the clock. Nothing is recorded or sent, and nothing is logged.

type Status = 'idle' | 'playing' | 'paused';

const TICK_MS = 200;

/** Why Play is off, or null when it can run: a desk call has no transcript, a call with no turns has nothing to read. */
export function playBlocked(call: Pick<CallDetail, 'handled_by' | 'transcript'>): string | null {
  if (call.handled_by === 'staff') return 'Answered by the front desk — no transcript.';
  if (call.transcript.length === 0) return 'No transcript for this call.';
  if (typeof speechSynthesis === 'undefined') return "This browser can't read calls aloud.";
  return null;
}

/**
 * The player's state for one call: the turn being read, the playhead in milliseconds and the three controls. The player
 * is made when Play is pressed, from the transcript as it is then, and is stopped by Stop, Escape, another call and
 * closing the panel (the unmount).
 */
export function useCallPlayer(call: CallDetail, onTurn?: (i: number | null) => void) {
  const plan = useMemo(() => playPlan(call.transcript), [call.transcript]);
  const [status, setStatus] = useState<Status>('idle');
  const [turn, setTurn] = useState<number | null>(null);
  const [into, setInto] = useState(0);
  const player = useRef<CallPlayer | null>(null);
  // The time into the turn being read: what has run before the last pause, and when the running stretch began.
  const clock = useRef({ before: 0, since: 0 });
  const onTurnRef = useRef(onTurn);
  onTurnRef.current = onTurn;

  const stop = (): void => {
    const p = player.current;
    player.current = null;
    p?.stop();
    setStatus('idle');
    setTurn(null);
    setInto(0);
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;

  // A different call, or none: whatever was being read stops. The cleanup is also the panel closing.
  useEffect(() => () => stopRef.current(), [call.id]);

  useEffect(() => {
    if (status === 'idle') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stopRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [status]);

  useEffect(() => {
    if (status !== 'playing') return;
    const t = setInterval(() => setInto(clock.current.before + performance.now() - clock.current.since), TICK_MS);
    return () => clearInterval(t);
  }, [status]);

  const play = (): void => {
    if (player.current?.state === 'paused') {
      clock.current.since = performance.now();
      player.current.play();
      setStatus('playing');
      return;
    }
    const p = createCallPlayer(call.transcript, {
      lang: call.language,
      onTurn: (i) => {
        onTurnRef.current?.(i);
        if (i === null) {
          player.current = null;
          setStatus('idle');
          setTurn(null);
          setInto(0);
          return;
        }
        clock.current = { before: 0, since: performance.now() };
        setTurn(i);
        setInto(0);
      },
    });
    if (p === null) return;
    player.current = p;
    setStatus('playing');
    p.play();
  };

  const pause = (): void => {
    const p = player.current;
    if (p === null || p.state !== 'playing') return;
    clock.current.before += performance.now() - clock.current.since;
    p.pause();
    setStatus('paused');
  };

  return { plan, status, turn, position: playPosition(plan, turn, into), play, pause, stop };
}

export type CallPlayback = ReturnType<typeof useCallPlayer>;

/** The bar of a call's detail: a round gradient button, a track with one segment per turn, a playhead and "0:42 / 2:14". */
export function PlayBar({ playback, blocked, round }: { playback: CallPlayback; blocked: string | null; round?: boolean }) {
  const { plan, status, position } = playback;
  const total = Math.max(plan.total_ms, 1);
  const button = (
    <button
      type="button"
      className="calls-play__btn"
      disabled={blocked !== null}
      aria-label={status === 'playing' ? 'Pause' : 'Play'}
      onClick={status === 'playing' ? playback.pause : playback.play}
    >
      {status === 'playing' ? <Pause size={round ? 22 : 16} aria-hidden /> : <Play size={round ? 22 : 16} aria-hidden />}
      {!round && <span>{status === 'playing' ? 'Pause' : 'Play'}</span>}
    </button>
  );
  const clock = (
    <span className="calls-play__time" aria-label="Position">
      {playTime(position)} / {playTime(plan.total_ms)}
    </span>
  );
  return (
    <div className={`calls-play ${round ? 'calls-play--round' : ''}`}>
      <div className="calls-play__bar">
        {round ? (
          <span className="calls-play__ring">
            <svg viewBox="0 0 44 44" aria-hidden>
              <circle className="calls-ring__track" cx="22" cy="22" r="20" />
              <circle className="calls-ring__fill" cx="22" cy="22" r="20" pathLength={100} strokeDasharray={`${(position / total) * 100} 100`} />
            </svg>
            {button}
          </span>
        ) : (
          button
        )}
        <div className="calls-play__track" role="progressbar" aria-label="Call playback" aria-valuemin={0} aria-valuemax={plan.total_ms} aria-valuenow={Math.round(position)}>
          {plan.segments.map((s) => (
            <span
              key={s.turn}
              className={`calls-seg calls-seg--${s.voicemail ? 'voicemail' : s.speaker} ${playback.turn === s.turn ? 'calls-seg--now' : ''}`}
              style={{ left: `${(s.from_ms / total) * 100}%`, width: `${Math.max(((s.to_ms - s.from_ms) / total) * 100, 0.6)}%` }}
            />
          ))}
          <span className="calls-play__head" style={{ left: `${(position / total) * 100}%` }} />
        </div>
        {clock}
        {status !== 'idle' && (
          <button type="button" className="calls-play__stop" onClick={playback.stop}>
            Stop
          </button>
        )}
      </div>
      {blocked && <p className="calls-play__note muted small">{blocked}</p>}
    </div>
  );
}
