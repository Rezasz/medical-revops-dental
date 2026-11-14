import { SERIES } from './palette';
import './charts.css';

const W = 100;
const H = 28;
const PAD = 2;

/** A tiny trend line for a card or a table row: inline SVG, no axes, `label` is what a screen reader hears. */
export function Sparkline({ values, label }: { values: readonly number[]; label: string }) {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo;
  const x = (i: number): number => (values.length === 1 ? W / 2 : PAD + (i * (W - 2 * PAD)) / (values.length - 1));
  // A flat series sits mid-height rather than on the floor.
  const y = (v: number): number => (span === 0 ? H / 2 : H - PAD - ((v - lo) / span) * (H - 2 * PAD));
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return (
    <svg className="sparkline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      {values.length > 1 && <polyline className="sparkline__line" points={points} fill="none" stroke={SERIES[0]} vectorEffect="non-scaling-stroke" />}
      {/* The SVG stretches to its box, so a circle would turn oval: a zero-length path with round caps stays a round dot. */}
      {values.length > 0 && (
        <path
          className="sparkline__end"
          d={`M${x(values.length - 1)} ${y(values[values.length - 1]!)}h0`}
          fill="none"
          stroke={SERIES[0]}
          strokeWidth="4.8"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}
