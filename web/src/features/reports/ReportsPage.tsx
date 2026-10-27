import { SOURCES, type AgentReportRow, type Category, type LeadSource, type ReportOverview, type ReportQuery } from '@contracts';
import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { api } from '../../lib/api';
import { SOURCE_LABELS, dubaiToday, duration, percent } from '../../lib/format';
import { typeLabel, useLeadTypes } from '../../lib/leadTypes';
import { Card, Empty, Field, Notice, Segmented, Select, Spinner } from '../../ui';
import { AgentCard } from './AgentCard';
import { FunnelChart, LeaderboardChart, LeadsAreaChart, SourceDonut } from './charts';
import { customRangeError, deltaView, presetRange, type RangePreset } from './model';
import { useLoadAnimation } from './motion';
import './reports.css';
import { useReport } from './useReport';

const PRESETS: { value: RangePreset; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'custom', label: 'Custom' },
];

type Any = '';

function Tile({ label, value, delta, goodWhen, to, warn }: {
  label: string;
  value: string;
  delta?: { value: number | null; previous: number | null };
  goodWhen?: 'up' | 'down';
  to?: string;
  warn?: boolean;
}) {
  const d = delta ? deltaView(delta.value, delta.previous, goodWhen) : null;
  const body = (
    <>
      <span className="rep-stat__label">{label}</span>
      <span className={`big-number rep-tile__value ${warn ? 'rep-stat__value--orange' : ''}`}>{value}</span>
      {d && (
        <span className={`rep-delta rep-delta--${d.tone}`} title="Change against the previous period of the same length">
          {d.arrow} {d.text}
        </span>
      )}
    </>
  );
  return to ? (
    <Link to={to} className="rep-tile rep-tile--link">
      {body}
    </Link>
  ) : (
    <div className="rep-tile">{body}</div>
  );
}

function AgentRow({ row, query, animate }: { row: AgentReportRow; query: ReportQuery; animate: boolean }) {
  const [open, setOpen] = useState(false);
  const card = useReport(
    () => api('GET /api/reports/agents/:id', { params: { id: String(row.agent_id) }, query }),
    `${row.agent_id}|${JSON.stringify(query)}`,
    open,
  );
  return (
    <li className="rep-row">
      <button type="button" className="rep-row__main" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="rep-row__name">{row.name}</span>
        <span className="muted small">
          {row.assigned} assigned · {percent(row.close_rate)} close · {duration(row.median_handover_to_contacted_s)} to call
        </span>
        {row.oldest_uncontacted_age_s !== null && <span className="rep-row__waiting">Waiting {duration(row.oldest_uncontacted_age_s)}</span>}
      </button>
      {open && (
        <div className="rep-row__detail">
          {card.error && <Notice tone="error">{card.error}</Notice>}
          {card.data ? <AgentCard data={card.data} animate={animate} /> : !card.error && <Spinner />}
        </div>
      )}
    </li>
  );
}

export function ReportsPage() {
  const [preset, setPreset] = useState<RangePreset>('7d');
  // Demo data counts in every figure while it exists (LD-28); say so, so nobody mistakes it for real numbers.
  const [demoLeads, setDemoLeads] = useState(0);
  useEffect(() => {
    api('GET /api/demo-leads').then((r) => setDemoLeads(r.count), () => setDemoLeads(0));
  }, []);
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [category, setCategory] = useState<Category | Any>('');
  const [source, setSource] = useState<LeadSource | Any>('');
  const types = useLeadTypes();

  const range = preset === 'custom' ? custom : presetRange(preset, dubaiToday());
  const rangeError = preset === 'custom' ? customRangeError(custom.from, custom.to) : null;
  const query: ReportQuery = {
    from: range.from,
    to: range.to,
    ...(category ? { category } : {}),
    ...(source ? { source } : {}),
  };
  const key = JSON.stringify(query);

  const report = useReport(
    async (): Promise<{ overview: ReportOverview; agents: AgentReportRow[] }> => {
      const [overview, agents] = await Promise.all([
        api('GET /api/reports/overview', { query }),
        api('GET /api/reports/agents', { query }),
      ]);
      return { overview, agents };
    },
    key,
    rangeError === null,
  );
  const animate = useLoadAnimation(report.data !== null);
  const o = report.data?.overview;

  return (
    <>
      <Segmented label="Date range" value={preset} onChange={setPreset} options={PRESETS} />
      {preset === 'custom' && (
        <div className="rep-custom">
          <Field label="From" type="date" value={custom.from} onChange={(from) => setCustom({ ...custom, from })} />
          <Field label="To" type="date" value={custom.to} onChange={(to) => setCustom({ ...custom, to })} />
        </div>
      )}
      <div className="rep-filters">
        <Select<Category | Any>
          label="Category"
          value={category}
          onChange={setCategory}
          options={[{ value: '', label: 'All categories' }, ...types.map((t) => ({ value: t.category, label: t.active ? t.label : `${t.label} (retired)` }))]}
        />
        <Select<LeadSource | Any>
          label="Source"
          value={source}
          onChange={setSource}
          options={[{ value: '', label: 'All sources' }, ...SOURCES.map((s) => ({ value: s, label: SOURCE_LABELS[s] }))]}
        />
      </div>

      {demoLeads > 0 && (
        <Notice>
          These figures include {demoLeads} demo leads and the demo agents. Remove them in{' '}
          <Link to="/settings">Settings → Demo leads</Link> to see real figures only.
        </Notice>
      )}
      {rangeError && preset === 'custom' && custom.from && custom.to && <Notice tone="warn">{rangeError}</Notice>}
      {report.error && <Notice tone="error">{report.error}</Notice>}
      {!o && !report.error && rangeError === null && <Spinner />}
      {!o && rangeError !== null && <Empty>Pick a date range to see the report.</Empty>}

      {o && report.data && (
        <div className={`rep-body ${report.loading ? 'rep-body--loading' : ''}`}>
          <section className="rep-tiles" aria-label="Key figures">
            <Tile label="Leads" value={String(o.leads.value ?? 0)} delta={o.leads} />
            <Tile label="Qualified" value={String(o.qualified.value ?? 0)} delta={o.qualified} />
            <Tile label="Qualification rate" value={percent(o.qualification_rate.value)} delta={o.qualification_rate} />
            <Tile label="AI first reply" value={duration(o.median_first_reply_s.value)} delta={o.median_first_reply_s} goodWhen="down" />
            <Tile label="First message to qualified" value={duration(o.median_to_qualified_s.value)} delta={o.median_to_qualified_s} goodWhen="down" />
            <Tile label="Needs agent now" value={String(o.needs_agent_now)} to="/leads?needs_agent=1" warn={o.needs_agent_now > 0} />
          </section>
          <p className="muted small rep-note">
            Medians. Change is against {o.range.prev_from} to {o.range.prev_to}.
          </p>

          <Card title="Leads per day">
            <LeadsAreaChart data={o.per_day} animate={animate} />
          </Card>

          <Card title="By source">
            {o.leads.value ? <SourceDonut data={o.by_source} animate={animate} /> : <Empty>No leads in this range.</Empty>}
          </Card>

          <Card title="Funnel">
            <FunnelChart data={o.funnel} animate={animate} />
          </Card>

          <Card title="By category">
            <ul className="rep-legend">
              {o.by_category
                .filter((c) => c.count > 0)
                .map((c) => (
                  <li key={c.category}>
                    {c.category === 'unknown' ? 'Not yet known' : typeLabel(types, c.category)}
                    <b>{c.count}</b>
                  </li>
                ))}
            </ul>
          </Card>

          <Card title="By agent">
            {report.data.agents.length === 0 ? (
              <Empty>No agents yet.</Empty>
            ) : (
              <>
                <LeaderboardChart rows={report.data.agents} animate={animate} />
                <ul className="rep-rows">
                  {report.data.agents.map((a) => (
                    <AgentRow key={a.agent_id} row={a} query={query} animate={false} />
                  ))}
                </ul>
              </>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
