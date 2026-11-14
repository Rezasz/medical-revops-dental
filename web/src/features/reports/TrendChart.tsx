import { Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { SiteStats } from '@contracts';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { CHART_ANIMATION_MS, ChartFrame, ChartTooltip, useLoadAnimation } from '../../ui/charts/ChartFrame';
import { SERIES } from '../../ui/charts/palette';
import { Sparkline } from '../../ui/charts/Sparkline';
import { containmentRows, EMPTY_CHART, trendRows, valueText } from './kpi-model';

const PHONE = '(max-width: 767.98px)';
const AXIS = { fontSize: 11, fill: 'var(--muted)' } as const;

/** The one muted line a chart with nothing to draw shows inside its frame. */
export function ChartEmpty({ children }: { children: string }) {
  return <p className="rpt-kpi-chart-empty">{children}</p>;
}

/** Containment by week: a line on one percent axis over 13 weeks ending today, whatever the range. A week with no conversation is a gap. */
export function ContainmentLine({ weeks }: { weeks: readonly { week: string; pct: number | null }[] | null }) {
  const phone = useMediaQuery(PHONE);
  const animate = useLoadAnimation(true);
  const rows = containmentRows(weeks ?? []);
  const drawn = rows.some((r) => r.pct !== null);
  return (
    <ChartFrame
      title="Resolved by the assistant, by week"
      sub="13 weeks ending today"
      table={{ columns: ['Week of', 'Resolved'], rows: rows.map((r) => [r.label, r.pct === null ? '—' : valueText(r.pct, 'pct')]) }}
    >
      {!drawn ? (
        <ChartEmpty>{EMPTY_CHART.containment}</ChartEmpty>
      ) : (
        <div className="rpt-chart" role="img" aria-label="The share of conversations the assistant resolved, for each of the last 13 weeks">
          <ResponsiveContainer width="100%" height={phone ? 200 : 240}>
            <LineChart data={rows} margin={{ top: 8, right: 22, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: 'var(--border)' }} interval={phone ? 2 : 1} />
              <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v} %`} tick={AXIS} tickLine={false} axisLine={false} width={46} />
              <Tooltip cursor={{ stroke: 'var(--border)' }} content={(p) => <ChartTooltip {...p} format={(v) => valueText(v, 'pct')} />} />
              <Line dataKey="pct" name="Resolved" type="monotone" stroke={SERIES[0]} strokeWidth={2.5} dot={{ r: 3, fill: SERIES[0], strokeWidth: 0 }} connectNulls={false} isAnimationActive={animate} animationDuration={CHART_ANIMATION_MS} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartFrame>
  );
}

/** Website visitors as an area, with bookings as their own sparkline below: small multiples, never a second axis. */
export function VisitorsArea({ trend }: { trend: SiteStats['trend'] | null }) {
  const phone = useMediaQuery(PHONE);
  const animate = useLoadAnimation(true);
  const rows = trendRows(trend ?? []);
  const bookings = rows.reduce((sum, r) => sum + r.bookings, 0);
  const visitors = rows.reduce((sum, r) => sum + r.visitors, 0);
  return (
    <ChartFrame
      title="Website visitors"
      sub="Last 30 days"
      table={{ columns: ['Day', 'Visitors', 'Bookings'], rows: rows.map((r) => [r.label, r.visitors, r.bookings]) }}
    >
      {rows.length === 0 || visitors === 0 ? (
        <ChartEmpty>{EMPTY_CHART.site}</ChartEmpty>
      ) : (
        <>
          <div className="rpt-chart" role="img" aria-label="Website visitors for each of the last 30 days">
            <ResponsiveContainer width="100%" height={phone ? 160 : 190}>
              <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                <defs>
                  <linearGradient id="rpt-kpi-visitors" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" style={{ stopColor: 'var(--series-1)', stopOpacity: 0.35 }} />
                    <stop offset="100%" style={{ stopColor: 'var(--series-1)', stopOpacity: 0.04 }} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: 'var(--border)' }} interval={phone ? 9 : 4} />
                <YAxis allowDecimals={false} tick={AXIS} tickLine={false} axisLine={false} />
                <Tooltip cursor={{ stroke: 'var(--border)' }} content={(p) => <ChartTooltip {...p} />} />
                <Area dataKey="visitors" name="Visitors" type="monotone" stroke={SERIES[0]} strokeWidth={2} fill="url(#rpt-kpi-visitors)" isAnimationActive={animate} animationDuration={CHART_ANIMATION_MS} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="rpt-kpi-multiple">
            <p className="rpt-kpi-multiple__label">
              Bookings <b>{bookings.toLocaleString('en-US')}</b>
            </p>
            <Sparkline values={rows.map((r) => r.bookings)} label={`Website bookings by day, ${bookings} in 30 days`} />
          </div>
        </>
      )}
    </ChartFrame>
  );
}
