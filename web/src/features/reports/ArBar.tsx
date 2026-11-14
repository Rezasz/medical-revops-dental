import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ArAgingBody } from '@contracts';
import { CHART_ANIMATION_MS, ChartFrame, ChartTooltip, useLoadAnimation } from '../../ui/charts/ChartFrame';
import { SERIES } from '../../ui/charts/palette';
import { arSegments, EMPTY_CHART, valueText } from './kpi-model';
import { ChartEmpty } from './TrendChart';

/** What patients owe by age: one stacked horizontal bar of the four buckets, with a legend and the amounts in its Table view. */
export function ArBar({ buckets }: { buckets: ArAgingBody['buckets'] | null }) {
  const animate = useLoadAnimation(true);
  const segments = buckets === null ? [] : arSegments(buckets);
  const total = segments.reduce((sum, s) => sum + s.cents, 0);
  const owed = total > 0;
  const row = { name: 'AR', ...Object.fromEntries(segments.map((s) => [s.key, s.cents])) };
  return (
    <ChartFrame
      title="Accounts receivable by age"
      sub="From the latest AR aging report"
      legend={segments.map((s, i) => ({ label: s.label, color: SERIES[i]! }))}
      table={{ columns: ['Age', 'Owed', 'Share'], rows: segments.map((s) => [s.label, s.text, `${Math.round(s.share)} %`]) }}
    >
      {!owed ? (
        <ChartEmpty>{EMPTY_CHART.ar}</ChartEmpty>
      ) : (
        <div className="rpt-chart" role="img" aria-label="Money owed to the practice, by how long it has been owed">
          <ResponsiveContainer width="100%" height={84}>
            <BarChart data={[row]} layout="vertical" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <XAxis type="number" hide domain={[0, total]} />
              <YAxis type="category" hide dataKey="name" />
              <Tooltip cursor={{ fill: 'var(--surface-2)' }} content={(p) => <ChartTooltip {...p} swatches={Object.fromEntries(segments.map((s, i) => [s.label, SERIES[i]!]))} format={(v) => valueText(v, 'cents')} />} />
              {segments.map((s, i) => (
                <Bar key={s.key} dataKey={s.key} name={s.label} stackId="ar" fill={SERIES[i]} isAnimationActive={animate} animationDuration={CHART_ANIMATION_MS} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartFrame>
  );
}
