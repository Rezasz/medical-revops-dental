import { describe, expect, it } from 'vitest';
import { buildUrl } from './api';
import { duration, initials, shortTime } from './format';

describe('buildUrl', () => {
  it('fills params and encodes them', () => {
    expect(buildUrl('GET /api/leads/:id', { params: { id: '12' } })).toBe('/api/leads/12');
    expect(buildUrl('PUT /api/playbooks/:category', { params: { category: 'offplan' } })).toBe('/api/playbooks/offplan');
  });
  it('appends only defined query values', () => {
    expect(buildUrl('GET /api/leads', { query: { status: 'new', q: '', category: undefined } })).toBe('/api/leads?status=new');
    expect(buildUrl('GET /api/leads', { query: { q: '+971 50' } })).toBe('/api/leads?q=%2B971+50');
  });
  it('throws on a missing param', () => {
    expect(() => buildUrl('GET /api/leads/:id', {})).toThrow(/missing param id/);
  });
});

describe('format', () => {
  it('initials', () => {
    expect(initials('Sara Al Mansoori')).toBe('SM');
    expect(initials('omar')).toBe('O');
    expect(initials(null)).toBe('?');
  });
  it('duration', () => {
    expect(duration(45)).toBe('45s');
    expect(duration(95)).toBe('1m 35s');
    expect(duration(7200)).toBe('2h');
    expect(duration(90000)).toBe('1d 1h');
    expect(duration(null)).toBe('–');
  });
  it('shortTime uses Phoenix time', () => {
    const now = new Date('2026-10-24T10:00:00.000Z');
    expect(shortTime('2026-10-24T09:05:00.000Z', now)).toBe('02:05');
    expect(shortTime('2026-10-01T09:05:00.000Z', now)).toBe('1 Oct');
  });
});
