import type { VisibilityScore } from '@contracts';
import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import { deltaView, scoreValue, sparkPath, type DeltaView } from './model';

const W = 120;
const H = 32;
const PAD = 3;

/** A 12-week sparkline in inline SVG: no chart dependency. It draws once, and not at all under reduced motion (the CSS). */
export function Sparkline({ trend }: { trend: VisibilityScore['trend'] }) {
  const d = sparkPath(trend, W, H, PAD);
  if (d === null) return <div className="vis-spark vis-spark--empty" aria-hidden />;
  return (
    <svg className="vis-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${trend.length} weekly points`}>
      <path className="vis-spark__line" d={d} pathLength={1} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** The four-week change: an arrow in the direction it moved, coloured by whether that is the better way. */
export function Delta({ view }: { view: DeltaView }) {
  const Icon = view.direction === 'up' ? ArrowUp : view.direction === 'down' ? ArrowDown : Minus;
  return (
    <span className={`vis-delta vis-delta--${view.tone}`} aria-label={view.label}>
      {view.direction !== 'none' && <Icon size={13} strokeWidth={2.6} aria-hidden />}
      <span aria-hidden>{view.text}</span>
    </span>
  );
}

/**
 * One score: its label, the value and unit, a 12-week sparkline and the four-week delta. The featured tile (Answers
 * owned) sits on the brand gradient.
 */
export function ScoreTile({ score, featured = false }: { score: VisibilityScore; featured?: boolean }) {
  const { value, unit } = scoreValue(score);
  return (
    <div className={`vis-tile ${featured ? 'vis-tile--featured' : ''}`}>
      <span className="vis-tile__label">{score.label}</span>
      <div className="vis-tile__main">
        <span className="vis-tile__value">{value}</span>
        <span className="vis-tile__unit">{unit}</span>
      </div>
      <Sparkline trend={score.trend} />
      <div className="vis-tile__foot">
        <Delta view={deltaView(score)} />
        <span className="vis-tile__since">vs 4 weeks ago</span>
      </div>
    </div>
  );
}
