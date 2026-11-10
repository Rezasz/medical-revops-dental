import { LEAD_STATUSES, SOURCES } from '@contracts';
import { Bell, CircleAlert, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TopbarExtra } from '../../app/Shell';
import { navigate, useSearch } from '../../app/router';
import { api } from '../../lib/api';
import { SOURCE_LABELS, STATUS_LABELS, practiceToday } from '../../lib/format';
import { choosable, useLeadTypes } from '../../lib/leadTypes';
import { Chip, Empty, Notice, Select, Spinner, StatTile, typeIcon } from '../../ui';
import { filtersToQuery, filtersToSearch, queryFromSearch, type LeadFilters } from './filters';
import { LeadCard } from './LeadCard';
import './leads.css';
import { usePolling } from './usePolling';

const ANY = '';

/** `selectedId`: the lead open beside the list on the desktop split view; filter changes keep it open. */
export function LeadsPage({ selectedId }: { selectedId?: number } = {}) {
  const search = useSearch();
  const types = useLeadTypes();
  const filters = queryFromSearch(search, types.map((t) => t.category));
  // The box keeps its own text so typing is instant; the URL (and the request) follow after a pause.
  const [text, setText] = useState(filters.q);

  const base = selectedId ? `/leads/${selectedId}` : '/leads';
  const setFilters = (next: LeadFilters) => navigate(`${base}${filtersToSearch(next)}`, { replace: true });

  useEffect(() => {
    if (text === filters.q) return;
    const t = setTimeout(() => setFilters({ ...filters, q: text }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const key = filtersToSearch(filters);
  const { data: leads, error } = usePolling(() => api('GET /api/leads', { query: filtersToQuery(filters) }), [key]);

  const today = practiceToday();
  const newToday = leads?.filter((l) => practiceToday(new Date(l.created_at)) === today).length;
  const qualified = leads?.filter((l) => l.status === 'qualified').length;
  const needYou = leads?.filter((l) => l.attention_reason !== null).length;

  return (
    <div className="stack">
      <TopbarExtra>
        <div className="topbar-search">
          <Search size={16} aria-hidden />
          <input
            type="search"
            placeholder="Search name or phone"
            aria-label="Search name or phone"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
      </TopbarExtra>

      {/* Counted from the list on screen, so they follow the filters. */}
      <div className="stat-tiles">
        <StatTile value={newToday ?? '–'} label="New today" />
        <StatTile value={qualified ?? '–'} label="Qualified" tone="gold" />
        <StatTile value={needYou ?? '–'} label="Need you" tone="orange" />
      </div>

      <div className="chips-row" role="group" aria-label="Filters">
        <Chip selected={filters.category === ''} onClick={() => setFilters({ ...filters, category: '' })}>
          All
        </Chip>
        {choosable(types, [filters.category]).map(({ category: c, label }) => (
          <Chip
            key={c}
            icon={typeIcon(c)}
            selected={filters.category === c}
            onClick={() => setFilters({ ...filters, category: filters.category === c ? '' : c })}
          >
            {label}
          </Chip>
        ))}
        <Chip icon={CircleAlert} selected={filters.needsAgent} onClick={() => setFilters({ ...filters, needsAgent: !filters.needsAgent })}>
          Needs agent
        </Chip>
        <Chip icon={Bell} selected={filters.attention} onClick={() => setFilters({ ...filters, attention: !filters.attention })}>
          Needs you
        </Chip>
      </div>

      <div className="leads-filters">
        <Select
          label="Status"
          value={filters.status}
          onChange={(v) => setFilters({ ...filters, status: v })}
          options={[{ value: ANY, label: 'All' }, ...LEAD_STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] }))]}
        />
        <Select
          label="Source"
          value={filters.source}
          onChange={(v) => setFilters({ ...filters, source: v })}
          options={[{ value: ANY, label: 'All' }, ...SOURCES.map((s) => ({ value: s, label: SOURCE_LABELS[s] }))]}
        />
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {!leads && !error && <Spinner />}
      {leads && leads.length === 0 && <Empty>No leads match.</Empty>}
      {leads?.map((lead) => (
        <LeadCard key={lead.id} lead={lead} to={`/leads/${lead.id}${key}`} selected={lead.id === selectedId} />
      ))}
    </div>
  );
}
