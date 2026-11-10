import type { AgentCardData, AgentReportRow, ReportOverview } from '@contracts';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  LabelList,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { percent } from '../../lib/format';
import { BRAND, dayLabel, funnelBars, leaderboard, perDayChart, ringData, sourceSlices } from './model';
import { CHART_ANIMATION_MS } from './motion';

const TOOLTIP = {
  contentStyle: {
    background: BRAND.surface,
    border: `1px solid ${BRAND.border}`,
    borderRadius: 10,
    boxShadow: 'var(--shadow)',
    fontSize: 13,
    color: BRAND.text,
  },
  labelStyle: { fontWeight: 700, color: BRAND.text },
  cursor: { fill: 'var(--surface-2)' },
} as const;

const AXIS = { fontSize: 12, fill: BRAND.muted } as const;

/** Every chart takes `animate` from useLoadAnimation: true once at load, never under reduced motion. */
interface Animated {
  animate: boolean;
}

const anim = (animate: boolean) => ({ isAnimationActive: animate, animationDuration: CHART_ANIMATION_MS });

export function LeadsAreaChart({ data, animate }: Animated & { data: ReportOverview['per_day'] }) {
  const rows = perDayChart(data);
  return (
    <div className="rep-chart" role="img" aria-label="Leads per day, all against qualified">
      <ResponsiveContainer width="100%" height={220}>
        <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: -20 }}>
          <defs>
            <linearGradient id="rep-all" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={BRAND.accent} stopOpacity={0.35} />
              <stop offset="100%" stopColor={BRAND.accent} stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id="rep-qualified" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={BRAND.warning} stopOpacity={0.5} />
              <stop offset="100%" stopColor={BRAND.warning} stopOpacity={0.05} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={BRAND.border} vertical={false} />
          <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: BRAND.border }} minTickGap={16} />
          <YAxis allowDecimals={false} tick={AXIS} tickLine={false} axisLine={false} />
          <Tooltip {...TOOLTIP} />
          <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
          <Area type="monotone" dataKey="leads" name="All leads" stroke={BRAND.accent} strokeWidth={2} fill="url(#rep-all)" {...anim(animate)} />
          <Area type="monotone" dataKey="qualified" name="Qualified" stroke={BRAND.warning} strokeWidth={2} fill="url(#rep-qualified)" {...anim(animate)} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function SourceDonut({ data, animate }: Animated & { data: ReportOverview['by_source'] }) {
  const slices = sourceSlices(data);
  const total = slices.reduce((n, s) => n + s.value, 0);
  if (total === 0) return null;
  return (
    <div className="rep-donut">
      <div className="rep-chart rep-donut__chart" role="img" aria-label="Leads by source">
        <ResponsiveContainer width="100%" height={180}>
          <PieChart>
            <Tooltip {...TOOLTIP} formatter={(v) => [`${String(v)} (${percent(Number(v) / total)})`, 'Leads']} />
            <Pie data={slices} dataKey="value" nameKey="label" innerRadius="58%" outerRadius="90%" paddingAngle={2} stroke="none" {...anim(animate)}>
              {slices.map((s) => (
                <Cell key={s.key} fill={s.color} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="rep-donut__total">
          <span className="big-number">{total}</span>
          <span className="muted small">leads</span>
        </div>
      </div>
      <ul className="rep-legend">
        {slices.map((s) => (
          <li key={s.key}>
            <span className="rep-dot" style={{ background: s.color }} />
            {s.label}
            <b>{s.value}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function FunnelChart({ data, animate }: Animated & { data: ReportOverview['funnel'] }) {
  const bars = funnelBars(data);
  return (
    <div className="rep-chart" role="img" aria-label="Funnel from new to won or lost">
      <ResponsiveContainer width="100%" height={bars.length * 34 + 12}>
        <BarChart data={bars} layout="vertical" margin={{ top: 0, right: 36, bottom: 0, left: 0 }} barCategoryGap={6}>
          <XAxis type="number" hide domain={[0, 'dataMax']} />
          <YAxis type="category" dataKey="label" width={92} tick={AXIS} tickLine={false} axisLine={false} />
          <Tooltip {...TOOLTIP} formatter={(v, _n, item) => [`${String(v)} (${percent((item.payload as { share: number }).share)} of new)`, 'Leads']} />
          <Bar dataKey="count" name="Leads" radius={[0, 6, 6, 0]} {...anim(animate)}>
            {bars.map((b) => (
              <Cell key={b.stage} fill={b.color} />
            ))}
            <LabelList dataKey="count" position="right" style={{ fontSize: 12, fontWeight: 700, fill: BRAND.text }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function LeaderboardChart({ rows, animate }: Animated & { rows: AgentReportRow[] }) {
  const data = leaderboard(rows);
  if (data.length === 0) return null;
  return (
    <div className="rep-chart" role="img" aria-label="Agent leaderboard: contacted, viewing, won">
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -20 }}>
          <CartesianGrid stroke={BRAND.border} vertical={false} />
          <XAxis dataKey="name" tick={AXIS} tickLine={false} axisLine={{ stroke: BRAND.border }} interval={0} />
          <YAxis allowDecimals={false} tick={AXIS} tickLine={false} axisLine={false} />
          <Tooltip {...TOOLTIP} />
          <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="contacted" name="Contacted" stackId="a" fill={BRAND.accent2} {...anim(animate)} />
          <Bar dataKey="viewing" name="Viewing" stackId="a" fill={BRAND.warning} {...anim(animate)} />
          <Bar dataKey="won" name="Won" stackId="a" fill={BRAND.success} radius={[6, 6, 0, 0]} {...anim(animate)} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Doughnut with the close rate in the middle. */
export function CloseRing({ rate, animate }: Animated & { rate: number | null }) {
  return (
    <div className="rep-ring" role="img" aria-label={`Close rate ${percent(rate)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={ringData(rate)} dataKey="value" innerRadius="72%" outerRadius="100%" startAngle={90} endAngle={-270} stroke="none" {...anim(animate)}>
            {ringData(rate).map((s) => (
              <Cell key={s.name} fill={s.color} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="rep-ring__label">
        <span className="big-number">{percent(rate)}</span>
        <span className="muted small">close rate</span>
      </div>
    </div>
  );
}

export function AssignedColumns({ data, animate }: Animated & { data: AgentCardData['per_day'] }) {
  const rows = data.map((d) => ({ ...d, label: dayLabel(d.date) }));
  return (
    <div className="rep-chart" role="img" aria-label="Leads assigned per day">
      <ResponsiveContainer width="100%" height={110}>
        <BarChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
          <XAxis dataKey="label" hide />
          <Tooltip {...TOOLTIP} />
          <Bar dataKey="assigned" name="Assigned" fill={BRAND.accent} radius={[4, 4, 0, 0]} {...anim(animate)} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
