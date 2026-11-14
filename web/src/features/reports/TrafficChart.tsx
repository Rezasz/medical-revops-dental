import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { LiveReport } from '@contracts';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { CHART_ANIMATION_MS, ChartFrame, ChartTooltip, useLoadAnimation } from '../../ui/charts/ChartFrame';
import { AFTER_HOURS_OPACITY, SERIES } from '../../ui/charts/palette';
import { afterHoursLine, hourLabel, peakLine, trafficRows, trafficTable } from './model';

const PHONE = '(max-width: 767.98px)';
const OFFICE = 'Office hours';
const AFTER = 'After hours';
const AXIS = { fontSize: 11, fill: 'var(--muted)' } as const;

/**
 * Traffic by hour: stacked bars over the 24 practice hours on one value axis. Office bars run from the first series colour to
 * the second; after-hours bars are the second at `AFTER_HOURS_OPACITY`. A phone labels every third hour.
 */
export function TrafficChart({ report, sub }: { report: LiveReport; sub: string }) {
  const phone = useMediaQuery(PHONE);
  const animate = useLoadAnimation(true);
  const rows = trafficRows(report.traffic);
  const peak = peakLine(report.peak);
  const callout = afterHoursLine(report.after_hours_share);
  return (
    <ChartFrame
      title="Traffic by hour"
      sub={sub}
      legend={[
        { label: OFFICE, color: SERIES[0]! },
        { label: `${AFTER} · assistant only`, color: `color-mix(in srgb, var(--series-2) ${Math.round(AFTER_HOURS_OPACITY * 100)}%, transparent)` },
      ]}
      table={trafficTable(report.traffic)}
    >
      {peak !== null && <p className="rpt-peak">{peak}</p>}
      <div className="rpt-chart" role="img" aria-label="Conversations started per hour of the day, office hours and after hours">
        <ResponsiveContainer width="100%" height={phone ? 220 : 260}>
          <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: -18 }} barCategoryGap="18%">
            <defs>
              <linearGradient id="rpt-office-gradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--series-1)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--series-2)' }} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: 'var(--border)' }} interval={phone ? 2 : 0} />
            <YAxis allowDecimals={false} tick={AXIS} tickLine={false} axisLine={false} />
            <Tooltip
              cursor={{ fill: 'var(--surface-2)' }}
              content={(p) => (
                <ChartTooltip
                  {...p}
                  label={hourLabel(Number((p.payload[0]?.payload as { hour?: number } | undefined)?.hour ?? 0))}
                  swatches={{ [OFFICE]: SERIES[0]!, [AFTER]: SERIES[1]! }}
                />
              )}
            />
            <Bar dataKey="office" name={OFFICE} stackId="hour" fill="url(#rpt-office-gradient)" isAnimationActive={animate} animationDuration={CHART_ANIMATION_MS} />
            <Bar dataKey="after_hours" name={AFTER} stackId="hour" fill={SERIES[1]} fillOpacity={AFTER_HOURS_OPACITY} isAnimationActive={animate} animationDuration={CHART_ANIMATION_MS} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {callout !== null && <p className="rpt-callout">{callout}</p>}
    </ChartFrame>
  );
}
