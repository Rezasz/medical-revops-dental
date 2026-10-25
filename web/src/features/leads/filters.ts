import { LEAD_STATUSES, SOURCES, type LeadListItem, type LeadListQuery } from '@contracts';
import type { Tone } from '../../lib/format';

export interface LeadFilters {
  category: string;
  status: string;
  source: string;
  needsAgent: boolean;
  attention: boolean;
  q: string;
}

export const EMPTY_FILTERS: LeadFilters = { category: '', status: '', source: '', needsAgent: false, attention: false, q: '' };

/** Drops empty values; the result goes straight into api('GET /api/leads', { query }). */
export function filtersToQuery(f: LeadFilters): LeadListQuery {
  const query: LeadListQuery = {};
  if (f.category) query.category = f.category as LeadListQuery['category'];
  if (f.status) query.status = f.status as LeadListQuery['status'];
  if (f.source) query.source = f.source as LeadListQuery['source'];
  if (f.needsAgent) query.needs_agent = '1';
  if (f.attention) query.attention = '1';
  const q = f.q.trim();
  if (q) query.q = q;
  return query;
}

/**
 * Reads filters back from the URL; unknown enum values are ignored so a stale link cannot break the list.
 * `categories`: the lead type keys known so far (LD-22: the admin adds types).
 */
export function queryFromSearch(search: URLSearchParams, categories: readonly string[]): LeadFilters {
  const pick = (key: string, allowed: readonly string[]) => {
    const v = search.get(key) ?? '';
    return allowed.includes(v) ? v : '';
  };
  return {
    category: pick('category', categories),
    status: pick('status', LEAD_STATUSES),
    source: pick('source', SOURCES),
    needsAgent: search.get('needs_agent') === '1',
    attention: search.get('attention') === '1',
    q: search.get('q') ?? '',
  };
}

/** Query string for the URL ("" when no filter is set). */
export function filtersToSearch(f: LeadFilters): string {
  const params = new URLSearchParams(Object.entries(filtersToQuery(f)) as [string, string][]);
  const s = params.toString();
  return s ? `?${s}` : '';
}

export interface Pill {
  label: string;
  tone: Tone;
  title?: string;
}

type PillLead = Pick<LeadListItem, 'status' | 'ai_paused' | 'attention_reason' | 'bitrix_sync_error'>;

/** Extra pills next to the status tag, in display order. */
export function leadPills(lead: PillLead): Pill[] {
  const pills: Pill[] = [];
  if (lead.status === 'needs_agent') pills.push({ label: 'Needs agent', tone: 'orange' });
  if (lead.ai_paused) pills.push({ label: 'AI paused', tone: 'muted' });
  if (lead.attention_reason) pills.push({ label: 'Needs you', tone: 'red', title: lead.attention_reason });
  if (lead.bitrix_sync_error) pills.push({ label: 'Bitrix sync failed', tone: 'red', title: lead.bitrix_sync_error });
  return pills;
}
