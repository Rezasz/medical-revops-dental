import { CATEGORIES, CATEGORY_LABELS, LEAD_STATUSES, SOURCES } from '@contracts';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { navigate, useSearch } from '../../app/router';
import { api } from '../../lib/api';
import { SOURCE_LABELS, STATUS_LABELS, shortTime } from '../../lib/format';
import { Avatar, CategoryTag, Card, Empty, Notice, Select, Spinner, StatusTag, Tag } from '../../ui';
import { filtersToQuery, filtersToSearch, leadPills, queryFromSearch, type LeadFilters } from './filters';
import './leads.css';
import { usePolling } from './usePolling';

const ANY = '';

export function LeadsPage() {
  const search = useSearch();
  const filters = queryFromSearch(search);
  // The box keeps its own text so typing is instant; the URL (and the request) follow after a pause.
  const [text, setText] = useState(filters.q);

  const setFilters = (next: LeadFilters) => navigate(`/leads${filtersToSearch(next)}`, { replace: true });

  useEffect(() => {
    if (text === filters.q) return;
    const t = setTimeout(() => setFilters({ ...filters, q: text }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const key = filtersToSearch(filters);
  const { data: leads, error } = usePolling(() => api('GET /api/leads', { query: filtersToQuery(filters) }), [key]);

  return (
    <div className="stack">
      <div className="leads-search">
        <Search size={16} aria-hidden />
        <input
          className="input"
          type="search"
          placeholder="Search name or phone"
          aria-label="Search name or phone"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>

      <div className="leads-filters">
        <Select
          label="Category"
          value={filters.category}
          onChange={(v) => setFilters({ ...filters, category: v })}
          options={[{ value: ANY, label: 'All' }, ...CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c] }))]}
        />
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

      <div className="tags">
        <button type="button" className="chip" aria-pressed={filters.needsAgent} onClick={() => setFilters({ ...filters, needsAgent: !filters.needsAgent })}>
          Needs agent
        </button>
        <button type="button" className="chip" aria-pressed={filters.attention} onClick={() => setFilters({ ...filters, attention: !filters.attention })}>
          Needs you
        </button>
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {!leads && !error && <Spinner />}
      {leads && leads.length === 0 && <Empty>No leads match.</Empty>}
      {leads?.map((lead) => {
        const pills = leadPills(lead);
        return (
          <Card key={lead.id} className="lead-card" onClick={() => navigate(`/leads/${lead.id}`)}>
            <div className="row lead-card__head">
              <Avatar name={lead.name ?? lead.phone} />
              <div className="lead-card__who">
                <strong dir="auto">{lead.name ?? lead.phone}</strong>
                <span className="muted small">
                  {SOURCE_LABELS[lead.source]}
                  {lead.agent_name ? ` · ${lead.agent_name}` : ''}
                </span>
              </div>
              <span className="muted small">{shortTime(lead.last_message_at ?? lead.created_at)}</span>
            </div>
            {lead.last_message_text && (
              <p className="lead-card__preview muted" dir="auto">
                {lead.last_message_text}
              </p>
            )}
            <div className="tags">
              <CategoryTag category={lead.category} />
              <StatusTag status={lead.status} />
              {pills.map((p) => (
                <Tag key={p.label} tone={p.tone} title={p.title}>
                  {p.label}
                </Tag>
              ))}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
