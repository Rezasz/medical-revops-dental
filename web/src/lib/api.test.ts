import { API_ROUTES, type ApiRoute } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, buildUrl, onMaintenance, onUnauthorized } from './api';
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
  it('fills a camelCase param', () => {
    const params = { id: '7', messageId: '42' };
    expect(buildUrl('POST /api/inbox/:id/drafts/:messageId/approve', { params })).toBe('/api/inbox/7/drafts/42/approve');
    expect(buildUrl('POST /api/inbox/:id/drafts/:messageId/discard', { params })).toBe('/api/inbox/7/drafts/42/discard');
    expect(() => buildUrl('POST /api/inbox/:id/drafts/:messageId/discard', { params: { id: '7' } })).toThrow(/missing param messageId/);
  });
  it('every API route fills each param of its path', () => {
    // The expected URL comes from splitting the path on '/', never from buildUrl's own pattern.
    const wrong: string[] = [];
    let mostParams = 0;
    for (const route of API_ROUTES as readonly ApiRoute[]) {
      const segments = route.slice(route.indexOf(' ') + 1).split('/');
      const names = segments.filter((s) => s.startsWith(':')).map((s) => s.slice(1));
      mostParams = Math.max(mostParams, names.length);
      const params = Object.fromEntries(names.map((n, i) => [n, `v${i}`]));
      const expected = segments.map((s) => (s.startsWith(':') ? params[s.slice(1)] : s)).join('/');
      try {
        if (buildUrl(route, { params }) !== expected) wrong.push(route);
      } catch {
        wrong.push(route);
      }
    }
    expect(wrong).toEqual([]);
    expect(mostParams).toBeGreaterThanOrEqual(2);
  });
});

describe('ApiError carries the parsed body', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, text: string): void => {
    vi.stubGlobal('fetch', async () => new Response(text, { status }));
  };
  const caught = async (): Promise<ApiError> => {
    try {
      await api('POST /api/workflows/:key/status', { params: { key: 'recall' }, body: { status: 'on', preview_token: 't' } });
    } catch (err) {
      if (err instanceof ApiError) return err;
    }
    throw new Error('expected an ApiError');
  };

  it('a refusal keeps its JSON body beside the status and the code', async () => {
    answer(409, JSON.stringify({ error: 'field_unavailable', fields: ['pay_link'] }));
    const err = await caught();
    expect([err.status, err.code, err.message]).toEqual([409, 'field_unavailable', 'field_unavailable']);
    expect(err.body).toEqual({ error: 'field_unavailable', fields: ['pay_link'] });
  });

  it('an answer with no body leaves the body null', async () => {
    answer(500, '');
    const err = await caught();
    expect([err.status, err.code, err.body]).toEqual([500, 'error', null]);
  });

  it('the constructor keeps its arguments in order: status, code, message, then the body', () => {
    const err = new ApiError(422, 'invalid_settings', 'a message', { issues: [] });
    expect([err.status, err.code, err.message, err.body]).toEqual([422, 'invalid_settings', 'a message', { issues: [] }]);
    expect(new ApiError(404, 'not_found').body).toBeNull();
  });
});

describe('the two listeners a refusal can fire', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: string): void => {
    vi.stubGlobal('fetch', async () => new Response(body, { status }));
  };

  it('a 503 resetting fires onMaintenance, once per answer; a 503 of any other kind, or a 401, does not', async () => {
    let maintenance = 0;
    let unauthorized = 0;
    const offM = onMaintenance(() => (maintenance += 1));
    const offU = onUnauthorized(() => (unauthorized += 1));
    answer(503, JSON.stringify({ error: 'resetting' }));
    await expect(api('GET /api/badge')).rejects.toMatchObject({ status: 503, code: 'resetting' });
    expect([maintenance, unauthorized]).toEqual([1, 0]);
    // Another 503 says nothing about a reset
    answer(503, JSON.stringify({ error: 'unavailable' }));
    await expect(api('GET /api/badge')).rejects.toMatchObject({ status: 503 });
    answer(401, JSON.stringify({ error: 'unauthorized' }));
    await expect(api('GET /api/badge')).rejects.toMatchObject({ status: 401 });
    expect([maintenance, unauthorized]).toEqual([1, 1]);
    // Unsubscribed, it is not called again
    offM();
    offU();
    answer(503, JSON.stringify({ error: 'resetting' }));
    await expect(api('GET /api/badge')).rejects.toMatchObject({ status: 503 });
    expect(maintenance).toBe(1);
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
