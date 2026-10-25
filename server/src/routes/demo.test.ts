import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { LeadListItem } from '../contracts.js';
import { authCookie, buildTestApp, captureLogger, fakeTools, seedAgent, seedLead, type TestApp } from '../../test/helpers.js';

// The real inventory server's search answer (test/fixtures/inventory/README.md).
const SEARCH_ALL = JSON.parse(readFileSync(new URL('../../test/fixtures/inventory/search_all.json', import.meta.url), 'utf8')) as {
  items: Record<string, unknown>[];
};

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

function inventory(run: (args: unknown) => string = () => JSON.stringify(SEARCH_ALL)) {
  return fakeTools({ inventory__search_listings: { run } });
}

async function setup(tools = inventory(), log?: ReturnType<typeof captureLogger>['log']) {
  t = await buildTestApp({ tools, ...(log ? { log } : {}) });
  const admin = authCookie(t.app, t.db, { role: 'admin' });
  const agent = authCookie(t.app, t.db, { role: 'agent', agent_id: seedAgent(t.db).id });
  return { t, admin, agent, tools };
}

const call = (method: 'GET' | 'POST' | 'DELETE', cookie?: string) =>
  t!.app.inject({ method, url: '/api/demo-leads', headers: cookie ? { cookie } : {} });

describe('/api/demo-leads', () => {
  it('is for the admin only: 401 signed out, 403 for an agent, and no tool runs', async () => {
    const { agent, tools } = await setup();
    for (const m of ['GET', 'POST', 'DELETE'] as const) {
      expect((await call(m)).statusCode, m).toBe(401);
      expect((await call(m, agent)).statusCode, m).toBe(403);
    }
    expect(tools.calls).toEqual([]);
    expect(t!.db.prepare('SELECT COUNT(*) FROM leads').pluck().get()).toBe(0);
  });

  it('adds 20 demo leads from the active inventory, sending, syncing and notifying nothing', async () => {
    const { admin, tools } = await setup();
    expect((await call('GET', admin)).json()).toEqual({ count: 0 });
    const res = await call('POST', admin);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ count: 20 });
    expect(tools.calls).toEqual([{ name: 'inventory__search_listings', args: { status: 'active', limit: 50, sort: 'newest' } }]);
    expect(t!.deps.waSender.sent).toEqual([]);
    expect(t!.deps.bitrix.calls).toEqual([]);
    expect(t!.deps.notifier.sent).toEqual([]);
    expect((await call('GET', admin)).json()).toEqual({ count: 20 });
    const list = (await t!.app.inject({ url: '/api/leads', headers: { cookie: admin } })).json<LeadListItem[]>();
    expect(list).toHaveLength(20);
    expect(list.every((l) => l.demo && l.agent_id === null)).toBe(true);
  });

  it('refuses a second batch with 409, even when two requests race', async () => {
    const { admin } = await setup();
    const [a, b] = await Promise.all([call('POST', admin), call('POST', admin)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.statusCode === 409)!.json()).toMatchObject({ error: 'demo_exists' });
    expect((await call('GET', admin)).json()).toEqual({ count: 20 });
    expect((await call('POST', admin)).statusCode).toBe(409);
  });

  it('removes every demo lead and keeps real ones', async () => {
    const { admin } = await setup();
    const real = seedLead(t!.db, { status: 'chatting' });
    await call('POST', admin);
    const res = await call('DELETE', admin);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ count: 0, removed: 20 });
    expect(t!.db.prepare('SELECT id FROM leads').pluck().all()).toEqual([real.id]);
    // And a fresh batch can follow.
    expect((await call('POST', admin)).json()).toEqual({ count: 20 });
  });

  it('503 without the inventory tool; 502 on a tool error, the detail in the log only; 502 when nothing is listed', async () => {
    let r = await setup(fakeTools({}));
    expect((await call('POST', r.admin)).statusCode).toBe(503);
    await t!.cleanup();

    const cap = captureLogger();
    r = await setup(
      inventory(() => {
        throw new Error('connect ECONNREFUSED 10.0.0.5:8080');
      }),
      cap.log,
    );
    const failed = await call('POST', r.admin);
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toContain('10.0.0.5');
    expect(cap.text()).toContain('10.0.0.5');
    await t!.cleanup();

    r = await setup(inventory(() => JSON.stringify({ total: 0, items: [] })));
    const empty = await call('POST', r.admin);
    expect(empty.statusCode).toBe(502);
    expect(empty.json()).toMatchObject({ error: 'inventory_empty' });
    expect(t!.db.prepare('SELECT COUNT(*) FROM leads').pluck().get()).toBe(0);
  });
});
