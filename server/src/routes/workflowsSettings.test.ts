import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { ELIGIBILITY_SEED } from '../exceptions/seed.js';
import { UNSIGNED_NOTES_SEED } from '../exceptions/unsignedNotes.js';
import { setClockForTests } from '../lib/clock.js';
import { seedWorkflows } from '../workflows/store.js';

// FD-51: a PUT to a pattern 3 or 4 workflow is checked by the workflow's key, and its team must exist.
let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  setClockForTests(null);
});

async function rig(): Promise<{ t: TestApp; put(key: string, settings: unknown): Promise<{ status: number; body: Record<string, unknown> }>; stored(key: string): unknown }> {
  setClockForTests(() => Date.parse('2026-11-10T13:59:00.000Z'));
  t = await buildTestApp();
  const app = t;
  createTeam(app.db, { key: 'clinical', name: 'Clinical' });
  createTeam(app.db, { key: 'billing', name: 'Billing' });
  expect(seedWorkflows(app.db, 'atlantic', [UNSIGNED_NOTES_SEED, ELIGIBILITY_SEED]).written).toEqual(['unsigned_notes', 'eligibility']);
  const admin = seedAgent(app.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const cookie = authCookie(app.app, app.db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
  return {
    t: app,
    async put(key, settings) {
      const res = await app.app.inject({ method: 'PUT', url: `/api/workflows/${key}`, headers: { cookie }, payload: { settings }, remoteAddress: '10.45.0.1' });
      return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
    },
    stored: (key) => app.db.prepare('SELECT v.settings FROM workflows w JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.version WHERE w.key = ?').pluck().get(key),
  };
}

describe('saving a pattern 3 workflow\'s settings', () => {
  it('an unknown team_key is 400 invalid_settings on team_key, and nothing is written', async () => {
    const r = await rig();
    const before = r.stored('unsigned_notes');
    const res = await r.put('unsigned_notes', { team_key: 'no_such_team', at: '05:00' });
    expect([res.status, res.body]).toEqual([400, { error: 'invalid_settings', issues: [{ path: 'team_key', code: 'unknown_team' }] }]);
    expect(r.stored('unsigned_notes')).toEqual(before);
    // An existing team is an ordinary save.
    expect((await r.put('unsigned_notes', { team_key: 'billing', at: '05:15' })).status).toBe(200);
  });

  it("another check's settings are refused for the workflow: eligibility's horizon_hours on the unsigned-notes check", async () => {
    const r = await rig();
    const before = r.stored('unsigned_notes');
    const res = await r.put('unsigned_notes', { team_key: 'clinical', at: '05:00', horizon_hours: 48 });
    expect([res.status, (res.body as { error: string }).error]).toEqual([400, 'invalid_settings']);
    expect(r.stored('unsigned_notes')).toEqual(before);
    expect((await r.put('eligibility', { team_key: 'billing', horizon_hours: 48 })).status).toBe(200);
    expect((await r.put('eligibility', { team_key: 'billing', at: '05:00' })).status).toBe(400);
  });
});
