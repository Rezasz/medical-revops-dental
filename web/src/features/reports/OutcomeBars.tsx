import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { CallOutcome } from '@contracts';
import { CHART_ANIMATION_MS, ChartFrame, ChartTooltip, useLoadAnimation } from '../../ui/charts/ChartFrame';
import { SERIES } from '../../ui/charts/palette';
import { EMPTY_CHART, outcomeRows } from './kpi-model';
import { ChartEmpty } from './TrendChart';

const AXIS = { fontSize: 11, fill: 'var(--muted)' } as const;

/** Calls by outcome: sorted horizontal bars, highest first. It counts every call on the line, staff-logged ones too. */
export function OutcomeBars({ outcomes, sub }: { outcomes: readonly { outcome: CallOutcome; count: number }[] | null; sub: string }) {
  const animate = useLoadAnimation(true);
  const rows = outcomeRows(outcomes ?? []);
  return (
    <ChartFrame title="Calls by outcome" sub={sub} table={{ columns: ['Outcome', 'Calls'], rows: rows.map((r) => [r.label, r.count]) }}>
      {rows.length === 0 ? (
        <ChartEmpty>{EMPTY_CHART.outcomes}</ChartEmpty>
      ) : (
        <div className="rpt-chart" role="img" aria-label="Calls in this range, by how they ended">
          <ResponsiveContainer width="100%" height={rows.length * 34 + 16}>
            <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 28, bottom: 0, left: 0 }} barCategoryGap="22%">
              <CartesianGrid stroke="var(--border)" horizontal={false} />
              <XAxis type="number" hide />
              <YAxis type="category" dataKey="label" tick={AXIS} tickLine={false} axisLine={false} width={120} />
              <Tooltip cursor={{ fill: 'var(--surface-2)' }} content={(p) => <ChartTooltip {...p} />} />
              <Bar dataKey="count" name="Calls" fill={SERIES[0]} radius={[0, 4, 4, 0]} label={{ position: 'right', fontSize: 11, fill: 'var(--muted)' }} isAnimationActive={animate} animationDuration={CHART_ANIMATION_MS} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartFrame>
  );
}
