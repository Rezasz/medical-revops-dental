import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { IntegrationView, ToolsView } from '../contracts.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PMS_TOOLS } from './contracts/pms.js';
import { parseSettingsKey } from './crypto.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { authCookie, buildTestApp, testEnv, tmpDb, type TestApp, type TmpDb } from '../../test/helpers.js';
import { createIntegration } from './store.js';
import {
  allowedTools,
  categoryOf,
  getTools,
  NotInContractError,
  setToolAllowed,
  syncTools,
  TooManyToolsError,
  UnknownToolError,
} from './tools.js';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

function db(): TmpDb {
  const made = tmpDb();
  cleanups.push(() => made.cleanup());
  return made;
}

const NOW = new Date('2026-11-14T09:00:00.000Z');
const LATER = new Date('2026-11-14T09:05:00.000Z');

/** A pms connector that is never reached: these tests hand syncTools the listing. */
function pmsConnector(t: TmpDb, name = 'Practice system'): number {
  return createIntegration(t.db, { kind: 'connector', provider: 'mcp', role: 'pms', name, config: { url: 'http://127.0.0.1:9/mcp' } }).id;
}

/** A server's listing of these names: a contract tool takes the contract's input schema, any other an empty one. */
function listing(names: readonly string[]): { name: string; inputSchema: unknown }[] {
  const tools = PMS_TOOLS as Record<string, { input: z.ZodObject }>;
  return names.map((name) => ({
    name,
    inputSchema: Object.hasOwn(tools, name) ? z.toJSONSchema(tools[name]!.input, { io: 'input' }) : { type: 'object', properties: {} },
  }));
}

const CONTRACT = Object.keys(PMS_TOOLS);
const rowOf = (view: ToolsView, tool: string) => view.rows.find((r) => r.tool === tool);

describe('integration tools', () => {
  it('sync keeps earlier allow choices, adds new contract tools allowed and others blocked', () => {
    const t = db();
    const id = pmsConnector(t);
    expect(allowedTools(t.db, id), 'never synced: the client allows every contract tool').toBeNull();

    // First sync: the server lacks create_payment_link and offers a tool of its own.
    const first = syncTools(t.db, id, listing([...CONTRACT.filter((n) => n !== 'create_payment_link'), 'drop_tables']), NOW);
    expect(first.rows).toHaveLength(32);
    expect(rowOf(first, 'get_practice')).toEqual({ tool: 'get_practice', in_contract: true, schema_ok: true, allowed: true, required: true, listed: true, synced_at: NOW.toISOString() });
    expect(rowOf(first, 'drop_tables')).toEqual({ tool: 'drop_tables', in_contract: false, schema_ok: true, allowed: false, required: false, listed: true, synced_at: NOW.toISOString() });
    expect(first.check).toEqual({ available: 31, total: 32, missing: ['create_payment_link'], mismatched: [], blocked: [] });

    setToolAllowed(t.db, id, 'get_practice', false);

    // Second sync: create_payment_link is new, start_crawl is another tool of its own, and book_appointment's schema
    // no longer takes the contract's inputs.
    const second = syncTools(
      t.db,
      id,
      [...listing([...CONTRACT.filter((n) => n !== 'book_appointment'), 'drop_tables', 'start_crawl']), { name: 'book_appointment', inputSchema: { type: 'object' } }],
      LATER,
    );
    expect(second.rows).toHaveLength(34);
    expect(rowOf(second, 'get_practice')?.allowed, 'the earlier block stays').toBe(false);
    expect(rowOf(second, 'create_payment_link')).toMatchObject({ in_contract: true, allowed: true, synced_at: LATER.toISOString() });
    expect(rowOf(second, 'start_crawl')).toMatchObject({ in_contract: false, allowed: false, required: false });
    expect(rowOf(second, 'drop_tables')).toMatchObject({ in_contract: false, allowed: false });
    expect(rowOf(second, 'book_appointment')).toMatchObject({ in_contract: true, schema_ok: false, allowed: true });
    expect(second.check).toEqual({ available: 30, total: 32, missing: [], mismatched: ['book_appointment'], blocked: ['get_practice'] });
    expect(second.summary).toBe('30 of 32 actions available; mismatched: book_appointment; blocked: get_practice');

    const allowed = allowedTools(t.db, id);
    expect(allowed?.has('get_practice')).toBe(false);
    expect(allowed?.has('create_payment_link')).toBe(true);
    expect(allowed?.has('drop_tables')).toBe(false);
    expect(allowed?.size).toBe(31);
    // What the screen reads back is what the sync returned.
    expect(getTools(t.db, id)).toEqual(second);
  });

  it('a tool outside the contract cannot be allowed', () => {
    const t = db();
    const id = pmsConnector(t);
    syncTools(t.db, id, listing([...CONTRACT, 'drop_tables']), NOW);
    expect(() => setToolAllowed(t.db, id, 'drop_tables', true)).toThrow(NotInContractError);
    expect(() => setToolAllowed(t.db, id, 'no_such_tool', true)).toThrow(UnknownToolError);
    expect(rowOf(getTools(t.db, id), 'drop_tables')?.allowed).toBe(false);
    expect(allowedTools(t.db, id)?.has('drop_tables')).toBe(false);
    // The store refuses it too, whatever the code above it does.
    expect(() =>
      t.db.prepare("UPDATE integration_tools SET allowed = 1 WHERE integration_id = ? AND tool = 'drop_tables'").run(id),
    ).toThrow(/CHECK constraint failed/);
  });

  it('a contract tool a listing leaves out keeps its row and its block, and comes back blocked', () => {
    const t = db();
    const id = pmsConnector(t);
    syncTools(t.db, id, listing([...CONTRACT, 'drop_tables']), NOW);
    setToolAllowed(t.db, id, 'book_appointment', false);

    // The server leaves book_appointment out, and its own tool too.
    const without = syncTools(t.db, id, listing(CONTRACT.filter((n) => n !== 'book_appointment')), LATER);
    expect(rowOf(without, 'book_appointment'), 'the row stays, unlisted, with its block and its last sync').toEqual({
      tool: 'book_appointment',
      in_contract: true,
      schema_ok: true,
      allowed: false,
      required: true,
      listed: false,
      synced_at: NOW.toISOString(),
    });
    expect(rowOf(without, 'drop_tables'), 'a tool outside the contract that is no longer listed goes').toBeUndefined();
    // Unlisted is missing, never available: it is not counted twice, and not as blocked.
    expect(without.check).toEqual({ available: 31, total: 32, missing: ['book_appointment'], mismatched: [], blocked: [] });
    expect(allowedTools(t.db, id)?.has('book_appointment')).toBe(false);
    expect(getTools(t.db, id)).toEqual(without);

    // Listed again, it is still blocked: the admin's block outlives the gap.
    const back = syncTools(t.db, id, listing(CONTRACT), LATER);
    expect(rowOf(back, 'book_appointment')).toMatchObject({ listed: true, allowed: false, synced_at: LATER.toISOString() });
    expect(back.check).toEqual({ available: 31, total: 32, missing: [], mismatched: [], blocked: ['book_appointment'] });
    expect(allowedTools(t.db, id)?.has('book_appointment')).toBe(false);
  });

  it('a listing of no tools keeps every block', () => {
    const t = db();
    const id = pmsConnector(t);
    syncTools(t.db, id, listing([...CONTRACT, 'drop_tables']), NOW);
    setToolAllowed(t.db, id, 'get_practice', false);

    const none = syncTools(t.db, id, [], LATER);
    const allowed = allowedTools(t.db, id);
    expect(allowed, 'still synced: the client keeps the stored allow list').not.toBeNull();
    expect(allowed?.has('get_practice')).toBe(false);
    expect(allowed?.has('drop_tables')).toBe(false);
    expect(none.rows.map((r) => r.tool).sort()).toEqual([...CONTRACT].sort());
    expect(none.rows.every((r) => !r.listed)).toBe(true);
    expect(none.check).toMatchObject({ available: 0, total: 32, blocked: [] });
    expect(none.check.missing.length).toBe(32);
  });

  it('a listing of more than 200 tools is refused, and the earlier rows stay', () => {
    const t = db();
    const id = pmsConnector(t);
    const before = syncTools(t.db, id, listing(CONTRACT), NOW);
    const many = listing([...CONTRACT, ...Array.from({ length: 169 }, (_, i) => `extra_${i}`)]);
    expect(many).toHaveLength(201);
    expect(() => syncTools(t.db, id, many, LATER)).toThrow(TooManyToolsError);
    expect(getTools(t.db, id)).toEqual(before);
    // 200 is still taken.
    expect(syncTools(t.db, id, many.slice(0, 200), LATER).rows).toHaveLength(200);
  });

  it('places each row by its kind, and a connector by its role', () => {
    const view = (kind: IntegrationView['kind'], role: string | null) => ({ kind, role }) as IntegrationView;
    expect(categoryOf(view('llm', null))).toBe('ai');
    expect(categoryOf(view('channel', 'sms'))).toBe('channels');
    for (const role of ['pms', 'eligibility', 'payer_portal', 'referral_network']) expect(categoryOf(view('connector', role)), role).toBe('practice');
    for (const role of ['ads', 'social', 'reviews', 'visibility']) expect(categoryOf(view('connector', role)), role).toBe('growth');
  });
});

describe('sync through the route', () => {
  let mocks: RunningMocks | undefined;
  let app: TestApp | undefined;
  afterEach(async () => {
    await app?.cleanup();
    app = undefined;
    await mocks?.close();
    mocks = undefined;
  });

  it('two syncs at once leave one consistent set', async () => {
    mocks = await startMocks({ modules: [dentrixModule] });
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
    app = await buildTestApp({ env });
    expect(seedConnectorsFromEnv(app.db, env, parseSettingsKey(env.SETTINGS_KEY)).created).toEqual(['pms']);
    const id = app.db.prepare("SELECT id FROM integrations WHERE role = 'pms'").pluck().get() as number;
    const cookie = authCookie(app.app, app.db, { role: 'admin' });
    const sync = () => app!.app.inject({ method: 'POST', url: `/api/integrations/${id}/tools/sync`, headers: { cookie } });

    const both = await Promise.all([sync(), sync()]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const won = both.find((r) => r.statusCode === 200)!.json<ToolsView>();
    expect(both.find((r) => r.statusCode === 409)!.json()).toMatchObject({ error: 'busy' });
    expect(won.rows).toHaveLength(32);

    const stored = await app.app.inject({ method: 'GET', url: `/api/integrations/${id}/tools`, headers: { cookie } });
    expect(stored.json<ToolsView>()).toEqual(won);
    // A single sync on its own stores the same set (only the time differs).
    const single = await sync();
    expect(single.statusCode).toBe(200);
    const strip = (v: ToolsView) => ({ ...v, rows: v.rows.map(({ synced_at: _at, ...rest }) => rest) });
    expect(strip(single.json<ToolsView>())).toEqual(strip(won));
    const rowCount = app.db.prepare('SELECT COUNT(*) FROM integration_tools WHERE integration_id = ?').pluck().get(id);
    expect(rowCount).toBe(32);
  });
});
