import { randomBytes } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, freezeClock, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { readNight, stopNight } from '../demo/night.js';
import { outreachPaused, setOutreachPaused } from '../gate/gate.js';
import { demoOffsetMs } from '../lib/clock.js';
import { MAX_OFFSET_MS, saveDemoOffset } from '../practice/demoTime.js';

// Tuesday 2026-11-10, 15:00 in Phoenix: the night starts at closing, 16:30.
const NOW = '2026-11-10T22:00:00.000Z';
const FROM = '2026-11-10T23:30:00.000Z';
const TO = '2026-11-11T14:00:00.000Z';
const TOKEN = randomBytes(24).toString('hex'); // a stand-in made at run time

// A stand-in for the mocks process that holds its first answer until the test lets go: the night stays in its first step.
interface Mocks {
  url: string;
  hits: { path: string; auth: string | undefined; body: string }[];
  release(): void;
  close(): Promise<void>;
}
async function mocksStub(held = true): Promise<Mocks> {
  const hits: Mocks['hits'] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  if (!held) release();
  const sockets = new Set<import('node:net').Socket>();
  const server: Server = createServer((req, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      hits.push({ path: req.url ?? '', auth: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8') });
      const answer = (): void => void res.writeHead(200, { 'content-type': 'application/json' }).end(req.url === '/admin/night/step' ? '{"fired":[]}' : '{"ok":true}');
      if (req.url === '/admin/clock') void gate.then(answer);
      else answer();
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    release,
    close: () =>
      new Promise<void>((resolve) => {
        release();
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

let t: TestApp | undefined;
let mocksRef: Mocks | undefined;
/** TypeScript cannot see the closures that assign it. */
const mocks = (): Mocks => mocksRef as Mocks;
let unfreeze: (() => void) | undefined;
afterEach(async () => {
  // The stand-in lets its held answer go first, so the night can stop between steps.
  mocksRef?.release();
  if (t) await stopNight(t.db);
  await t?.cleanup();
  await mocksRef?.close();
  unfreeze?.();
  t = undefined;
  mocksRef = undefined;
  unfreeze = undefined;
});

async function setup(env: Parameters<typeof testEnv>[0] = {}, { withMocks = true, held = true } = {}) {
  unfreeze = freezeClock(NOW);
  if (withMocks) mocksRef = await mocksStub(held);
  t = await buildTestApp({ env: testEnv({ ...(withMocks ? { MOCKS_URL: mocks().url, MOCKS_ADMIN_TOKEN: TOKEN } : {}), ...env }) });
  const { app, db } = t;
  const owner = authCookie(app, db, { kind: 'owner' });
  const admin = seedAgent(db, { role: 'admin', email: 'odile.marsh@example.com', whatsapp: '+16025550173' });
  const adminCookie = authCookie(app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
  const member = seedAgent(db, { role: 'staff', email: 'pell.ruddock@example.com', whatsapp: '+16025550174' });
  const memberCookie = authCookie(app, db, { kind: 'staff', staff_id: member.id, role: 'staff' });
  const call = (method: 'GET' | 'POST', cookie?: string) => app.inject({ method, url: '/api/demo/night', ...(cookie ? { headers: { cookie } } : {}) });
  setOutreachPaused(db, false);
  return { app, db, owner, adminCookie, memberCookie, call, model: t.deps.chatModel };
}

/** Waits for the background night to reach the stand-in, which it does within a few milliseconds. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(done()).toBe(true);
}

const audits = (r: { db: TestApp['db'] }, action: string) =>
  r.db.prepare('SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = ? ORDER BY id').all(action) as {
    actor_kind: string;
    actor_id: number | null;
    target_kind: string | null;
    target_id: string | null;
    detail: string;
  }[];

describe('the demo routes', () => {
  it('admin only', async () => {
    const r = await setup();
    for (const method of ['GET', 'POST'] as const) {
      expect((await r.call(method)).statusCode, `${method} signed out`).toBe(401);
      const staff = await r.call(method, r.memberCookie);
      expect(staff.statusCode, `${method} staff`).toBe(403);
      expect(staff.json()).toEqual({ error: 'forbidden' });
    }
    // A refused staff POST starts nothing and writes nothing.
    expect(readNight(r.db)).toBeNull();
    expect(audits(r, 'demo.play_night')).toEqual([]);
    expect(mocks().hits).toEqual([]);

    const get = await r.call('GET', r.adminCookie);
    expect(get.statusCode).toBe(200);
    expect(get.json()).toEqual({ night: null, available: { ok: true, from: FROM, to: TO } });
    expect((await r.call('GET', r.owner)).statusCode).toBe(200);
  });

  it('refused with its reason: no LLM key, no mocks token, already running, past 30 days', async () => {
    // No key for the patient chat's provider (FD-83), no mocks token and outreach paused all hold: the first in order
    // answers.
    const none = await setup({ MOCKS_ADMIN_TOKEN: undefined }, { withMocks: false });
    none.model.keyed = (task) => task !== 'patient_chat';
    setOutreachPaused(none.db, true);
    const refuse = async (reason: string): Promise<void> => {
      expect((await none.call('GET', none.adminCookie)).json().available, `GET ${reason}`).toEqual({ ok: false, reason });
      const post = await none.call('POST', none.adminCookie);
      expect(post.statusCode, `POST ${reason}`).toBe(409);
      expect(post.json()).toEqual({ error: reason });
      // Refused means nothing happened.
      expect(readNight(none.db)).toBeNull();
      expect(audits(none, 'demo.play_night')).toEqual([]);
      expect(audits(none, 'settings.change')).toEqual([]);
      expect(demoOffsetMs()).toBe(0);
    };
    await refuse('no_llm');
    // The patient chat's key is the one that counts.
    expect(new Set(none.model.asked)).toEqual(new Set(['patient_chat']));
    none.model.keyed = (task) => task === 'patient_chat';
    await refuse('no_mocks');
    await t?.cleanup();
    t = undefined;

    // A mocks process and a key, outreach paused.
    const paused = await setup();
    setOutreachPaused(paused.db, true);
    expect((await paused.call('GET', paused.adminCookie)).json().available).toEqual({ ok: false, reason: 'outreach_paused' });
    const refused = await paused.call('POST', paused.adminCookie);
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: 'outreach_paused' }]);
    // The night never resumes outreach itself.
    expect(outreachPaused(paused.db)).toBe(true);
    expect(readNight(paused.db)).toBeNull();
    expect(mocks().hits).toEqual([]);
    setOutreachPaused(paused.db, false);

    // Demo time more than 30 days ahead of real time: the night's last step could not be set. Real time is frozen at NOW.
    saveDemoOffset(paused.db, MAX_OFFSET_MS - 60_000); // demo time is 30 days less a minute ahead: the night ends past the cap
    const limited = await paused.call('POST', paused.adminCookie);
    expect([limited.statusCode, limited.json()]).toEqual([409, { error: 'demo_time_limit' }]);
    expect((await paused.call('GET', paused.adminCookie)).json().available).toEqual({ ok: false, reason: 'demo_time_limit' });
    expect(readNight(paused.db)).toBeNull();
    expect(mocks().hits).toEqual([]);
    saveDemoOffset(paused.db, 0);

    // Running: a second press while the first night plays is refused, and does not start another.
    const first = await paused.call('POST', paused.adminCookie);
    expect(first.statusCode).toBe(202);
    const id = (first.json() as { night: { id: string } }).night.id;
    const again = await paused.call('POST', paused.adminCookie);
    expect([again.statusCode, again.json()]).toEqual([409, { error: 'running' }]);
    expect((await paused.call('GET', paused.adminCookie)).json()).toMatchObject({ night: { id, state: 'running' }, available: { ok: false, reason: 'running' } });
    expect(audits(paused, 'demo.play_night')).toHaveLength(1);
    await until(() => mocks().hits.length >= 2);
    expect(mocks().hits.filter((h) => h.path === '/admin/night/start')).toHaveLength(1);
  });

  it('starting is audited with demo.play_night and settings.change demo_offset', async () => {
    const r = await setup();
    const res = await r.call('POST', r.adminCookie);
    expect(res.statusCode).toBe(202);
    const { night } = res.json() as { night: Record<string, unknown> };
    expect(night).toMatchObject({ state: 'running', from: FROM, to: TO, at: FROM, finished_at: null, error: null, pips: [], counts: { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 } });
    expect(typeof night.id).toBe('string');
    expect(readNight(r.db)).toMatchObject({ id: night.id, state: 'running' });

    // Audited by id and times only, as the staff admin who pressed it.
    const staffId = r.db.prepare("SELECT id FROM agents WHERE email = 'odile.marsh@example.com'").pluck().get() as number;
    expect(audits(r, 'demo.play_night')).toEqual([
      { actor_kind: 'staff', actor_id: staffId, target_kind: 'night', target_id: night.id as string, detail: JSON.stringify({ from: FROM, to: TO }) },
    ]);
    expect(audits(r, 'settings.change')).toEqual([{ actor_kind: 'staff', actor_id: staffId, target_kind: null, target_id: null, detail: JSON.stringify({ key: 'demo_offset' }) }]);

    // The mocks hear it: forget the last night, then move their clock to the app's offset (closing, 90 minutes on).
    await until(() => mocks().hits.length >= 2);
    expect(mocks().hits.map((h) => h.path)).toEqual(['/admin/night/start', '/admin/clock']);
    for (const h of mocks().hits) expect(h.auth).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(mocks().hits[1]?.body ?? '')).toEqual({ offset_ms: 90 * 60_000 });
    expect(demoOffsetMs()).toBe(90 * 60_000);
  });

  it('moves the mocks\' clock to each step\'s offset: closing, then every 15 minutes on', async () => {
    const r = await setup({}, { held: false });
    expect((await r.call('POST', r.adminCookie)).statusCode).toBe(202);
    const clocks = (): number[] => mocks().hits.filter((h) => h.path === '/admin/clock').map((h) => (JSON.parse(h.body) as { offset_ms: number }).offset_ms);
    await until(() => clocks().length >= 3);
    // The in-process clock is frozen at 15:00, so the offsets are the distance to 16:30, 16:45 and 17:00.
    expect(clocks().slice(0, 3)).toEqual([90 * 60_000, 105 * 60_000, 120 * 60_000]);
    // Each step also asked the mocks for the patients' next messages, once, after its clock.
    const paths = mocks().hits.map((h) => h.path);
    expect(paths.slice(0, 4)).toEqual(['/admin/night/start', '/admin/clock', '/admin/night/step', '/admin/clock']);
  });

  it('a step that fails saves the night as failed with its error class, and nothing escapes the background task', async () => {
    // A mocks process that answers the step with a 500: the night's first step fails.
    const server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (req.url === '/admin/night/step') return void res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"internal"}');
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const r = await setup({ MOCKS_URL: url, MOCKS_ADMIN_TOKEN: TOKEN }, { withMocks: false });
      expect((await r.call('POST', r.adminCookie)).statusCode).toBe(202);
      await until(() => readNight(r.db)?.state !== 'running');
      expect(readNight(r.db)).toMatchObject({ state: 'failed', error: 'MocksAdminError', at: FROM });
      // The night is over: another may start.
      expect((await r.call('GET', r.adminCookie)).json().available).toEqual({ ok: true, from: FROM, to: TO });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
