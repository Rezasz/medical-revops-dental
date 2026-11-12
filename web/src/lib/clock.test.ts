import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import { noteServerTime, resetServerTime, serverNow, serverNowMs } from './clock';
import { practiceToday, shortTime } from './format';

const CLIENT = Date.parse('2026-11-10T04:41:00.000Z'); // Mon 9:41 PM in Phoenix, by this browser's clock

beforeEach(() => {
  resetServerTime();
  vi.useFakeTimers();
  vi.setSystemTime(CLIENT);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetServerTime();
});

describe('the server clock', () => {
  it('countdowns read from the server clock: the offset from x-server-time is kept, a bad header is ignored', () => {
    // Before any response the browser's own clock stands.
    expect(serverNowMs(CLIENT)).toBe(CLIENT);
    // The server is a day and an hour ahead (a demo jump): "now" follows it, and keeps ticking with the browser.
    noteServerTime(new Date(CLIENT + 25 * 3_600_000).toISOString(), CLIENT);
    expect(serverNowMs(CLIENT)).toBe(CLIENT + 25 * 3_600_000);
    expect(serverNowMs(CLIENT + 60_000)).toBe(CLIENT + 25 * 3_600_000 + 60_000);
    // Nothing usable: the last offset stays.
    for (const bad of [null, '', 'soon', '2026-13-45T99:00:00Z']) {
      noteServerTime(bad, CLIENT);
      expect(serverNowMs(CLIENT), String(bad)).toBe(CLIENT + 25 * 3_600_000);
    }
    // A later jump back to real time replaces it.
    noteServerTime(new Date(CLIENT).toISOString(), CLIENT);
    expect(serverNowMs(CLIENT)).toBe(CLIENT);
  });

  it('every api answer teaches the clock, a refusal too; practiceToday and the default now follow it', async () => {
    const answer = (status: number, body: string, time: string | null): void => {
      vi.stubGlobal('fetch', async () => new Response(body, { status, headers: time ? { 'x-server-time': time } : {} }));
    };
    // Tuesday 07:00 Phoenix, a day on from the browser's Monday evening.
    const tue = '2026-11-10T14:00:00.000Z';
    answer(200, '{"ok":true}', tue);
    await api('GET /api/demo/time');
    expect(serverNowMs()).toBe(Date.parse(tue));
    expect(practiceToday()).toBe('2026-11-10');
    expect(practiceToday(new Date(CLIENT))).toBe('2026-11-09'); // an explicit now is still taken as given

    const thu = '2026-11-12T14:00:00.000Z';
    answer(409, '{"error":"too_far"}', thu);
    await expect(api('GET /api/demo/time')).rejects.toBeInstanceOf(ApiError);
    expect(serverNowMs()).toBe(Date.parse(thu));
    expect(practiceToday()).toBe('2026-11-12');

    // An answer without the header changes nothing.
    answer(200, '{"ok":true}', null);
    await api('GET /api/demo/time');
    expect(practiceToday()).toBe('2026-11-12');
  });
});

describe('relative times', () => {
  it("shortTime and serverNow follow the server's time", () => {
    // The browser says Mon Nov 9, 21:41 in Phoenix; the server was jumped two days ahead to Wed Nov 11, 21:41.
    noteServerTime(new Date(CLIENT + 2 * 86_400_000).toISOString(), CLIENT);
    expect(serverNow().getTime()).toBe(CLIENT + 2 * 86_400_000);
    expect(serverNow(CLIENT + 60_000).getTime()).toBe(CLIENT + 2 * 86_400_000 + 60_000);
    // A time from the server's today is a bare clock, not the weekday the browser's earlier "now" would give it.
    expect(shortTime('2026-11-12T03:00:00.000Z')).toBe('20:00');
    // Seven and a half days back by the server's clock is a date; the browser's clock would still call it this week.
    expect(shortTime('2026-11-04T17:00:00.000Z')).toBe('4 Nov');
    // An explicit now is still taken as given.
    expect(shortTime('2026-11-12T03:00:00.000Z', new Date(CLIENT))).toBe('Wed 20:00');
  });
});
