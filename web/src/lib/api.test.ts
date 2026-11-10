import { describe, expect, it } from 'vitest';
import { buildUrl } from './api';
import { duration, initials, shortTime } from './format';

describe('buildUrl', () => {
  it('fills params and encodes them', () => {
    expect(buildUrl('GET /api/patients/:id', { params: { id: '12' } })).toBe('/api/patients/12');
    expect(buildUrl('GET /api/patients/:id/visits', { params: { id: 'p 1/2' } })).toBe('/api/patients/p%201%2F2/visits');
  });
  it('appends only defined query values', () => {
    expect(buildUrl('GET /api/patients', { query: { filter: 'all', q: '', cursor: undefined } })).toBe('/api/patients?filter=all');
    expect(buildUrl('GET /api/patients', { query: { q: '+1 602' } })).toBe('/api/patients?q=%2B1+602');
  });
  it('throws on a missing param', () => {
    expect(() => buildUrl('GET /api/patients/:id', {})).toThrow(/missing param id/);
  });
});

describe('format', () => {
  it('initials', () => {
    expect(initials('Quill Brio Ferro')).toBe('QF');
    expect(initials('tamsin')).toBe('T');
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
