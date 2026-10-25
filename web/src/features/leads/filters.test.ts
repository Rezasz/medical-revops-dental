import { describe, expect, it } from 'vitest';
import { EMPTY_FILTERS, filtersToQuery, filtersToSearch, leadPills, queryFromSearch } from './filters';

describe('filtersToQuery', () => {
  it('drops empties', () => {
    expect(filtersToQuery(EMPTY_FILTERS)).toEqual({});
    expect(filtersToQuery({ ...EMPTY_FILTERS, q: '   ' })).toEqual({});
  });
  it('maps every filter', () => {
    expect(
      filtersToQuery({ category: 'rental', status: 'new', source: 'bayut', needsAgent: true, attention: true, q: ' ali ' }),
    ).toEqual({ category: 'rental', status: 'new', source: 'bayut', needs_agent: '1', attention: '1', q: 'ali' });
  });
});

describe('queryFromSearch', () => {
  it('keeps a lead type the admin added once it is known', () => {
    const search = new URLSearchParams('category=commercial');
    expect(queryFromSearch(search, ['offplan']).category).toBe('');
    expect(queryFromSearch(search, ['offplan', 'commercial']).category).toBe('commercial');
  });


  it('round-trips through the URL', () => {
    const f = { category: 'offplan', status: 'qualified', source: 'whatsapp', needsAgent: true, attention: false, q: 'dubai' };
    expect(queryFromSearch(new URLSearchParams(filtersToSearch(f)), ['offplan', 'rental'])).toEqual(f);
  });
  it('ignores unknown enum values', () => {
    expect(queryFromSearch(new URLSearchParams('category=villa&status=zzz&source=x&needs_agent=0'), ['offplan', 'rental'])).toEqual(EMPTY_FILTERS);
  });
  it('gives an empty string when nothing is set', () => {
    expect(filtersToSearch(EMPTY_FILTERS)).toBe('');
  });
});

describe('leadPills', () => {
  const base = { status: 'chatting' as const, ai_paused: false, attention_reason: null, bitrix_sync_error: null };
  it('has none for a quiet lead', () => expect(leadPills(base)).toEqual([]));
  it('derives all pills in order, with titles', () => {
    const pills = leadPills({ status: 'needs_agent', ai_paused: true, attention_reason: 'angry: wants a call', bitrix_sync_error: 'HTTP 500' });
    expect(pills.map((p) => p.label)).toEqual(['Needs agent', 'AI paused', 'Needs you', 'Bitrix sync failed']);
    expect(pills[2]?.title).toBe('angry: wants a call');
    expect(pills[3]?.title).toBe('HTTP 500');
  });
});
