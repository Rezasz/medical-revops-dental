import { useEffect, useRef, useState } from 'react';

/** The leading whole number of a count's text, and the words after it: "40 waiting" → 40 and " waiting". */
export function splitCount(text: string): { n: number; rest: string } | null {
  const m = /^(\d+)(.*)$/s.exec(text);
  return m ? { n: Number(m[1]), rest: m[2] ?? '' } : null;
}

/** The value `t` of the way (0 to 1) from `from` to `to`, eased out and rounded to a whole number. */
export function tweenValue(from: number, to: number, t: number): number {
  const k = Math.min(1, Math.max(0, t));
  return Math.round(from + (to - from) * (1 - (1 - k) * (1 - k)));
}

export const TWEEN_MS = 400;

const reducedMotion = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A number that glides to its new value over 400 ms when it changes, and just shows it under prefers-reduced-motion
 * (and on the first draw). The first render, and a server render, show `target` itself.
 */
export function useTween(target: number): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  const frame = useRef(0);
  useEffect(() => {
    if (shown === target) return;
    if (reducedMotion()) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = performance.now();
    const begin = from.current;
    const step = (now: number): void => {
      const t = (now - start) / TWEEN_MS;
      const v = tweenValue(begin, target, t);
      from.current = v;
      setShown(v);
      if (t < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
    // `shown` is the tween's own output: only a new target restarts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  return shown;
}

/** A count's text with its leading number tweened: a chip's "40 waiting", a strip's "212". Text with no number is shown as is. */
export function CountText({ text }: { text: string }) {
  const parts = splitCount(text);
  const n = useTween(parts?.n ?? 0);
  return <>{parts ? `${n}${parts.rest}` : text}</>;
}
