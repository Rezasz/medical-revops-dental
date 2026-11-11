import type { TestRunView } from '@contracts';
import type { KeyboardEvent } from 'react';
import { BARS, passBars } from './model';

const BAR_W = 14;
const GAP = 6;
const H = 72;
/** The least a bar shows, so a run that passed nothing is still there to click. */
const FLOOR = 3;

/**
 * "Pass rate per run": a bar per run for the last 20, oldest on the left, its height the share of cases that passed;
 * success, danger, or muted for a stopped or interrupted run. Each bar's title names the run; a click shows it.
 */
export function PassRate({ runs, selected, onSelect }: { runs: TestRunView[]; selected: number | null; onSelect: (runId: number) => void }) {
  const bars = passBars(runs);
  if (bars.length === 0) return <p className="small muted">No runs yet.</p>;
  const width = BARS * (BAR_W + GAP);
  const onKey = (e: KeyboardEvent<SVGGElement>, id: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(id);
    }
  };
  return (
    <svg className="ts-chart" viewBox={`0 0 ${width} ${H}`} preserveAspectRatio="xMinYMax meet" role="group" aria-label="Pass rate per run">
      <line className="ts-chart__base" x1={0} x2={width} y1={H - 0.5} y2={H - 0.5} />
      {bars.map((b, i) => {
        const h = Math.max(FLOOR, Math.round(b.ratio * H));
        return (
          <g
            key={b.id}
            className={`ts-bar ts-bar--${b.tone} ${b.id === selected ? 'ts-bar--on' : ''}`}
            role="button"
            tabIndex={0}
            aria-label={b.title}
            aria-pressed={b.id === selected}
            onClick={() => onSelect(b.id)}
            onKeyDown={(e) => onKey(e, b.id)}
          >
            <title>{b.title}</title>
            <rect className="ts-bar__hit" x={i * (BAR_W + GAP)} y={0} width={BAR_W + GAP} height={H} />
            <rect className="ts-bar__fill" x={i * (BAR_W + GAP) + GAP / 2} y={H - h} width={BAR_W} height={h} rx={3} />
          </g>
        );
      })}
    </svg>
  );
}
