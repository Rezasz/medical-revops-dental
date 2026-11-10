import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import type { SyncStatusResponse } from '../contracts.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { getSyncStatus } from '../crm/read.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { MockModule } from '../mocks/app.js';
import { READ_TOOLS } from '../mocks/dentrix/read.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { WRITE_TOOLS } from '../mocks/dentrix/write.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { mountMcpServer } from '../mocks/mcp.js';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

/** Mock Dentrix whose change log answers only once the test lets it, so a sync can be caught mid-run. */
function gatedDentrix() {
  let open!: () => void;
  const gate = { held: false, opened: Promise.resolve() };
  const hold = () => {
    gate.held = true;
    gate.opened = new Promise<void>((resolve) => (open = resolve));
  };
  const release = () => {
    gate.held = false;
    open();
  };
  const module: MockModule = {
    ...dentrixModule,
    register(app, ctx) {
      if (ctx.store.get('practice', 'practice') === null) dentrixModule.seed?.(ctx);
      const tools = READ_TOOLS.map((t) =>
        t.name === 'list_changes'
          ? {
              ...t,
              handler: async (args: unknown, c: typeof ctx) => {
                if (gate.held) await gate.opened;
                return t.handler(args, c);
              },
            }
          : t,
      );
      mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools: [...tools, ...WRITE_TOOLS] });
    },
  };
  return { module, hold, release };
}

async function setup(modules: readonly MockModule[] = [dentrixModule], opts: { seedConnector?: boolean } = {}): Promise<{ t: TestApp; mocks: RunningMocks; seed(): void }> {
  const mocks = await startMocks({ modules });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  const seed = () => void seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  if (opts.seedConnector !== false) seed();
  return { t, mocks, seed };
}

const syncAudits = (t: TestApp) =>
  t.db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action = 'crm.sync_request' ORDER BY id").all();

async function statusOf(t: TestApp, cookie: string): Promise<SyncStatusResponse> {
  const res = await t.app.inject({ method: 'GET', url: '/api/crm/sync', headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return res.json<SyncStatusResponse>();
}

/** Until the background run lets go of the lock (at most ten seconds). */
async function settled(t: TestApp, cookie: string): Promise<SyncStatusResponse> {
  for (let i = 0; i < 200; i++) {
    const status = await statusOf(t, cookie);
    if (!status.running) return status;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('the sync did not finish');
}

describe('the CRM sync routes', () => {
  it('sync status and sync now are admin-only', async () => {
    const { t } = await setup();
    const member = seedAgent(t.db, { first_name: 'Wren', last_name: 'Ostby', role: 'staff' });
    const staff = authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' });
    const adminRow = seedAgent(t.db, { first_name: 'Ives', last_name: 'Marrow', role: 'admin' });
    const admin = authCookie(t.app, t.db, { kind: 'staff', staff_id: adminRow.id, role: 'admin' });
    const owner = authCookie(t.app, t.db, { kind: 'owner' });

    for (const [cookie, status, error] of [
      [undefined, 401, 'unauthorized'],
      [staff, 403, 'forbidden'],
    ] as const) {
      const get = await t.app.inject({ method: 'GET', url: '/api/crm/sync', headers: cookie ? { cookie } : {} });
      expect(get.statusCode).toBe(status);
      expect(get.json()).toEqual({ error });
      const post = await t.app.inject({ method: 'POST', url: '/api/crm/sync', headers: cookie ? { cookie } : {}, payload: { kind: 'full' } });
      expect(post.statusCode).toBe(status);
      expect(post.json()).toEqual({ error });
    }
    // Refused: nothing audited, nothing run.
    expect(syncAudits(t)).toEqual([]);
    expect(t.db.prepare('SELECT COUNT(*) FROM crm_sync_state').pluck().get()).toBe(0);

    const never: SyncStatusResponse = {
      last_seq: null,
      full_synced_at: null,
      last_run_at: null,
      last_run_kind: null,
      last_ok_at: null,
      last_error_class: null,
      last_counts: null,
      running: false,
      pms_connected: true,
    };
    expect(await statusOf(t, admin)).toEqual(never);
    expect(await statusOf(t, owner)).toEqual(never);
  });

  it('sync now is audited, runs in the background and refuses a second while one runs', async () => {
    const gated = gatedDentrix();
    const { t, mocks } = await setup([gated.module]);
    const adminRow = seedAgent(t.db, { first_name: 'Ives', last_name: 'Marrow', role: 'admin' });
    const admin = authCookie(t.app, t.db, { kind: 'staff', staff_id: adminRow.id, role: 'admin' });

    // A body that names no kind is refused, unaudited.
    for (const payload of [{}, { kind: 'patient' }, { kind: 'full', extra: 1 }]) {
      const bad = await t.app.inject({ method: 'POST', url: '/api/crm/sync', headers: { cookie: admin }, payload });
      expect(bad.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(syncAudits(t)).toEqual([]);

    gated.hold();
    const started = await t.app.inject({ method: 'POST', url: '/api/crm/sync', headers: { cookie: admin }, payload: { kind: 'full' } });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toEqual({ started: true, kind: 'full' });
    // Answered while the run is still held at its first Dentrix call.
    expect((await statusOf(t, admin)).running).toBe(true);
    const second = await t.app.inject({ method: 'POST', url: '/api/crm/sync', headers: { cookie: admin }, payload: { kind: 'incremental' } });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: 'sync_running' });
    expect(t.db.prepare('SELECT COUNT(*) FROM crm_patients').pluck().get()).toBe(0);

    gated.release();
    const status = await settled(t, admin);
    expect(status).toMatchObject({ last_run_kind: 'full', last_error_class: null, last_ok_at: expect.any(String), running: false });
    expect(status.last_counts?.patients).toBe(mocks.store.list('patient').length);
    // Only the accepted request is audited, by the admin's id and the kind.
    expect(syncAudits(t)).toEqual([
      { actor_kind: 'staff', actor_id: adminRow.id, action: 'crm.sync_request', target_kind: null, target_id: null, detail: JSON.stringify({ kind: 'full' }) },
    ]);
    // Nothing in the answers carries the connector's token.
    expect(JSON.stringify([started.json(), second.json(), status])).not.toContain(mocks.token('dentrix'));

    // Free again: an incremental is accepted and finds nothing new.
    const again = await t.app.inject({ method: 'POST', url: '/api/crm/sync', headers: { cookie: admin }, payload: { kind: 'incremental' } });
    expect(again.statusCode).toBe(202);
    const after = await settled(t, admin);
    expect(after).toMatchObject({ last_run_kind: 'incremental', last_error_class: null, last_counts: { patients: 0, appointments: 0, plans: 0, balances: 0, removed: 0 } });
    expect(syncAudits(t)).toHaveLength(2);
  });

  it('the status says whether a pms connector is set, read live', async () => {
    const { t, seed } = await setup([dentrixModule], { seedConnector: false });
    const adminRow = seedAgent(t.db, { first_name: 'Ives', last_name: 'Marrow', role: 'admin' });
    const admin = authCookie(t.app, t.db, { kind: 'staff', staff_id: adminRow.id, role: 'admin' });
    expect(await statusOf(t, admin)).toMatchObject({ pms_connected: false, last_error_class: null, running: false });
    seed();
    expect(await statusOf(t, admin)).toMatchObject({ pms_connected: true });
    // Read from the registry, never stored: the stored status is untouched.
    expect(t.db.prepare('SELECT COUNT(*) FROM crm_sync_state').pluck().get()).toBe(0);
  });

  const MIRROR = ['crm_patients', 'crm_appointments', 'crm_treatment_plans', 'crm_balances', 'crm_providers'];
  const mirrorOf = (t: TestApp) => MIRROR.map((table) => t.db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());

  for (const kind of ['full', 'incremental'] as const) {
    it(`closing the app ends a running sync now (${kind}) within 2 s, and the run writes nothing`, async () => {
      const gated = gatedDentrix();
      const { t } = await setup([gated.module]);
      // Let a held run go before the app's own cleanup, whatever the outcome.
      cleanups.push(() => gated.release());
      const adminRow = seedAgent(t.db, { first_name: 'Ives', last_name: 'Marrow', role: 'admin' });
      const admin = authCookie(t.app, t.db, { kind: 'staff', staff_id: adminRow.id, role: 'admin' });

      // An incremental needs a good full sync before it, or it would run as a full one.
      if (kind === 'incremental') {
        const full = await t.app.inject({ method: 'POST', url: '/api/crm/sync', headers: { cookie: admin }, payload: { kind: 'full' } });
        expect(full.statusCode).toBe(202);
        expect(await settled(t, admin)).toMatchObject({ last_run_kind: 'full', last_error_class: null });
      }
      const before = { mirror: mirrorOf(t), status: getSyncStatus(t.db) };

      gated.hold();
      const started = await t.app.inject({ method: 'POST', url: '/api/crm/sync', headers: { cookie: admin }, payload: { kind } });
      expect(started.statusCode).toBe(202);
      let timer: NodeJS.Timeout | undefined;
      const outcome = await Promise.race([
        t.app.close().then(() => 'closed'),
        new Promise<string>((resolve) => (timer = setTimeout(() => resolve('still running'), 2_000))),
      ]);
      clearTimeout(timer);
      expect(outcome).toBe('closed');
      expect(mirrorOf(t)).toEqual(before.mirror);
      if (kind === 'full') expect(before.mirror.every((rows) => rows.length === 0)).toBe(true);
      expect(getSyncStatus(t.db)).toMatchObject({
        last_seq: before.status.last_seq,
        full_synced_at: before.status.full_synced_at,
        last_run_kind: kind,
        last_error_class: 'aborted',
        running: false,
      });
    });
  }
});
