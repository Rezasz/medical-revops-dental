import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { TreatmentFunnel } from '@contracts';
import { CHART_ANIMATION_MS, ChartFrame, ChartTooltip, useLoadAnimation } from '../../ui/charts/ChartFrame';
import { SERIES } from '../../ui/charts/palette';
import { funnelBars, reasonChips } from '../workflows/treatment/model';
import { EMPTY_CHART } from './kpi-model';
import { ChartEmpty } from './TrendChart';

const AXIS = { fontSize: 11, fill: 'var(--muted)' } as const;

/**
 * The treatment acceptance funnel: horizontal bars from presented to completed, and the reasons given as a ranked list beside it. `sub` is
 * the range in words, as `OutcomeBars` takes it: the funnel's own `days` is the range's days less one, so it is never printed.
 */
export function FunnelChart({ funnel, sub }: { funnel: TreatmentFunnel | null; sub: string }) {
  const animate = useLoadAnimation(true);
  const bars = funnel === null ? [] : funnelBars(funnel);
  const presented = bars[0]?.count ?? 0;
  const reasons = funnel === null ? [] : reasonChips(funnel).sort((a, b) => b.count - a.count);
  const top = reasons[0]?.count ?? 0;
  return (
    <ChartFrame
      title="Treatment acceptance"
      sub={`Plans presented · ${sub}`}
      table={{ columns: ['Step', 'Plans', 'Share of presented'], rows: bars.map((b) => [b.label, b.count, b.value.split(' · ')[1] ?? '—']) }}
    >
      {funnel === null || presented === 0 ? (
        <ChartEmpty>{EMPTY_CHART.funnel}</ChartEmpty>
      ) : (
        <div className="rpt-kpi-funnel">
          <div className="rpt-chart" role="img" aria-label="Treatment plans at each step, from presented to completed">
            <ResponsiveContainer width="100%" height={bars.length * 34 + 16}>
              <BarChart data={bars} layout="vertical" margin={{ top: 0, right: 28, bottom: 0, left: 0 }} barCategoryGap="22%">
                <CartesianGrid stroke="var(--border)" horizontal={false} />
                <XAxis type="number" hide domain={[0, presented]} />
                <YAxis type="category" dataKey="label" tick={AXIS} tickLine={false} axisLine={false} width={96} />
                <Tooltip cursor={{ fill: 'var(--surface-2)' }} content={(p) => <ChartTooltip {...p} />} />
                <Bar dataKey="count" name="Plans" fill={SERIES[0]} radius={[0, 4, 4, 0]} label={{ position: 'right', fontSize: 11, fill: 'var(--muted)' }} isAnimationActive={animate} animationDuration={CHART_ANIMATION_MS} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="rpt-kpi-reasons">
            <h4 className="rpt-kpi-reasons__title">Why plans wait</h4>
            {reasons.length === 0 ? (
              <p className="rpt-kpi-chart-empty">No reasons given yet</p>
            ) : (
              <ol className="rpt-kpi-reasons__list">
                {reasons.map((r) => (
                  <li key={r.key} className="rpt-kpi-reasons__row">
                    <span className="rpt-kpi-reasons__label">{r.label}</span>
                    <b className="rpt-kpi-reasons__count">{r.count}</b>
                    <span className="rpt-kpi-reasons__bar" aria-hidden>
                      <span style={{ width: `${(r.count * 100) / top}%` }} />
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </ChartFrame>
  );
}
