import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, tmpDb, type TestApp, type TmpDb } from '../../test/helpers.js';
import { SESSION_COOKIE } from '../contracts.js';
import { createTeam, setTeamMembers } from '../conversations/teams.js';
import { realNowMs, setDemoOffsetMs } from '../lib/clock.js';
import { presenceRows, presenceSnapshot, resetPresence, touchPresence } from './presence.js';

// Real time, in milliseconds: the numbers below are written out, never read from the module.
const T0 = Date.parse('2026-11-10T17:00:00.000Z');
const MIN = 60_000;

describe('presence', () => {
  let tmp: TmpDb;
  let app: TestApp | undefined;
  beforeEach(() => {
    resetPresence();
    tmp = tmpDb();
  });
  afterEach(async () => {
    setDemoOffsetMs(0);
    await app?.cleanup();
    app = undefined;
    tmp.cleanup();
    resetPresence();
  });

  it('online under 2 minutes, away under 15, otherwise offline; never the owner; touches throttled to one per 15 s', async () => {
    const quill = seedAgent(tmp.db, { first_name: 'Quill', last_name: 'Invented', title: 'Hygienist' });
    const wren = seedAgent(tmp.db, { first_name: 'Wren', last_name: 'Invented', role: 'admin' });
    const gone = seedAgent(tmp.db, { first_name: 'Dale', last_name: 'Invented', active: false });
    const never = seedAgent(tmp.db, { first_name: 'Ash', last_name: 'Invented' });
    const billing = createTeam(tmp.db, { key: 'billing', name: 'Billing' });
    const front = createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
    setTeamMembers(tmp.db, billing.id, [{ staff_id: quill.id }]);
    setTeamMembers(tmp.db, front.id, [{ staff_id: quill.id }]);

    touchPresence(quill.id, T0);
    touchPresence(wren.id, T0 + 10 * MIN);
    touchPresence(gone.id, T0);
    touchPresence(987_654, T0); // no such member: the owner has no staff row, so an id like this is nobody
    const state = (nowMs: number) => Object.fromEntries(presenceRows(tmp.db, nowMs).map((r) => [r.name, r.state]));

    // the line is strict: 2 minutes is away, 15 is offline
    expect(state(T0 + 2 * MIN - 1)['Quill Invented']).toBe('online');
    expect(state(T0 + 2 * MIN)['Quill Invented']).toBe('away');
    expect(state(T0 + 15 * MIN - 1)['Quill Invented']).toBe('away');
    expect(state(T0 + 15 * MIN)['Quill Invented']).toBe('offline');

    // every active member is listed, the most present first; the inactive member and the unknown id are not
    const rows = presenceRows(tmp.db, T0 + 11 * MIN);
    expect(rows.map((r) => [r.name, r.state])).toEqual([
      ['Wren Invented', 'online'],
      ['Quill Invented', 'away'],
      ['Ash Invented', 'offline'],
    ]);
    expect(rows[1]).toEqual({
      staff_id: quill.id,
      name: 'Quill Invented',
      title: 'Hygienist',
      teams: ['Billing', 'Front office'],
      state: 'away',
      last_seen_at: new Date(T0).toISOString(),
    });
    expect(rows[2]).toMatchObject({ staff_id: never.id, title: null, teams: [], last_seen_at: null });

    // at most one update per member per 15 seconds
    resetPresence();
    touchPresence(quill.id, T0);
    touchPresence(quill.id, T0 + 14_999);
    expect(presenceRows(tmp.db, T0 + 15_000).find((r) => r.staff_id === quill.id)?.last_seen_at).toBe(new Date(T0).toISOString());
    touchPresence(quill.id, T0 + 15_000);
    expect(presenceRows(tmp.db, T0 + 15_000).find((r) => r.staff_id === quill.id)?.last_seen_at).toBe(new Date(T0 + 15_000).toISOString());
    // another member is not held by this one's window
    touchPresence(wren.id, T0 + 15_001);
    expect(presenceSnapshot()).toEqual([
      [quill.id, T0 + 15_000],
      [wren.id, T0 + 15_001],
    ]);

    // through the app: a staff member's request counts, in real time; the owner's, a signed-out one and a bad cookie do not
    resetPresence();
    app = await buildTestApp();
    const member = seedAgent(app.db, { first_name: 'Sol', last_name: 'Invented' });
    const owner = authCookie(app.app, app.db, { kind: 'owner' });
    const staff = authCookie(app.app, app.db, { kind: 'staff', staff_id: member.id, role: 'staff' });
    const get = (cookie?: string) => app!.app.inject({ method: 'GET', url: '/api/auth/me', ...(cookie ? { headers: { cookie } } : {}) });

    expect((await get(owner)).statusCode).toBe(200);
    expect((await get()).statusCode).toBe(401);
    expect((await get(`${SESSION_COOKIE}=forged`)).statusCode).toBe(401);
    expect(presenceSnapshot()).toEqual([]);
    expect(presenceRows(app.db, realNowMs()).map((r) => r.state)).toEqual(['offline']);

    const before = realNowMs();
    expect((await get(staff)).statusCode).toBe(200);
    const seen = presenceSnapshot();
    expect(seen.map(([id]) => id)).toEqual([member.id]);
    expect(seen[0]![1]).toBeGreaterThanOrEqual(before);
    expect(seen[0]![1]).toBeLessThanOrEqual(realNowMs());
    expect(presenceRows(app.db, realNowMs()).map((r) => [r.name, r.state])).toEqual([['Sol Invented', 'online']]);
    // the owner again: still only the member
    await get(owner);
    expect(presenceSnapshot().map(([id]) => id)).toEqual([member.id]);

    // real time, never the demo clock: a jump of demo time moves the practice's hours, not who is online
    resetPresence();
    setDemoOffsetMs(3 * 3_600_000);
    const realBefore = realNowMs();
    await get(staff);
    const stamp = presenceSnapshot()[0]![1];
    expect(stamp).toBeGreaterThanOrEqual(realBefore);
    expect(stamp).toBeLessThanOrEqual(realNowMs());
  });
});
