import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, freezeClock, seedAgent, type TestApp } from '../../../test/helpers.js';
import type { DemoNotice, LifecycleStageView, TodayResponse } from '../../contracts.js';
import type { Db } from '../../db/core.js';

// Where the "Includes demo history" counts reach the pages (FD-78): Today's `history_notice`, for the window since the
// last closing, and the lifecycle route's `demo`, for the 7 days its figures cover. Rows are written by hand with
// `demo` set or not, so each side of each count is a literal. Tuesday 2026-11-10, 15:00 in Phoenix (UTC-7).

const NOW = '2026-11-10T22:00:00.000Z';
let t: TestApp | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
  await t?.cleanup();
  restore?.();
  t = undefined;
  restore = undefined;
});

let seq = 0;
function conversation(db: Db, at: string, demo: 0 | 1): number {
  seq += 1;
  const address = `+1602555${String(1000 + seq).padStart(4, '0')}`;
  return Number(
    db
      .prepare(`INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at, demo) VALUES ('patient', 'sms', ?, ?, ?, ?, ?)`)
      .run(address, at, at, at, demo).lastInsertRowid,
  );
}
function call(db: Db, conv: number, at: string, demo: 0 | 1): void {
  seq += 1;
  db.prepare(
    `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, outcome, message_floor, event_floor, turn_floor, started_at, created_at, updated_at, demo)
     VALUES (?, ?, 'inbound', 'ended', 'agent', 'agent', 'answered', 0, 0, 0, ?, ?, ?, ?)`,
  ).run(`call_surface_${seq}`, conv, at, at, at, demo);
}

/** An app with: today's flagged thread and call, a flagged thread on the 5th, one on the 2nd, an unflagged thread today, and an unflagged call on the 6th. */
async function setup(withDemo: boolean): Promise<{ app: TestApp; cookie: string }> {
  restore = freezeClock(NOW);
  const app = await buildTestApp();
  t = app;
  const { db } = app;
  const member = seedAgent(db, { role: 'staff' });
  if (withDemo) {
    const today = conversation(db, '2026-11-10T16:00:00.000Z', 1);
    call(db, today, '2026-11-10T17:00:00.000Z', 1);
    conversation(db, '2026-11-05T16:00:00.000Z', 1);
    conversation(db, '2026-11-02T16:00:00.000Z', 1);
  }
  const live = conversation(db, '2026-11-10T18:00:00.000Z', 0);
  call(db, live, '2026-11-06T17:00:00.000Z', 0);
  return { app, cookie: authCookie(app.app, db, { kind: 'staff', staff_id: member.id, role: 'staff' }) };
}

describe('demo history on the pages', () => {
  it('Today carries the notice for the window since closing, and null without demo rows', async () => {
    const s = await setup(true);
    const res = await s.app.app.inject({ method: 'GET', url: '/api/today', headers: { cookie: s.cookie } });
    expect(res.statusCode).toBe(200);
    const today = res.json<TodayResponse>();
    // Only today's flagged thread and call fall after the last closing: the thread on the 5th and the 2nd, and the live rows, do not count
    expect(today.history_notice).toEqual({ from: '2026-11-09', to: '2026-11-10', conversations: 1, calls: 1 } satisfies DemoNotice);
    // The demo clock's own `demo` field is untouched
    expect(Object.keys(today.demo).sort()).toEqual(['can_control', 'fictional', 'night_running', 'offset_ms']);
  });

  it('Today carries null when nothing is flagged', async () => {
    const s = await setup(false);
    const res = await s.app.app.inject({ method: 'GET', url: '/api/today', headers: { cookie: s.cookie } });
    expect(res.json<TodayResponse>().history_notice).toBeNull();
  });

  it('the lifecycle route answers { stages, demo } with the notice for its 7 days', async () => {
    const s = await setup(true);
    const res = await s.app.app.inject({ method: 'GET', url: '/api/workflows/lifecycle', headers: { cookie: s.cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ stages: LifecycleStageView[]; demo: DemoNotice | null }>();
    expect(Object.keys(body)).toEqual(['stages', 'demo']);
    // 2026-11-03 15:00 to now: the threads of the 10th and the 5th, and today's call; the 2nd is outside the 7 days
    expect(body.demo).toEqual({ from: '2026-11-03', to: '2026-11-10', conversations: 2, calls: 1 });
  });

  it('the lifecycle route answers demo null when nothing is flagged', async () => {
    const s = await setup(false);
    const res = await s.app.app.inject({ method: 'GET', url: '/api/workflows/lifecycle', headers: { cookie: s.cookie } });
    expect(res.json<{ demo: DemoNotice | null }>().demo).toBeNull();
  });
});
