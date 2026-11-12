import { useEffect, useRef, useState } from 'react';

const DURATION_MS = 600;
const reduced = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A number that runs to `target` over 600 ms when it changes (the headline's count from 0 on load, an engine's figures on a
 * refresh). Under `prefers-reduced-motion`, and for the first static render, it is the target at once.
 */
export function useTween(target: number, startAt: number = target): number {
  const [value, setValue] = useState(startAt);
  const current = useRef(startAt);
  useEffect(() => {
    if (reduced() || current.current === target) {
      current.current = target;
      setValue(target);
      return;
    }
    const from = current.current;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / DURATION_MS);
      current.current = Math.round(from + (target - from) * k);
      setValue(current.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return value;
}

/** A whole number that tweens. */
export function Count({ to, from }: { to: number; from?: number }) {
  return <>{useTween(to, from)}</>;
}

/** Text with its whole numbers tweened (not the 7 and 00 of a clock time). */
export function TweenText({ text }: { text: string }) {
  const parts = text.split(/((?<![\d:])\d+(?![\d:]))/);
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <Count key={i} to={Number(p)} /> : p))}
    </>
  );
}
